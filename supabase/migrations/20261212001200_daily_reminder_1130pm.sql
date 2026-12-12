create or replace function dayclose.queue_mobile_reminders() returns void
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
  where 'checkin' = any(d.kinds) and d.local_now::time between time '23:30' and time '23:58'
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
