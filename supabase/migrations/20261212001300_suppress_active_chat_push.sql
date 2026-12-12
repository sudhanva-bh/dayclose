alter table dayclose.mobile_push_devices
  add column active_group_id uuid references dayclose.groups on delete set null,
  add column active_until timestamptz;

create function public.set_active_push_group(target_installation uuid, target_group uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid();
begin
  if target_installation is null or caller is null then return; end if;
  if target_group is not null and not exists (
    select 1 from dayclose.members m where m.group_id = target_group and m.user_id = caller
  ) then
    return;
  end if;
  update dayclose.mobile_push_devices
  set active_group_id = target_group,
      active_until = case when target_group is null then null else now() + interval '60 seconds' end
  where installation = target_installation and owner_id = caller;
end;
$$;

create or replace function public.claim_mobile_push()
returns table (id bigint, owner_id uuid, token text, kind text, event_key text, group_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  perform dayclose.queue_mobile_reminders();
  delete from dayclose.mobile_push_queue where expires_at < now() - interval '7 days';

  -- Skip chat pushes for installations currently viewing that group's chat.
  update dayclose.mobile_push_queue q
  set delivered = true
  from dayclose.mobile_push_devices d
  where q.installation = d.installation
    and not q.delivered
    and q.kind = 'chat'
    and q.group_id is not null
    and d.active_group_id = q.group_id
    and d.active_until > now();

  return query
    with ready as (
      select q.id
      from dayclose.mobile_push_queue q join dayclose.mobile_push_devices d using (installation)
      where not q.delivered and q.tries < 5 and q.available_at <= now() and q.expires_at > now()
        and q.kind = any(d.kinds)
        and (q.group_id is null or exists (select 1 from dayclose.members m
          where m.group_id = q.group_id and m.user_id = d.owner_id))
        and (q.kind <> 'checkin' or not exists (select 1 from dayclose.checkins c
          where c.owner_id = d.owner_id and ('checkin:' || c.day) = q.event_key and c.published_at is not null))
      order by q.available_at, q.id limit 40 for update of q skip locked
    )
    update dayclose.mobile_push_queue q set available_at = now() + interval '2 minutes', tries = q.tries + 1
    from ready, dayclose.mobile_push_devices d
    where ready.id = q.id and d.installation = q.installation
    returning q.id, d.owner_id, d.token, q.kind, q.event_key, q.group_id;
end;
$$;

revoke execute on function public.set_active_push_group(uuid, uuid) from public, anon, authenticated;
grant execute on function public.set_active_push_group(uuid, uuid) to authenticated;
