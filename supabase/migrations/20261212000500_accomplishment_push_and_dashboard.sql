create or replace function dayclose.queue_chat_push() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.body is not null or new.checkin_id is not null then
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

create or replace function public.get_mobile_chat_preview(target_push bigint, chat_access text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'group', g.name, 'sender', p.name,
    'message', case when m.checkin_id is not null then 'Shared an accomplishment' else m.body end,
    'accomplishment_minutes', case when m.checkin_id is not null then
      (select sum(e.minutes) from dayclose.entries e where e.checkin_id = m.checkin_id) end,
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

create function public.get_device_screen_time_week(week_end date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_object_agg(
    to_char(week_end - day_offset, 'YYYY-MM-DD'),
    public.get_device_screen_time(week_end - day_offset)
  ), '{}'::jsonb)
  from generate_series(0, 6) days(day_offset)
  where isfinite(week_end) and week_end between date '2000-01-01' and date '9999-12-31';
$$;

revoke execute on function public.get_device_screen_time_week(date) from public, anon, authenticated;
grant execute on function public.get_device_screen_time_week(date) to authenticated;
