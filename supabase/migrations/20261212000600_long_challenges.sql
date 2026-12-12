alter table dayclose.personal_challenges
  drop constraint personal_challenges_check,
  add column grace_days integer not null default 0,
  add column flexible_rules boolean not null default false,
  add constraint personal_challenge_dates check (
    isfinite(start_day) and isfinite(end_day) and end_day - start_day between 0 and 179
  ),
  add constraint personal_challenge_grace check (
    grace_days between 0 and least(30, end_day - start_day)
    and (grace_days = 0 or end_day - start_day >= 6)
  );

alter table dayclose.group_challenges
  drop constraint group_challenges_check,
  add column grace_days integer not null default 0,
  add column flexible_rules boolean not null default false,
  add constraint group_challenge_dates check (
    isfinite(start_day) and isfinite(end_day) and end_day - start_day between 0 and 179
  ),
  add constraint group_challenge_grace check (
    grace_days between 0 and least(30, end_day - start_day)
    and (grace_days = 0 or end_day - start_day >= 6)
  );

create function dayclose.flexible_challenge_deadline(
  start_date date, end_date date, grace_count integer, is_personal boolean
) returns timestamptz language plpgsql stable set search_path = '' as $$
declare reporting_zone text; today date;
begin
  select p.timezone into reporting_zone from dayclose.profiles p where p.id = auth.uid();
  today := (now() at time zone reporting_zone)::date;
  if today is null or start_date is null or end_date is null
    or not isfinite(start_date) or not isfinite(end_date)
    or start_date not between today and today + 365
    or end_date not between start_date and start_date + 179 then
    raise exception 'Choose a challenge of 1 to 180 days starting within the next year';
  end if;
  if grace_count is null or grace_count not between 0 and least(30, end_date - start_date)
    or (grace_count > 0 and end_date - start_date < 6) then
    raise exception 'Choose a valid number of grace days';
  end if;
  -- The extra day for personal challenges gives Android time to finalize the last date.
  return case when is_personal then (end_date + 2 + time '00:00')
    else (end_date + 1 + time '01:00') end at time zone reporting_zone;
end;
$$;

create function public.start_personal_challenge(
  challenge_id uuid, challenge_title text, instructions text, start_date date,
  end_date date, cap_minutes integer, grace_count integer
) returns uuid language plpgsql security definer set search_path = '' as $$
declare cutoff timestamptz; created_id uuid;
begin
  if auth.uid() is null then raise exception 'Sign in to start a challenge'; end if;
  if exists (select 1 from dayclose.personal_challenges c
    where c.id = challenge_id and c.owner_id = auth.uid()) then return challenge_id; end if;
  cutoff := dayclose.flexible_challenge_deadline(start_date, end_date, grace_count, true);
  if cap_minutes is null or cap_minutes not between 1 and 4320 then
    raise exception 'Choose a daily cap of 1 to 4320 minutes';
  end if;
  insert into dayclose.personal_challenges (
    id, owner_id, title, description, start_day, end_day, daily_cap, deadline, grace_days, flexible_rules
  ) values (
    challenge_id, auth.uid(), btrim(challenge_title), coalesce(btrim(instructions), ''),
    start_date, end_date, cap_minutes, cutoff, grace_count, true
  ) on conflict do nothing returning id into created_id;
  if created_id is null and not exists (select 1 from dayclose.personal_challenges c
    where c.id = challenge_id and c.owner_id = auth.uid()) then
    raise exception 'A challenge with that title and start date already exists';
  end if;
  return challenge_id;
end;
$$;

