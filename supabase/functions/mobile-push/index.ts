import { GoogleAuth } from "npm:google-auth-library@9.15.1";
import { sendWebPush, type VapidConfig, type WebPushSubscription } from "./webpush.ts";

type Push = {
  id: number;
  owner_id: string;
  token: string;
  kind: string;
  event_key: string;
  group_id: string | null;
  chat_access: string | null;
  transport: "fcm" | "webpush";
  subscription: WebPushSubscription | null;
};

function authorized(provided: string, expected: string) {
  if (provided.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) {
    difference |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return difference === 0;
}

Deno.serve(async (request) => {
  const secret = Deno.env.get("MOBILE_PUSH_TRIGGER_SECRET");
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (!secret || !authorized(request.headers.get("x-dayclose-push-secret") ?? "", secret)) {
    return new Response(null, { status: 401 });
  }

  const credentials = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON");
  const project = Deno.env.get("FCM_PROJECT_ID");
  const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY")?.trim();
  const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY")?.trim();
  const vapidSubject = Deno.env.get("VAPID_SUBJECT")?.trim();
  const vapid: VapidConfig | null = vapidPublicKey && vapidPrivateKey && vapidSubject
    ? { publicKey: vapidPublicKey, privateKey: vapidPrivateKey, subject: vapidSubject }
    : null;
  const fcmConfigured = Boolean(credentials && project);
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if ((!fcmConfigured && !vapid) || !url || !serviceKey) {
    return Response.json({ error: "Push delivery is not configured" }, { status: 503 });
  }

  const rpc = async <T>(name: string, body: Record<string, unknown>): Promise<T> => {
    const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`RPC ${name} failed (${response.status})`);
    const output = await response.text();
    return output ? JSON.parse(output) : undefined as T;
  };

  try {
    const jobs = await rpc<Push[]>("claim_mobile_push_delivery", {});
    let fcmBearer: string | null = null;
    if (fcmConfigured && jobs.some((job) => job.transport !== "webpush")) {
      const auth = new GoogleAuth({
        credentials: JSON.parse(credentials!),
        scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
      });
      fcmBearer = (await auth.getAccessToken()) ?? null;
      if (!fcmBearer) throw new Error("FCM authorization failed");
    }

    const results = await Promise.allSettled(jobs.map(async (job) => {
      const data = {
        kind: job.kind,
        event: job.event_key,
        owner: job.owner_id,
        ...(job.group_id ? { group: job.group_id } : {}),
        ...(job.chat_access ? { push_id: String(job.id), chat_access: job.chat_access } : {}),
      };
      const urgent = job.kind === "chat" || job.kind === "deadline";
      let result: "sent" | "invalid_token" = "sent";

      if (job.transport === "webpush") {
        if (!vapid || !job.subscription) throw new Error("Web Push is not configured");
        result = await sendWebPush(job.subscription, data, vapid, {
          ttlSeconds: urgent ? 900 : 3600,
          urgency: urgent ? "high" : "normal",
        });
      } else {
        if (!fcmBearer || !project) throw new Error("FCM is not configured");
        const response = await fetch(
          `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(project)}/messages:send`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${fcmBearer}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              message: {
                token: job.token,
                data,
                android: {
                  priority: urgent ? "high" : "normal",
                  ttl: urgent ? "900s" : "3600s",
                },
              },
            }),
            signal: AbortSignal.timeout(8000),
          },
        );
        if (!response.ok) {
          const failure = await response.json().catch(() => null);
          if (!failure?.error?.details?.some((detail: { errorCode?: string }) => detail.errorCode === "UNREGISTERED")) {
            throw new Error(`FCM request failed (${response.status})`);
          }
          result = "invalid_token";
        }
      }

      await rpc("finish_mobile_push", {
        target_id: job.id,
        attempted_token: job.token,
        result,
      });
      return result;
    }));
    return Response.json({
      claimed: jobs.length,
      sent: results.filter((result) => result.status === "fulfilled" && result.value === "sent").length,
      retrying: results.filter((result) => result.status === "rejected").length,
    });
  } catch {
    return Response.json({ error: "Mobile push delivery failed" }, { status: 502 });
  }
});
