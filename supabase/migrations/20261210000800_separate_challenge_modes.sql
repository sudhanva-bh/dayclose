create table dayclose.personal_challenges (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references dayclose.profiles on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 60),
  description text not null check (char_length(description) <= 400),
  start_day date not null,
  end_day date not null,
  daily_cap integer not null check (daily_cap between 1 and 4320),
  deadline timestamptz not null,
  check (isfinite(start_day) and isfinite(end_day) and end_day - start_day between 0 and 30),
  unique(owner_id,title,start_day)
);
alter table dayclose.personal_challenges enable row level security;

create table dayclose.group_challenges (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references dayclose.groups on delete cascade,
  creator_id uuid not null references dayclose.profiles on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 60),
  description text not null check (char_length(description) <= 400),
  start_day date not null,
  end_day date not null,
  mode text not null check (mode in ('combined','per_member')),
  daily_cap integer not null check (daily_cap >= 1),
  deadline timestamptz not null,
  participants uuid[] not null check (cardinality(participants) >= 2),
  check (isfinite(start_day) and isfinite(end_day) and end_day - start_day between 0 and 30),
  unique(group_id,title,start_day)
);
alter table dayclose.group_challenges enable row level security;

alter table dayclose.shares add column shared_at timestamptz;
update dayclose.shares s set shared_at = coalesce(
  (select m.created_at from dayclose.messages m where m.checkin_id = s.checkin_id and m.group_id = s.group_id),
  (select c.published_at from dayclose.checkins c where c.id = s.checkin_id), now());
alter table dayclose.shares alter column shared_at set default now(), alter column shared_at set not null;

create function dayclose.challenge_cutoff(start_date date, end_date date) returns timestamptz
language plpgsql stable set search_path = '' as $$
declare tz text; today date;
begin
  select timezone into tz from dayclose.profiles where id = auth.uid();
  today := (now() at time zone tz)::date;
  if today is null or start_date is null or end_date is null or not isfinite(start_date) or not isfinite(end_date)
    or start_date not between today and today + 365 or end_date not between start_date and least(start_date + 30,today + 365) then
    raise exception 'Choose a date range of 1 to 31 days within the next year';
  end if;
  return (end_date + 1 + time '01:00') at time zone tz;
end;
$$;

create function dayclose.cap_status(required integer, logged bigint, met bigint, cutoff timestamptz) returns text
language sql stable set search_path = '' as $$
  select case when met < logged then 'missed' when met = required then 'completed'
    when now() >= cutoff then 'incomplete' else 'active' end;
$$;

create function public.create_personal_challenge(challenge_title text, instructions text, start_date date, end_date date, cap_minutes integer)
returns uuid language plpgsql security definer set search_path = '' as $$
declare cutoff timestamptz := dayclose.challenge_cutoff(start_date,end_date); created_id uuid;
begin
  insert into dayclose.personal_challenges(owner_id,title,description,start_day,end_day,daily_cap,deadline)
  values(auth.uid(),btrim(challenge_title),coalesce(btrim(instructions),''),start_date,end_date,cap_minutes,cutoff)
  returning id into created_id;
  return created_id;
end;
$$;

create function public.personal_challenges() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg((to_jsonb(c) - 'owner_id') || jsonb_build_object(
    'status',dayclose.cap_status(c.end_day-c.start_day+1,progress.logged,progress.met,c.deadline),
    'days_logged',progress.logged,'days_met',progress.met
  ) order by c.start_day desc,c.id),'[]')
  from dayclose.personal_challenges c
  cross join lateral (
    select count(*) as logged,count(*) filter(where s.minutes < c.daily_cap) as met
    from dayclose.checkin_scores s where s.owner_id=c.owner_id and s.report_day between c.start_day and c.end_day and s.saved_at < c.deadline
  ) progress
  where c.owner_id=auth.uid();
$$;

create function public.create_group_challenge(target_group uuid, challenge_title text, instructions text, start_date date, end_date date,
  challenge_mode text, cap_minutes integer)
returns uuid language plpgsql security definer set search_path = '' as $$
declare cutoff timestamptz; roster uuid[]; created_id uuid;
begin
  select array_agg(user_id order by user_id) into roster from (
    select user_id from dayclose.members where group_id=target_group order by user_id for key share
  ) members;
  if auth.uid() is null or not coalesce(auth.uid()=any(roster),false) then raise exception 'This group is private'; end if;
  if cardinality(roster) < 2 then raise exception 'Invite at least one other member before creating a group challenge'; end if;
  if challenge_mode is null or challenge_mode not in ('combined','per_member') or cap_minutes is null or cap_minutes < 1
    or cap_minutes::bigint > 4320::bigint * (case when challenge_mode='combined' then cardinality(roster) else 1 end) then
    raise exception 'Choose a valid daily screen-time cap';
  end if;
  cutoff := dayclose.challenge_cutoff(start_date,end_date);
  insert into dayclose.group_challenges(group_id,creator_id,title,description,start_day,end_day,mode,daily_cap,deadline,participants)
  values(target_group,auth.uid(),btrim(challenge_title),coalesce(btrim(instructions),''),start_date,end_date,challenge_mode,cap_minutes,cutoff,roster)
  returning id into created_id;
  return created_id;
end;
$$;