create function public.start_group_challenge(
  challenge_id uuid, target_group uuid, challenge_title text, instructions text,
  start_date date, end_date date, challenge_mode text, cap_minutes integer, grace_count integer
) returns uuid language plpgsql security definer set search_path = '' as $$
declare cutoff timestamptz; roster uuid[]; created_id uuid;
begin
  select array_agg(user_id order by user_id) into roster from (
    select user_id from dayclose.members where group_id = target_group order by user_id for key share
  ) members;
  if not coalesce(auth.uid() = any(roster), false) then raise exception 'This group is private'; end if;
  if exists (select 1 from dayclose.group_challenges c
    where c.id = challenge_id and c.group_id = target_group and c.creator_id = auth.uid()) then
    return challenge_id;
  end if;
  if cardinality(roster) < 2 then raise exception 'Invite at least one other member before starting a group challenge'; end if;
  if challenge_mode is null or challenge_mode not in ('combined', 'per_member') or cap_minutes is null
    or cap_minutes < 1 or cap_minutes::bigint > 4320::bigint *
      (case when challenge_mode = 'combined' then cardinality(roster) else 1 end) then
    raise exception 'Choose a valid daily screen-time cap';
  end if;
  cutoff := dayclose.flexible_challenge_deadline(start_date, end_date, grace_count, false);
  insert into dayclose.group_challenges (
    id, group_id, creator_id, title, description, start_day, end_day, mode, daily_cap, deadline,
    participants, grace_days, flexible_rules
  ) values (
    challenge_id, target_group, auth.uid(), btrim(challenge_title), coalesce(btrim(instructions), ''),
    start_date, end_date, challenge_mode, cap_minutes, cutoff, roster, grace_count, true
  ) on conflict do nothing returning id into created_id;
  if created_id is null and not exists (select 1 from dayclose.group_challenges c
    where c.id = challenge_id and c.group_id = target_group and c.creator_id = auth.uid()) then
    raise exception 'A challenge with that title and start date already exists';
  end if;
  return challenge_id;
end;
$$;

create function dayclose.personal_challenge_days(c dayclose.personal_challenges)
returns table(day date, minutes bigint) language sql stable set search_path = '' as $$
  select s.report_day, s.minutes::bigint from dayclose.checkin_scores s
    where s.owner_id = c.owner_id and s.report_day between c.start_day and c.end_day and s.saved_at < c.deadline
  union all
  select a.report_day, sum(a.minutes) from dayclose.android_screen_time a
    where c.flexible_rules and a.owner_id = c.owner_id and a.report_day between c.start_day and c.end_day
      and a.is_final and not exists (
        select 1 from dayclose.checkin_scores s
        where s.owner_id = c.owner_id and s.report_day = a.report_day and s.saved_at < c.deadline
      )
    group by a.report_day;
$$;

create function dayclose.group_challenge_days(c dayclose.group_challenges)
returns table(day date, minutes bigint) language sql stable set search_path = '' as $$
  select d.day, case when c.mode = 'combined' then sum(score.minutes) else max(score.minutes)::bigint end
    from dayclose.shares s join dayclose.checkins d on d.id = s.checkin_id
    join dayclose.checkin_scores score on score.owner_id = d.owner_id and score.report_day = d.day
    where s.group_id = c.group_id and d.owner_id = any(c.participants) and d.day between c.start_day and c.end_day
      and score.saved_at < c.deadline and s.shared_at < c.deadline
    group by d.day having count(*) = cardinality(c.participants);
$$;

create function dayclose.challenge_progress(
  required integer, logged bigint, met bigint, grace integer, cutoff timestamptz
) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'status', case when logged - met > grace then 'missed'
      when logged = required then 'completed'
      when now() >= cutoff then 'incomplete'
      else 'active' end,
    'days_logged', logged, 'days_met', met, 'days_over', logged - met
  );
$$;

