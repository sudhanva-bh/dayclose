alter table dayclose.messages
  add column reply_to bigint references dayclose.messages(id) on delete set null;

create index messages_reply_to on dayclose.messages(reply_to) where reply_to is not null;

create function dayclose.post_group_message(
  actor uuid, target_group uuid, message_body text, client_message_id uuid, reply_to_message bigint
) returns void language plpgsql set search_path = '' as $$
declare content text := btrim(message_body, E' \t\r\n');
begin
  perform 1 from dayclose.members where group_id = target_group and user_id = actor for key share;
  if not found then raise exception 'This group is private'; end if;
  if content is null or char_length(content) not between 1 and 1000 or client_message_id is null then
    raise exception 'Enter a message between 1 and 1,000 characters';
  end if;
  if exists (select 1 from dayclose.messages
    where group_id = target_group and sender_id = actor and client_id = client_message_id) then return; end if;
  perform 1 from dayclose.messages where id = reply_to_message and group_id = target_group for key share;
  if not found then raise exception 'The message you are replying to is no longer available'; end if;
  insert into dayclose.messages (group_id, sender_id, body, client_id, reply_to)
  values (target_group, actor, content, client_message_id, reply_to_message)
  on conflict (group_id, sender_id, client_id) do nothing;
end;
$$;

create function public.send_group_reply(
  target_group uuid, message_body text, client_message_id uuid, reply_to_message bigint
) returns void language sql security definer set search_path = '' as $$
  select dayclose.post_group_message(auth.uid(), target_group, message_body, client_message_id, reply_to_message);
$$;

create or replace function public.get_group_chat(target_group uuid, before_message bigint default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from dayclose.members where group_id = target_group and user_id = auth.uid()) then
    raise exception 'This group is private';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', page.id, 'sender_id', page.sender_id, 'author', p.name, 'body', page.body, 'created_at', page.created_at,
      'activity', case when duel.id is not null then dayclose.duel_activity(duel) else page.activity end,
      'avatar_style', p.avatar_style, 'avatar_path', case when p.profile_visible or p.id = auth.uid() then p.avatar_path end,
      'accomplishment', case when c.id is not null then dayclose.post(c) end,
      'reply', case when original.id is not null then jsonb_build_object(
        'id', original.id, 'author', original_author.name,
        'preview', case when original.checkin_id is not null then 'Shared an accomplishment' else left(original.body, 160) end
      ) end
    ) order by page.id)
    from (select * from dayclose.messages m where m.group_id = target_group and (before_message is null or m.id < before_message)
      order by m.id desc limit 50) page
    join dayclose.profiles p on p.id = page.sender_id
    left join dayclose.checkins c on c.id = page.checkin_id
    left join dayclose.messages original on (original.group_id, original.id) = (page.group_id, page.reply_to)
    left join dayclose.profiles original_author on original_author.id = original.sender_id
    left join dayclose.challenges duel on page.activity->>'kind' = 'duel'
      and duel.id::text = page.activity->>'id' and duel.group_id = target_group
  ), '[]');
end;
$$;

create or replace function public.reply_mobile_chat(target_push bigint, chat_access text, message_body text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  actor uuid;
  target_group uuid;
  reply_id uuid;
  original_id bigint;
  content text := btrim(message_body, E' \t\r\n');
begin
  if content is null or char_length(content) not between 1 and 1000
    or chat_access is null or chat_access !~ '^[0-9a-f]{64}$' then return false; end if;
  select d.owner_id, q.group_id, q.reply_client_id, q.message_id into actor, target_group, reply_id, original_id
  from dayclose.mobile_push_queue q
  join dayclose.mobile_push_devices d on d.installation = q.installation
  where q.id = target_push and q.kind = 'chat' and q.message_id is not null
    and 'chat' = any(d.kinds) and now() < q.chat_access_until
    and q.chat_access_hash = sha256(convert_to(chat_access, 'UTF8'))
  for update of q for share of d;
  if not found then return false; end if;
  perform 1 from dayclose.members m where m.group_id = target_group and m.user_id = actor for key share;
  if not found then return false; end if;
  perform dayclose.post_group_message(actor, target_group, content, reply_id, original_id);
  return exists(select 1 from dayclose.messages m where m.group_id = target_group
    and m.sender_id = actor and m.client_id = reply_id and m.body = content);
end;
$$;

revoke execute on function dayclose.post_group_message(uuid,uuid,text,uuid,bigint),
  public.send_group_reply(uuid,text,uuid,bigint) from public, anon, authenticated;
grant execute on function public.send_group_reply(uuid,text,uuid,bigint) to authenticated;
