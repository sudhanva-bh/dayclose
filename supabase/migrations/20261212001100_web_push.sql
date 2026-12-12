alter table dayclose.mobile_push_devices
  add column transport text not null default 'fcm' check (transport in ('fcm', 'webpush')),
  add column subscription jsonb,
  add constraint mobile_push_devices_transport_subscription check (
    (transport = 'fcm' and subscription is null)
    or (transport = 'webpush' and jsonb_typeof(subscription) = 'object')
  );

create or replace function public.register_mobile_push(target_installation uuid, push_token text, push_kinds text[])
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid();
begin
  if target_installation is null or caller is null then raise exception 'Sign in to set up notifications'; end if;
  if coalesce(cardinality(push_kinds), 0) = 0 then
    delete from dayclose.mobile_push_devices where installation = target_installation and owner_id = caller;
    return;
  end if;
  if push_token is null or char_length(push_token) not between 20 and 1024
    or array_position(push_kinds, null) is not null or cardinality(push_kinds) > 6
    or not push_kinds <@ array['chat','sync','challenge','deadline','checkin','recap']
    then raise exception 'Invalid notification registration'; end if;
  perform pg_advisory_xact_lock(hashtextextended('dayclose mobile push registration', 0));
  delete from dayclose.mobile_push_devices
  where (token = push_token and installation <> target_installation)
     or (installation = target_installation and owner_id <> caller);
  insert into dayclose.mobile_push_devices (installation, owner_id, token, transport, subscription, kinds)
  values (target_installation, caller, push_token, 'fcm', null, push_kinds)
  on conflict (installation) do update
    set owner_id = excluded.owner_id,
        token = excluded.token,
        transport = 'fcm',
        subscription = null,
        kinds = excluded.kinds,
        updated_at = now();
end;
$$;

create function public.register_web_push(target_installation uuid, push_subscription jsonb, push_kinds text[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  endpoint_url text;
  p256dh_key text;
  auth_key text;
  normalized jsonb;
begin
  if target_installation is null or caller is null then raise exception 'Sign in to set up notifications'; end if;
  if coalesce(cardinality(push_kinds), 0) = 0 then
    delete from dayclose.mobile_push_devices where installation = target_installation and owner_id = caller;
    return;
  end if;
  if push_subscription is null or jsonb_typeof(push_subscription) <> 'object'
    or jsonb_typeof(push_subscription->'endpoint') <> 'string'
    or jsonb_typeof(push_subscription->'keys') <> 'object'
    or jsonb_typeof(push_subscription->'keys'->'p256dh') <> 'string'
    or jsonb_typeof(push_subscription->'keys'->'auth') <> 'string'
    or array_position(push_kinds, null) is not null or cardinality(push_kinds) > 6
    or not push_kinds <@ array['chat','sync','challenge','deadline','checkin','recap']
    then raise exception 'Invalid notification registration'; end if;

  endpoint_url := push_subscription->>'endpoint';
  p256dh_key := push_subscription->'keys'->>'p256dh';
  auth_key := push_subscription->'keys'->>'auth';

  if endpoint_url !~ '^https://[^[:space:]]+$'
    or char_length(endpoint_url) not between 20 and 2048
    or char_length(p256dh_key) not between 20 and 256
    or char_length(auth_key) not between 10 and 128
    then raise exception 'Invalid notification registration'; end if;

  normalized := jsonb_build_object(
    'endpoint', endpoint_url,
    'keys', jsonb_build_object('p256dh', p256dh_key, 'auth', auth_key)
  );

  perform pg_advisory_xact_lock(hashtextextended('dayclose mobile push registration', 0));
  delete from dayclose.mobile_push_devices
  where (token = endpoint_url and installation <> target_installation)
     or (installation = target_installation and owner_id <> caller);
  insert into dayclose.mobile_push_devices (installation, owner_id, token, transport, subscription, kinds)
  values (target_installation, caller, endpoint_url, 'webpush', normalized, push_kinds)
  on conflict (installation) do update
    set owner_id = excluded.owner_id,
        token = excluded.token,
        transport = 'webpush',
        subscription = excluded.subscription,
        kinds = excluded.kinds,
        updated_at = now();
end;
$$;

drop function public.claim_mobile_push_delivery();

create function public.claim_mobile_push_delivery()
returns table (
  id bigint,
  owner_id uuid,
  token text,
  kind text,
  event_key text,
  group_id uuid,
  chat_access text,
  transport text,
  subscription jsonb
)
language plpgsql security definer set search_path = '' as $$
declare
  job record;
  capability text;
  job_transport text;
  job_subscription jsonb;
begin
  for job in select * from public.claim_mobile_push() loop
    capability := null;
    if job.kind = 'chat' and job.group_id is not null then
      capability := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
      update dayclose.mobile_push_queue q
        set chat_access_hash = sha256(convert_to(capability, 'UTF8')),
            chat_access_until = now() + interval '24 hours',
            reply_client_id = coalesce(q.reply_client_id, gen_random_uuid())
      where q.id = job.id and q.message_id is not null;
      if not found then capability := null; end if;
    end if;
    select d.transport, d.subscription into job_transport, job_subscription
    from dayclose.mobile_push_queue q
    join dayclose.mobile_push_devices d on d.installation = q.installation
    where q.id = job.id;
    return query select job.id, job.owner_id, job.token, job.kind, job.event_key, job.group_id, capability,
      coalesce(job_transport, 'fcm'), job_subscription;
  end loop;
end;
$$;

revoke execute on function public.register_web_push(uuid,jsonb,text[]), public.claim_mobile_push_delivery()
  from public, anon, authenticated;
grant execute on function public.register_web_push(uuid,jsonb,text[]) to authenticated;
grant execute on function public.claim_mobile_push_delivery() to service_role;
