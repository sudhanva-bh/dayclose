alter table dayclose.mobile_push_queue
  add column message_id bigint references dayclose.messages on delete cascade,
  add column chat_access_hash bytea,
  add column chat_access_until timestamptz,
  add column reply_client_id uuid;

create index mobile_push_queue_message on dayclose.mobile_push_queue (message_id)
  where message_id is not null;

update dayclose.mobile_push_queue q
set message_id = m.id
from dayclose.messages m
where q.kind = 'chat' and not q.delivered and q.group_id = m.group_id
  and q.event_key = 'message:' || m.id;

create or replace function dayclose.queue_chat_push() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.body is not null then
    insert into dayclose.mobile_push_queue (installation, kind, event_key, group_id, message_id, expires_at)
    select d.installation, 'chat', 'message:' || new.id, new.group_id, new.id, now() + interval '20 minutes'
    from dayclose.mobile_push_devices d
    join dayclose.members m on m.user_id = d.owner_id and m.group_id = new.group_id
    where d.owner_id <> new.sender_id and 'chat' = any(d.kinds)
    on conflict do nothing;
  end if;
  return new;
end;
$$;

create function public.claim_mobile_push_delivery()
returns table (id bigint, owner_id uuid, token text, kind text, event_key text, group_id uuid, chat_access text)
language plpgsql security definer set search_path = '' as $$
declare
  job record;
  capability text;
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
    return query select job.id, job.owner_id, job.token, job.kind, job.event_key, job.group_id, capability;
  end loop;
end;
$$;

create function public.get_mobile_chat_preview(target_push bigint, chat_access text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'group', g.name, 'sender', p.name, 'message', m.body,
    'sent_at', extract(epoch from m.created_at)::bigint * 1000
  )
  from dayclose.mobile_push_queue q
  join dayclose.mobile_push_devices d on d.installation = q.installation
  join dayclose.messages m on (m.id, m.group_id) = (q.message_id, q.group_id)
  join dayclose.groups g on g.id = q.group_id
  join dayclose.profiles p on p.id = m.sender_id
  join dayclose.members member on (member.group_id, member.user_id) = (q.group_id, d.owner_id)
  where q.id = target_push and q.kind = 'chat' and 'chat' = any(d.kinds)
    and chat_access ~ '^[0-9a-f]{64}$'
    and q.chat_access_hash = sha256(convert_to(chat_access, 'UTF8'))
    and now() < q.chat_access_until;
$$;

create function dayclose.post_group_message(actor uuid, target_group uuid, message_body text, client_message_id uuid)
returns void language plpgsql set search_path = '' as $$
declare content text := btrim(message_body, E' \t\r\n');
begin
  perform 1 from dayclose.members where group_id = target_group and user_id = actor for key share;
  if not found then raise exception 'This group is private'; end if;
  if content is null or char_length(content) not between 1 and 1000 or client_message_id is null then
    raise exception 'Enter a message between 1 and 1,000 characters';
  end if;
  insert into dayclose.messages (group_id, sender_id, body, client_id)
  values (target_group, actor, content, client_message_id)
  on conflict (group_id, sender_id, client_id) do nothing;
end;
$$;

create or replace function public.send_group_message(target_group uuid, message_body text, client_message_id uuid)
returns void language sql security definer set search_path = '' as $$
  select dayclose.post_group_message(auth.uid(), target_group, message_body, client_message_id);
$$;

create function public.reply_mobile_chat(target_push bigint, chat_access text, message_body text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  actor uuid;
  target_group uuid;
  reply_id uuid;
  content text := btrim(message_body, E' \t\r\n');
begin
  if content is null or char_length(content) not between 1 and 1000
    or chat_access is null or chat_access !~ '^[0-9a-f]{64}$' then return false; end if;
  select d.owner_id, q.group_id, q.reply_client_id into actor, target_group, reply_id
  from dayclose.mobile_push_queue q
  join dayclose.mobile_push_devices d on d.installation = q.installation
  where q.id = target_push and q.kind = 'chat' and q.message_id is not null
    and 'chat' = any(d.kinds) and now() < q.chat_access_until
    and q.chat_access_hash = sha256(convert_to(chat_access, 'UTF8'))
  for update of q for share of d;
  if not found then return false; end if;
  perform 1 from dayclose.members m where m.group_id = target_group and m.user_id = actor for key share;
  if not found then return false; end if;
  perform dayclose.post_group_message(actor, target_group, content, reply_id);
  return exists(select 1 from dayclose.messages m where m.group_id = target_group
    and m.sender_id = actor and m.client_id = reply_id and m.body = content);
end;
$$;

revoke execute on function dayclose.post_group_message(uuid,uuid,text,uuid),
  public.claim_mobile_push_delivery(), public.get_mobile_chat_preview(bigint,text),
  public.reply_mobile_chat(bigint,text,text) from public, anon, authenticated;
grant execute on function public.claim_mobile_push_delivery() to service_role;
grant execute on function public.get_mobile_chat_preview(bigint,text), public.reply_mobile_chat(bigint,text,text)
  to anon, authenticated;
