create table dayclose.mobile_push_devices (
  installation uuid primary key,
  owner_id uuid not null references dayclose.profiles on delete cascade,
  token text not null unique,
  kinds text[] not null,
  updated_at timestamptz not null default now()
);

create table dayclose.mobile_push_queue (
  id bigint generated always as identity primary key,
  installation uuid not null references dayclose.mobile_push_devices on delete cascade,
  kind text not null,
  event_key text not null,
  group_id uuid references dayclose.groups on delete cascade,
  expires_at timestamptz not null,
  available_at timestamptz not null default now(),
  tries integer not null default 0,
  delivered boolean not null default false,
  unique (installation, event_key)
);

alter table dayclose.mobile_push_devices enable row level security;
alter table dayclose.mobile_push_queue enable row level security;
revoke all on dayclose.mobile_push_devices, dayclose.mobile_push_queue from public, anon, authenticated;
create index on dayclose.mobile_push_devices (owner_id);
create index on dayclose.mobile_push_queue (available_at, id) where not delivered;

create function public.register_mobile_push(target_installation uuid, push_token text, push_kinds text[])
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
  -- Token transfers and account changes discard messages for the previous session.
  perform pg_advisory_xact_lock(hashtextextended('dayclose mobile push registration', 0));
  delete from dayclose.mobile_push_devices
  where (token = push_token and installation <> target_installation)
     or (installation = target_installation and owner_id <> caller);
  insert into dayclose.mobile_push_devices (installation, owner_id, token, kinds)
  values (target_installation, caller, push_token, push_kinds)
  on conflict (installation) do update
    set owner_id = excluded.owner_id, token = excluded.token, kinds = excluded.kinds, updated_at = now();
end;
$$;

create function dayclose.queue_chat_push() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.body is not null then
    insert into dayclose.mobile_push_queue (installation, kind, event_key, group_id, expires_at)
    select d.installation, 'chat', 'message:' || new.id, new.group_id, now() + interval '20 minutes'
    from dayclose.mobile_push_devices d
    join dayclose.members m on m.user_id = d.owner_id and m.group_id = new.group_id
    where d.owner_id <> new.sender_id and 'chat' = any(d.kinds)
    on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger queue_chat_push after insert on dayclose.messages
for each row execute function dayclose.queue_chat_push();

create function dayclose.queue_screen_time_push() returns trigger
language plpgsql security definer set search_path = '' as $$
declare local_day date;
begin
  select (now() at time zone timezone)::date into local_day
  from dayclose.profiles where id = new.owner_id;
  if new.report_day >= local_day - 1 and new.observed_at >= now() - interval '10 minutes' then
    insert into dayclose.mobile_push_queue (installation, kind, event_key, expires_at)
    select installation, 'sync', 'sync:' || new.slot || ':' || local_day, now() + interval '4 hours'
    from dayclose.mobile_push_devices
    where owner_id = new.owner_id and 'sync' = any(kinds)
    on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger queue_screen_time_push after insert or update on dayclose.android_screen_time
for each row execute function dayclose.queue_screen_time_push();

create function dayclose.queue_mobile_reminders() returns void
language sql security definer set search_path = '' as $$
  with devices as (
    select d.*, (now() at time zone p.timezone) as local_now, p.timezone
    from dayclose.mobile_push_devices d join dayclose.profiles p on p.id = d.owner_id
    where d.kinds && array['challenge','deadline','checkin','recap']
  ), challenges as (
    select d.installation, d.kinds, d.local_now, c.id, c.start_day, c.deadline, null::uuid as group_id
    from devices d join dayclose.personal_challenges c on c.owner_id = d.owner_id
    where c.deadline > now()
      and (select count(*) from dayclose.checkin_scores s
           where s.owner_id = c.owner_id and s.report_day between c.start_day and c.end_day
             and s.saved_at < c.deadline and s.minutes < c.daily_cap) < c.end_day - c.start_day + 1
    union all
    select d.installation, d.kinds, d.local_now, c.id, c.start_day, c.deadline, c.group_id
    from devices d join dayclose.members m on m.user_id = d.owner_id
    join dayclose.group_challenges c on c.group_id = m.group_id and d.owner_id = any(c.participants)
    where c.deadline > now()
    union all
    select d.installation, d.kinds, d.local_now, c.id, c.report_day, c.deadline, c.group_id
    from devices d join dayclose.members m on m.user_id = d.owner_id
    join dayclose.challenges c on c.group_id = m.group_id and d.owner_id in (c.creator_id,c.participant_id)
    where c.decision = 'accepted' and c.deadline > now()
  )
  insert into dayclose.mobile_push_queue (installation, kind, event_key, group_id, expires_at)
  select installation, 'challenge', 'challenge:' || id, group_id, least(deadline, now() + interval '2 hours')
  from challenges where 'challenge' = any(kinds) and local_now::date = start_day and local_now::time >= time '09:00'
  union all
  select installation, 'deadline', 'deadline:' || id, group_id, deadline
  from challenges where 'deadline' = any(kinds) and deadline <= now() + interval '1 hour'
  union all
  select d.installation, 'checkin', 'checkin:' || d.local_now::date, null,
    (d.local_now::date + time '23:59') at time zone d.timezone
  from devices d
  where 'checkin' = any(d.kinds) and d.local_now::time between time '20:00' and time '23:58'
    and not exists (select 1 from dayclose.checkins c
      where c.owner_id = d.owner_id and c.day = d.local_now::date and c.published_at is not null)
  union all
  select d.installation, 'recap', 'recap:' || d.local_now::date, null, now() + interval '6 hours'
  from devices d
  where 'recap' = any(d.kinds) and extract(isodow from d.local_now) = 1 and d.local_now::time >= time '09:00'
    and exists (select 1 from dayclose.checkins c where c.owner_id = d.owner_id and c.published_at is not null
      and c.day between d.local_now::date - 7 and d.local_now::date - 1)
  on conflict do nothing;
$$;

create function public.claim_mobile_push()
returns table (id bigint, owner_id uuid, token text, kind text, event_key text, group_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  perform dayclose.queue_mobile_reminders();
  delete from dayclose.mobile_push_queue where expires_at < now() - interval '7 days';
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

create function public.finish_mobile_push(target_id bigint, attempted_token text, result text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if result = 'sent' then
    update dayclose.mobile_push_queue set delivered = true where id = target_id;
  elsif result = 'invalid_token' then
    delete from dayclose.mobile_push_devices d using dayclose.mobile_push_queue q
      where q.id = target_id and q.installation = d.installation and d.token = attempted_token;
    update dayclose.mobile_push_queue set available_at = now() where id = target_id;
  end if;
end;
$$;

revoke execute on function public.register_mobile_push(uuid,text,text[]), public.claim_mobile_push(),
  public.finish_mobile_push(bigint,text,text) from public, anon, authenticated;
grant execute on function public.register_mobile_push(uuid,text,text[]) to authenticated;
grant execute on function public.claim_mobile_push(), public.finish_mobile_push(bigint,text,text) to service_role;
revoke execute on function dayclose.queue_chat_push(), dayclose.queue_screen_time_push(),
  dayclose.queue_mobile_reminders() from public, anon, authenticated;
