import { GoogleAuth } from "npm:google-auth-library@9.15.1";

type Push = {
  id: number;
  owner_id: string;
  token: string;
  kind: string;
  event_key: string;
  group_id: string | null;
  chat_access: string | null;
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
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!credentials || !project || !url || !serviceKey) {
    return Response.json({ error: "Mobile push is not configured" }, { status: 503 });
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
    const auth = new GoogleAuth({
      credentials: JSON.parse(credentials),
      scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
    });
    const bearer = await auth.getAccessToken();
    if (!bearer) throw new Error("FCM authorization failed");
    const jobs = await rpc<Push[]>("claim_mobile_push_delivery", {});
    const results = await Promise.allSettled(jobs.map(async (job) => {
      const response = await fetch(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(project)}/messages:send`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            message: {
              token: job.token,
              data: {
                kind: job.kind,
                event: job.event_key,
                owner: job.owner_id,
                ...(job.group_id ? { group: job.group_id } : {}),
                ...(job.chat_access ? { push_id: String(job.id), chat_access: job.chat_access } : {}),
              },
              android: {
                priority: job.kind === "chat" || job.kind === "deadline" ? "high" : "normal",
                ttl: job.kind === "chat" || job.kind === "deadline" ? "900s" : "3600s",
              },
            },
          }),
          signal: AbortSignal.timeout(8000),
        },
      );
      let result = "sent";
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        if (!failure?.error?.details?.some((detail: { errorCode?: string }) => detail.errorCode === "UNREGISTERED")) {
          throw new Error(`FCM request failed (${response.status})`);
        }
        result = "invalid_token";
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