create function dayclose.personal_challenge_view(c dayclose.personal_challenges, show_days boolean)
returns jsonb language sql stable set search_path = '' as $$
  select (to_jsonb(c) - 'owner_id') ||
    dayclose.challenge_progress(c.end_day-c.start_day+1, p.logged, p.met, c.grace_days, c.deadline) ||
    jsonb_build_object('report_today', (now() at time zone owner.timezone)::date) ||
    case when show_days then jsonb_build_object('days', p.days) else '{}'::jsonb end
  from dayclose.profiles owner
  cross join lateral (
    select count(*) as logged, count(*) filter (where d.met) as met,
      case when show_days then coalesce(jsonb_agg(to_jsonb(d) order by d.day), '[]') end as days
    from (
      select s.*, s.minutes < c.daily_cap or (c.flexible_rules and s.minutes = c.daily_cap) as met
      from dayclose.personal_challenge_days(c) s
    ) d
  ) p
  where owner.id = c.owner_id;
$$;

create function dayclose.group_challenge_view(c dayclose.group_challenges, show_days boolean)
returns jsonb language sql stable set search_path = '' as $$
  select (to_jsonb(c) - 'participants' - 'creator_id' - 'group_id') ||
    dayclose.challenge_progress(c.end_day-c.start_day+1, p.logged, p.met, c.grace_days, c.deadline) ||
    jsonb_build_object('participant_count', cardinality(c.participants),
      'report_today', (now() at time zone creator.timezone)::date) ||
    case when show_days then jsonb_build_object('days', p.days) else '{}'::jsonb end
  from dayclose.profiles creator
  cross join lateral (
    select count(*) as logged, count(*) filter (where d.met) as met,
      case when show_days then coalesce(jsonb_agg(to_jsonb(d) order by d.day), '[]') end as days
    from (
      select s.*, s.minutes < c.daily_cap or (c.flexible_rules and s.minutes = c.daily_cap) as met
      from dayclose.group_challenge_days(c) s
    ) d
  ) p
  where creator.id = c.creator_id;
$$;

create or replace function public.personal_challenges() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(dayclose.personal_challenge_view(c, false) order by c.start_day desc, c.id), '[]')
  from dayclose.personal_challenges c where c.owner_id = auth.uid();
$$;

create or replace function public.group_challenges(target_group uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from dayclose.members where group_id = target_group and user_id = auth.uid()) then
    raise exception 'This group is private';
  end if;
  return coalesce((
    select jsonb_agg(dayclose.group_challenge_view(c, false) order by c.start_day desc, c.id)
    from dayclose.group_challenges c where c.group_id = target_group
  ), '[]');
end;
$$;

create function public.challenge_details(target_id uuid, target_group uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if target_group is null then
    select dayclose.personal_challenge_view(c, true) into result
    from dayclose.personal_challenges c where c.id = target_id and c.owner_id = auth.uid();
  else
    select dayclose.group_challenge_view(c, true) into result
    from dayclose.group_challenges c
    where c.id = target_id and c.group_id = target_group
      and exists (select 1 from dayclose.members m where m.group_id = target_group and m.user_id = auth.uid());
  end if;
  if result is null then raise exception 'Challenge not found'; end if;
  return result;
end;
$$;

revoke execute on function dayclose.flexible_challenge_deadline(date,date,integer,boolean),
  dayclose.personal_challenge_days(dayclose.personal_challenges),
  dayclose.group_challenge_days(dayclose.group_challenges),
  dayclose.challenge_progress(integer,bigint,bigint,integer,timestamptz),
  dayclose.personal_challenge_view(dayclose.personal_challenges,boolean),
  dayclose.group_challenge_view(dayclose.group_challenges,boolean)
from public, anon, authenticated;
revoke execute on function public.start_personal_challenge(uuid,text,text,date,date,integer,integer),
  public.start_group_challenge(uuid,uuid,text,text,date,date,text,integer,integer),
  public.challenge_details(uuid,uuid) from public, anon;
grant execute on function public.start_personal_challenge(uuid,text,text,date,date,integer,integer),
  public.start_group_challenge(uuid,uuid,text,text,date,date,text,integer,integer),
  public.challenge_details(uuid,uuid) to authenticated;