create function public.group_challenges(target_group uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from dayclose.members where group_id=target_group and user_id=auth.uid()) then
    raise exception 'This group is private';
  end if;
  return coalesce((
    select jsonb_agg((to_jsonb(c) - 'participants' - 'creator_id' - 'group_id') || jsonb_build_object(
      'status',dayclose.cap_status(c.end_day-c.start_day+1,progress.logged,progress.met,c.deadline),
      'days_logged',progress.logged,'days_met',progress.met,'participant_count',cardinality(c.participants)
    ) order by c.start_day desc,c.id)
    from dayclose.group_challenges c
    cross join lateral (
      select count(*) as logged,count(*) filter(where daily.minutes < c.daily_cap) as met
      from (
        select d.day,case when c.mode='combined' then sum(score.minutes) else max(score.minutes) end as minutes
        from dayclose.shares s join dayclose.checkins d on d.id=s.checkin_id
        join dayclose.checkin_scores score on score.owner_id=d.owner_id and score.report_day=d.day
        where s.group_id=c.group_id and d.owner_id=any(c.participants) and d.day between c.start_day and c.end_day
          and score.saved_at<c.deadline and s.shared_at<c.deadline
        group by d.day having count(*)=cardinality(c.participants)
      ) daily
    ) progress
    where c.group_id=target_group
  ),'[]');
end;
$$;

create unique index group_chat_duel_once on dayclose.messages ((activity->>'id')) where activity->>'kind'='duel';

insert into dayclose.messages(group_id,sender_id,body,client_id,activity)
select c.group_id,c.creator_id,'Screen-time duel',gen_random_uuid(),jsonb_build_object('kind','duel','id',c.id)
from dayclose.challenges c where c.kind='duel' order by c.report_day,c.id;

create function public.invite_duel(target_group uuid, recipient uuid, duel_day date) returns uuid
language plpgsql security definer set search_path = '' as $$
declare duel_id uuid;
begin
  duel_id := public.create_custom_challenge(target_group,recipient,'Screen-time duel','',duel_day,duel_day,'duel','total',null);
  insert into dayclose.messages(group_id,sender_id,body,client_id,activity)
  values(target_group,auth.uid(),'Screen-time duel',gen_random_uuid(),jsonb_build_object('kind','duel','id',duel_id));
  return duel_id;
end;
$$;

create function public.respond_to_duel(duel_id uuid, accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from dayclose.challenges c where c.id=duel_id and c.kind='duel') then
    raise exception 'Duel not found';
  end if;
  perform public.respond_to_challenge(duel_id,accept);
end;
$$;

create function dayclose.duel_activity(c dayclose.challenges) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'kind','duel','id',c.id,'creator_id',c.creator_id,'participant_id',c.participant_id,
    'creator',a.name,'participant',b.name,'start_day',c.report_day,'end_day',c.end_day,
    'creator_done',ca.done,'participant_done',cb.done,
    'status',case when c.decision='declined' then 'declined'
      when c.decision='accepted' and ca.done and cb.done then 'completed'
      when now()>=c.deadline then 'expired' else c.decision end
  )
  from dayclose.profiles a,dayclose.profiles b
  cross join lateral (
    select c.decision='accepted' and count(*)=c.end_day-c.report_day+1 as done from dayclose.checkin_scores s
    where s.owner_id=c.creator_id and s.report_day between c.report_day and c.end_day and s.saved_at<c.deadline
  ) ca
  cross join lateral (
    select c.decision='accepted' and count(*)=c.end_day-c.report_day+1 as done from dayclose.checkin_scores s
    where s.owner_id=c.participant_id and s.report_day between c.report_day and c.end_day and s.saved_at<c.deadline
  ) cb
  where a.id=c.creator_id and b.id=c.participant_id;
$$;

create or replace function public.get_group_chat(target_group uuid, before_message bigint default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from dayclose.members where group_id=target_group and user_id=auth.uid()) then raise exception 'This group is private'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id',page.id,'sender_id',page.sender_id,'author',p.name,'body',page.body,'created_at',page.created_at,
      'activity',case when duel.id is not null then dayclose.duel_activity(duel) else page.activity end,
      'avatar_style',p.avatar_style,'avatar_path',case when p.profile_visible or p.id=auth.uid() then p.avatar_path end,
      'accomplishment',case when c.id is not null then dayclose.post(c) end
    ) order by page.id)
    from (select * from dayclose.messages m where m.group_id=target_group and (before_message is null or m.id<before_message)
      order by m.id desc limit 50) page
    join dayclose.profiles p on p.id=page.sender_id
    left join dayclose.checkins c on c.id=page.checkin_id
    left join dayclose.challenges duel on page.activity->>'kind'='duel' and duel.id::text=page.activity->>'id' and duel.group_id=target_group
  ),'[]');
end;
$$;

revoke execute on function dayclose.challenge_cutoff(date,date),dayclose.cap_status(integer,bigint,bigint,timestamptz),
  dayclose.duel_activity(dayclose.challenges) from public,anon,authenticated;
revoke execute on function public.create_custom_challenge(uuid,uuid,text,text,date,date,text,text,integer),
  public.propose_challenge(uuid,uuid,date,text,integer),public.respond_to_challenge(uuid,boolean),
  public.list_challenges(uuid),public.profile_challenges(uuid) from authenticated,anon,public;
revoke execute on function public.create_personal_challenge(text,text,date,date,integer),public.personal_challenges(),
  public.create_group_challenge(uuid,text,text,date,date,text,integer),public.group_challenges(uuid),public.invite_duel(uuid,uuid,date),
  public.respond_to_duel(uuid,boolean) from public,anon;
grant execute on function public.create_personal_challenge(text,text,date,date,integer),public.personal_challenges(),
  public.create_group_challenge(uuid,text,text,date,date,text,integer),public.group_challenges(uuid),public.invite_duel(uuid,uuid,date),
  public.respond_to_duel(uuid,boolean) to authenticated;
