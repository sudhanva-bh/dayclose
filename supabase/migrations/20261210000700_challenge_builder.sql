alter table dayclose.challenges
  add column title text,
  add column description text not null default '' check (char_length(description) <= 400),
  add column end_day date,
  add column metric text not null default 'total' check (metric in ('total','average'));

update dayclose.challenges set
  end_day = report_day,
  title = case when kind = 'duel' then 'Lowest screen time' else 'Screen-time target' end;

alter table dayclose.challenges
  alter column title set not null,
  alter column end_day set not null,
  add constraint challenge_title_length check (char_length(btrim(title)) between 1 and 60),
  add constraint challenge_date_range check (isfinite(report_day) and isfinite(end_day) and end_day - report_day between 0 and 30);

-- Replace the original one-day target bound with limits for the chosen scoring method.
do $$
declare target_bound name;
begin
  select conname into strict target_bound from pg_constraint
  where conrelid = 'dayclose.challenges'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%minutes_target%';
  execute format('alter table dayclose.challenges drop constraint %I', target_bound);
end;
$$;
alter table dayclose.challenges add constraint challenge_target_by_metric check (
  (kind = 'duel' and minutes_target is null) or
  (kind = 'target' and minutes_target is not null and minutes_target between 1 and
    case when metric = 'average' then 4320 else 4320 * (end_day - report_day + 1) end)
);

create function public.create_custom_challenge(
  target_group uuid, recipient uuid, challenge_title text, challenge_description text,
  start_date date, end_date date, challenge_kind text, score_metric text, target_minutes integer
) returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); tz text; today date; created_id uuid; members_count integer;
begin
  if uid is null or recipient is null or uid = recipient then raise exception 'Choose another member of this group'; end if;
  select count(*) into members_count from (
    select user_id from dayclose.members where group_id = target_group and user_id in (uid,recipient)
    order by user_id for key share
  ) members;
  if members_count <> 2 then raise exception 'Choose another member of this group'; end if;
  select timezone into tz from dayclose.profiles where id = uid;
  today := (now() at time zone tz)::date;
  if today is null or start_date is null or end_date is null or not isfinite(start_date) or not isfinite(end_date)
    or start_date not between today and today + 365 or end_date not between start_date and least(start_date + 30, today + 365) then
    raise exception 'Choose a date range of 1 to 31 days within the next year'; end if;
  if challenge_title is null or char_length(btrim(challenge_title)) not between 1 and 60
    or char_length(coalesce(btrim(challenge_description),'')) > 400 then
    raise exception 'Enter a title up to 60 characters and instructions up to 400 characters'; end if;
  if challenge_kind is null or challenge_kind not in ('duel','target') or score_metric is null or score_metric not in ('total','average')
    or (challenge_kind = 'target' and (target_minutes is null or target_minutes not between 1 and
      case when score_metric = 'average' then 4320 else 4320 * (end_date - start_date + 1) end))
    or (challenge_kind = 'duel' and target_minutes is not null) then
    raise exception 'Choose a valid challenge rule and target'; end if;
  insert into dayclose.challenges(group_id,creator_id,participant_id,report_day,end_day,deadline,kind,minutes_target,title,description,metric)
  values(target_group,uid,recipient,start_date,end_date,(end_date + 1 + time '01:00') at time zone tz,challenge_kind,
     target_minutes,btrim(challenge_title),coalesce(btrim(challenge_description),''),score_metric)
  returning id into created_id;
  return created_id;
exception when unique_violation then
  raise exception 'You already sent this member a challenge of this type starting on that date' using errcode = '23505';
end;
$$;

create or replace function public.propose_challenge(target_group uuid, recipient uuid, challenge_day date, challenge_kind text, target_minutes integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.create_custom_challenge(target_group, recipient,
    case when challenge_kind = 'duel' then 'Lowest screen time' else 'Screen-time target' end,
    '', challenge_day, challenge_day, challenge_kind, 'total', target_minutes);
exception when unique_violation then
  return;
end;
$$;

create or replace function public.list_challenges(target_group uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if target_group is not null and not exists(select 1 from dayclose.members where group_id = target_group and user_id = auth.uid()) then
    raise exception 'This group is private'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(challenges) order by challenges.report_day desc,challenges.id) from (
      select c.id,c.kind,c.report_day,c.end_day,c.deadline,c.creator_id,c.participant_id,c.minutes_target,c.group_id,
        c.title,c.description,c.metric,g.name as group_name,a.name as creator,b.name as participant,
        case when c.decision = 'pending' and now() >= c.deadline then 'expired' else c.decision end as decision,
        case when c.decision = 'accepted' and c.kind = 'duel' then sa.days end as creator_days,
        case when c.decision = 'accepted' then sb.days end as participant_days,
        case when c.decision = 'accepted' and c.kind = 'duel' and sa.days = span.days
          then round(sa.minutes::numeric / span.divisor,2) end as creator_minutes,
        case when c.decision = 'accepted' and sb.days = span.days
          then round(sb.minutes::numeric / span.divisor,2) end as participant_minutes,
        case
          when c.decision <> 'accepted' then null
          when c.kind = 'target' and sb.days = span.days then
            case when sb.minutes <= c.minutes_target * span.divisor then 'met' else 'missed' end
          when c.kind = 'duel' and sa.days = span.days and sb.days = span.days then
            case when sa.minutes = sb.minutes then 'tie' when sa.minutes < sb.minutes then 'creator' else 'participant' end
          when now() >= c.deadline then 'incomplete'
        end as result
      from dayclose.challenges c join dayclose.groups g on g.id = c.group_id
      join dayclose.members m on m.group_id = c.group_id and m.user_id = auth.uid()
      join dayclose.profiles a on a.id = c.creator_id join dayclose.profiles b on b.id = c.participant_id
      cross join lateral (select c.end_day - c.report_day + 1 as days,
        case when c.metric = 'average' then c.end_day - c.report_day + 1 else 1 end as divisor) span
      left join lateral (
        select count(*) as days,sum(s.minutes) as minutes from dayclose.checkin_scores s
        where s.owner_id = c.creator_id and s.report_day between c.report_day and c.end_day and s.saved_at < c.deadline
      ) sa on c.decision = 'accepted' and c.kind = 'duel'
      left join lateral (
        select count(*) as days,sum(s.minutes) as minutes from dayclose.checkin_scores s
        where s.owner_id = c.participant_id and s.report_day between c.report_day and c.end_day and s.saved_at < c.deadline
      ) sb on c.decision = 'accepted'
      where (target_group is null or c.group_id = target_group)
        and (auth.uid() in (c.creator_id,c.participant_id) or (target_group is not null and c.decision = 'accepted'))
      order by c.report_day desc,c.id limit 100
    ) challenges
  ),'[]');
end;
$$;

revoke execute on function public.create_custom_challenge(uuid,uuid,text,text,date,date,text,text,integer) from public,anon;
grant execute on function public.create_custom_challenge(uuid,uuid,text,text,date,date,text,text,integer) to authenticated;
