alter table dayclose.profiles
  add column profile_visible boolean not null default false,
  add column avatar_style text not null default 'initials' check (avatar_style in ('initials','leaf','moon','spark','flame')),
  add column avatar_path text;

create table dayclose.checkin_scores (
  owner_id uuid not null references dayclose.profiles on delete cascade,
  report_day date not null,
  minutes integer not null check (minutes between 0 and 4320),
  saved_at timestamptz not null,
  qualifies boolean not null,
  primary key (owner_id, report_day)
);
insert into dayclose.checkin_scores
select c.owner_id, c.day, sum(e.minutes), c.published_at, c.qualifies
from dayclose.checkins c join dayclose.entries e on e.checkin_id = c.id
where c.published_at is not null group by c.id;
alter table dayclose.checkin_scores enable row level security;

alter function public.save_checkin(uuid,integer,jsonb) set schema dayclose;
alter function dayclose.save_checkin(uuid,integer,jsonb) rename to save_draft;
revoke execute on function dayclose.save_draft(uuid,integer,jsonb) from public, anon, authenticated, service_role;
alter function public.open_checkin(date) set schema dayclose;
alter function dayclose.open_checkin(date) rename to open_draft;
revoke execute on function dayclose.open_draft(date) from public, anon, authenticated, service_role;

create function public.open_checkin(report_day date) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from dayclose.checkin_scores s where s.owner_id = auth.uid() and s.report_day = open_checkin.report_day)
     and not exists (select 1 from dayclose.checkins c where c.owner_id = auth.uid() and c.day = report_day and c.published_at is not null) then
    raise exception 'This date was already finalized. A deleted check-in cannot be replaced.';
  end if;
  return dayclose.open_draft(report_day);
end;
$$;

create function public.save_checkin(target_id uuid, expected_revision integer, items jsonb) returns text[]
language plpgsql security definer set search_path = '' as $$
declare c dayclose.checkins; unused text[];
begin
  select * into c from dayclose.checkins where id = target_id and owner_id = auth.uid() for update;
  if c.id is null then raise exception 'Check-in not found'; end if;
  if c.published_at is not null or exists (select 1 from dayclose.checkin_scores s where s.owner_id = c.owner_id and s.report_day = c.day)
    then raise exception 'Saved check-ins are locked and cannot be changed'; end if;
  unused := dayclose.save_draft(target_id, expected_revision, items);
  insert into dayclose.checkin_scores
  select d.owner_id, d.day, sum(e.minutes), d.published_at, d.qualifies
  from dayclose.checkins d join dayclose.entries e on e.checkin_id = d.id where d.id = target_id group by d.id;
  return unused;
end;
$$;

create or replace function dayclose.can_upload(key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from dayclose.checkins c join dayclose.devices d on d.owner_id = c.owner_id
    where c.owner_id = auth.uid() and c.published_at is null
      and key ~ ('^' || c.owner_id || '/' || c.id || '/' || d.slot ||
        '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$')
  );
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-avatars','profile-avatars',false,524288,array['image/jpeg']);

create function dayclose.can_read_avatar(key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select split_part(key,'/',1) = auth.uid()::text or exists (
    select 1 from dayclose.profiles p where p.profile_visible and p.avatar_path = key and auth.uid() is not null
  );
$$;
revoke execute on function dayclose.can_read_avatar(text) from public, anon;
grant execute on function dayclose.can_read_avatar(text) to authenticated;

create function dayclose.can_delete_avatar(key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select split_part(key,'/',1) = auth.uid()::text and not exists (
    select 1 from dayclose.profiles p where p.id = auth.uid() and p.avatar_path = key
  );
$$;
revoke execute on function dayclose.can_delete_avatar(text) from public, anon;
grant execute on function dayclose.can_delete_avatar(text) to authenticated;

create policy "Upload own avatar" on storage.objects for insert to authenticated
with check (bucket_id = 'profile-avatars' and name ~ ('^' || auth.uid() || '/[0-9a-f-]{36}[.]jpg$'));
create policy "Read visible avatar" on storage.objects for select to authenticated
using (bucket_id = 'profile-avatars' and dayclose.can_read_avatar(name));
create policy "Delete own avatar" on storage.objects for delete to authenticated
using (bucket_id = 'profile-avatars' and dayclose.can_delete_avatar(name));

create function public.update_profile(visible boolean, avatar text, image_path text) returns text
language plpgsql security definer set search_path = '' as $$
declare previous text;
begin
  select p.avatar_path into previous from dayclose.profiles p where p.id = auth.uid() for update;
  if not found then raise exception 'Set up your profile first'; end if;
  if image_path is not null and not exists (
    select 1 from storage.objects where bucket_id = 'profile-avatars' and name = image_path
      and split_part(name,'/',1) = auth.uid()::text
  ) then raise exception 'Choose an uploaded profile picture'; end if;
  update dayclose.profiles set profile_visible = visible, avatar_style = avatar, avatar_path = image_path where id = auth.uid();
  return case when previous is distinct from image_path then previous end;
end;
$$;

create or replace function public.workspace() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'profile', (select to_jsonb(p) - 'id' from dayclose.profiles p where p.id = auth.uid()),
    'devices', coalesce((select jsonb_object_agg(d.slot,d.name) from dayclose.devices d where d.owner_id = auth.uid()), '{}'),
    'groups', coalesce((select jsonb_agg(to_jsonb(g) order by g.name) from dayclose.groups g
      join dayclose.members m on m.group_id = g.id where m.user_id = auth.uid()), '[]'),
    'storage_bytes', coalesce((select sum((o.metadata->>'size')::bigint) from storage.objects o
      where o.bucket_id = 'checkin-screenshots' and split_part(o.name, '/', 1) = auth.uid()::text), 0),
    'posts', coalesce((select jsonb_agg(dayclose.post(c) || jsonb_build_object(
      'group_ids', coalesce((select jsonb_agg(s.group_id) from dayclose.shares s where s.checkin_id = c.id), '[]')
    ) order by c.day desc) from dayclose.checkins c where c.owner_id = auth.uid() and c.published_at is not null), '[]')
  );
$$;

create table dayclose.goals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references dayclose.profiles on delete cascade,
  title text not null check (char_length(title) between 1 and 45),
  kind text not null check (kind in ('days','minutes')),
  target integer not null check ((kind = 'days' and target between 1 and 7) or (kind = 'minutes' and target between 1 and 4320)),
  start_day date not null,
  unique (owner_id, title, start_day)
);
alter table dayclose.goals enable row level security;

create function dayclose.goal_progress(g dayclose.goals) returns integer
language sql stable set search_path = '' as $$
  select case when g.kind = 'days' then count(*)::integer else min(s.minutes) end
  from dayclose.checkin_scores s where s.owner_id = g.owner_id and s.report_day between g.start_day
    and g.start_day + case when g.kind = 'days' then 6 else 0 end;
$$;

create function public.create_goal(goal_title text, goal_kind text, goal_target integer, goal_day date) returns void
language plpgsql security definer set search_path = '' as $$
declare today date;
begin
  select (now() at time zone timezone)::date into today from dayclose.profiles where id = auth.uid();
  if today is null or goal_day is null or not isfinite(goal_day) or goal_day not between today and today + 365 then
    raise exception 'Choose a start date within the next year'; end if;
  insert into dayclose.goals(owner_id,title,kind,target,start_day)
  values(auth.uid(),btrim(goal_title),goal_kind,goal_target,goal_day) on conflict do nothing;
end;
$$;

create function public.personal_goals() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(g) - 'owner_id' || jsonb_build_object('progress', dayclose.goal_progress(g))
    order by g.start_day desc, g.title), '[]')
  from dayclose.goals g where g.owner_id = auth.uid();
$$;

create table dayclose.badge_rules (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references dayclose.groups on delete cascade,
  title text not null check (char_length(title) between 1 and 40),
  streak_days integer not null check (streak_days between 2 and 90),
  unique (group_id, title)
);
alter table dayclose.badge_rules enable row level security;
insert into dayclose.badge_rules(group_id,title,streak_days) select id,'3-day group streak',3 from dayclose.groups;

create function dayclose.add_default_badge() returns trigger language plpgsql set search_path = '' as $$
begin
  insert into dayclose.badge_rules(group_id,title,streak_days) values(new.id,'3-day group streak',3);
  return new;
end;
$$;
create trigger add_default_badge after insert on dayclose.groups for each row execute function dayclose.add_default_badge();

create function public.create_group_badge(target_group uuid, badge_title text, days_required integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from dayclose.groups where id = target_group and owner_id = auth.uid()) then
    raise exception 'Only the group owner can create badges'; end if;
  insert into dayclose.badge_rules(group_id,title,streak_days) values(target_group,btrim(badge_title),days_required);
end;
$$;

create function dayclose.badges(target_user uuid) returns jsonb
language sql stable set search_path = '' as $$
  with shared_days as (
    select s.group_id, c.day, c.day - row_number() over(partition by s.group_id order by c.day)::integer as run
    from dayclose.shares s join dayclose.checkins c on c.id = s.checkin_id
    where c.owner_id = target_user and c.qualifies
  ), shared_runs as (
    select group_id,count(*) as length from shared_days group by group_id,run
  ), earned as (
    select g.title, 'Personal goal' as source
    from dayclose.goals g where g.owner_id = target_user
      and case when g.kind = 'days' then dayclose.goal_progress(g) >= g.target else dayclose.goal_progress(g) <= g.target end
    union
    select b.title, team.name
    from dayclose.badge_rules b join dayclose.groups team on team.id = b.group_id
      join dayclose.members m on m.group_id = b.group_id and m.user_id = target_user
    where (target_user = auth.uid() or exists (
      select 1 from dayclose.members viewer where viewer.group_id = b.group_id and viewer.user_id = auth.uid()
    )) and exists(select 1 from shared_runs r where r.group_id = b.group_id and r.length >= b.streak_days)
  )
  select coalesce(jsonb_agg(to_jsonb(earned) order by source,title),'[]') from earned;
$$;

create function public.group_badges(target_group uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from dayclose.members where group_id = target_group and user_id = auth.uid()) then
    raise exception 'This group is private'; end if;
  return coalesce((select jsonb_agg(to_jsonb(b) - 'group_id' order by b.streak_days,b.title)
    from dayclose.badge_rules b where b.group_id = target_group),'[]');
end;
$$;

create function public.view_profile(target_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'name', p.name, 'avatar_style', p.avatar_style, 'avatar_path', p.avatar_path,
    'badges', dayclose.badges(p.id),
    'usage', coalesce((select jsonb_agg(jsonb_build_object('day',c.day,'minutes',q.minutes,'qualifies',c.qualifies) order by c.day)
      from dayclose.checkins c join dayclose.checkin_scores q on q.owner_id=c.owner_id and q.report_day=c.day
      where c.owner_id = p.id and c.published_at is not null and c.day >= (now() at time zone p.timezone)::date - 29),'[]')
  ) from dayclose.profiles p
  where p.id = target_user and auth.uid() is not null and (p.id = auth.uid() or p.profile_visible);
$$;

alter table dayclose.messages add column activity jsonb;

create table dayclose.pokes (
  group_id uuid not null references dayclose.groups on delete cascade,
  sender_id uuid not null references dayclose.profiles on delete cascade,
  recipient_id uuid not null references dayclose.profiles on delete cascade,
  day date not null,
  primary key (group_id,sender_id,recipient_id,day)
);
alter table dayclose.pokes enable row level security;

create function public.poke_member(target_group uuid, recipient uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); report_day date; recipient_name text;
begin
  if uid is null or uid = recipient or (select count(*) from dayclose.members m
      where m.group_id = target_group and m.user_id in (uid,recipient)) <> 2 then
    raise exception 'Choose another member of this group'; end if;
  select p.name, (now() at time zone p.timezone)::date into recipient_name,report_day from dayclose.profiles p where id = recipient;
  insert into dayclose.pokes values(target_group,uid,recipient,report_day) on conflict do nothing;
  if not found then return false; end if;
  insert into dayclose.messages(group_id,sender_id,body,client_id,activity)
  values(target_group,uid,'Screen-time check-in requested',gen_random_uuid(),jsonb_build_object(
    'kind','poke','target_id',recipient,'target_name',recipient_name,'day',report_day));
  return true;
end;
$$;

create table dayclose.challenges (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references dayclose.groups on delete cascade,
  creator_id uuid not null references dayclose.profiles on delete cascade,
  participant_id uuid not null references dayclose.profiles on delete cascade,
  report_day date not null,
  deadline timestamptz not null,
  kind text not null check (kind in ('duel','target')),
  minutes_target integer check ((kind = 'duel' and minutes_target is null) or
    (kind = 'target' and minutes_target is not null and minutes_target between 1 and 4320)),
  decision text not null default 'pending' check (decision in ('pending','accepted','declined')),
  check (creator_id <> participant_id),
  unique(group_id,creator_id,participant_id,report_day,kind)
);
alter table dayclose.challenges enable row level security;

create function public.propose_challenge(target_group uuid, recipient uuid, challenge_day date, challenge_kind text, target_minutes integer)
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); tz text; today date;
begin
  if uid is null or uid = recipient or (select count(*) from dayclose.members m
      where m.group_id = target_group and m.user_id in (uid,recipient)) <> 2 then
    raise exception 'Choose another member of this group'; end if;
  select timezone into tz from dayclose.profiles where id = uid;
  today := (now() at time zone tz)::date;
  if challenge_day is null or not isfinite(challenge_day) or challenge_day not between today and today + 365 then
    raise exception 'Choose today or a date within the next year'; end if;
  insert into dayclose.challenges(group_id,creator_id,participant_id,report_day,deadline,kind,minutes_target)
  values(target_group,uid,recipient,challenge_day,(challenge_day + 1 + time '01:00') at time zone tz,challenge_kind,target_minutes)
  on conflict do nothing;
end;
$$;

create function public.respond_to_challenge(challenge_id uuid, accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update dayclose.challenges c set decision = case when accept then 'accepted' else 'declined' end
  where c.id = challenge_id and c.participant_id = auth.uid() and c.decision = 'pending' and now() < c.deadline
    and exists (select 1 from dayclose.members m where m.group_id = c.group_id and m.user_id = c.participant_id)
    and exists (select 1 from dayclose.members m where m.group_id = c.group_id and m.user_id = c.creator_id);
  if not found then raise exception 'This challenge is no longer available to answer'; end if;
end;
$$;

create function public.list_challenges(target_group uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if target_group is not null and not exists(select 1 from dayclose.members where group_id = target_group and user_id = auth.uid()) then
    raise exception 'This group is private'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(challenges) order by challenges.report_day desc,challenges.id) from (
      select c.id,c.kind,c.report_day,c.deadline,c.creator_id,c.participant_id,c.minutes_target,c.group_id,
        g.name as group_name,a.name as creator,b.name as participant,
        case when c.decision = 'pending' and now() >= c.deadline then 'expired' else c.decision end as decision,
        case when c.decision = 'accepted' and c.kind = 'duel' then sa.minutes end as creator_minutes,
        case when c.decision = 'accepted' then sb.minutes end as participant_minutes,
        case
          when c.decision <> 'accepted' then null
          when c.kind = 'target' and sb.minutes is not null then case when sb.minutes <= c.minutes_target then 'met' else 'missed' end
          when c.kind = 'duel' and sa.minutes is not null and sb.minutes is not null then
            case when sa.minutes = sb.minutes then 'tie' when sa.minutes < sb.minutes then 'creator' else 'participant' end
          when now() >= c.deadline then 'incomplete'
        end as result
      from dayclose.challenges c join dayclose.groups g on g.id = c.group_id
      join dayclose.members m on m.group_id = c.group_id and m.user_id = auth.uid()
      join dayclose.profiles a on a.id = c.creator_id join dayclose.profiles b on b.id = c.participant_id
      left join dayclose.checkin_scores sa on sa.owner_id = c.creator_id and sa.report_day = c.report_day and sa.saved_at < c.deadline
      left join dayclose.checkin_scores sb on sb.owner_id = c.participant_id and sb.report_day = c.report_day and sb.saved_at < c.deadline
      where (target_group is null or c.group_id = target_group)
        and (auth.uid() in (c.creator_id,c.participant_id) or (target_group is not null and c.decision = 'accepted'))
      order by c.report_day desc, c.id limit 100
    ) challenges
  ),'[]');
end;
$$;

create function public.weekly_recap(week_start date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare today date; recap jsonb;
begin
  select (now() at time zone timezone)::date into today from dayclose.profiles where id = auth.uid();
  if today is null or week_start is null or not isfinite(week_start) or extract(isodow from week_start) <> 1
    or week_start + 7 > today then raise exception 'Choose a completed Monday–Sunday week'; end if;
  select jsonb_build_object(
    'kind','recap','week_start',week_start,
    'days',count(*) filter(where c.day >= week_start),
    'previous_days',count(*) filter(where c.day < week_start),
    'average',round(avg(s.minutes) filter(where c.day >= week_start)),
    'previous_average',round(avg(s.minutes) filter(where c.day < week_start))
  ) into recap
  from dayclose.checkins c join dayclose.checkin_scores s on s.owner_id = c.owner_id and s.report_day = c.day
  where c.owner_id = auth.uid() and c.published_at is not null and c.day between week_start - 7 and week_start + 6;
  return recap;
end;
$$;

create unique index one_recap_per_week on dayclose.messages (group_id,sender_id,(activity->>'week_start'))
where activity->>'kind' = 'recap';

create function public.share_weekly_recap(target_group uuid, week_start date) returns boolean
language plpgsql security definer set search_path = '' as $$
declare recap jsonb;
begin
  if not exists(select 1 from dayclose.members where group_id = target_group and user_id = auth.uid()) then
    raise exception 'Choose a group you belong to'; end if;
  recap := public.weekly_recap(week_start);
  if (recap->>'days')::integer = 0 then raise exception 'There are no check-ins to share for this week'; end if;
  insert into dayclose.messages(group_id,sender_id,body,client_id,activity)
  values(target_group,auth.uid(),'Weekly screen-time recap',gen_random_uuid(),recap) on conflict do nothing;
  return found;
end;
$$;

create or replace function public.get_group_chat(target_group uuid, before_message bigint default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from dayclose.members where group_id = target_group and user_id = auth.uid()) then
    raise exception 'This group is private';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', page.id, 'sender_id', page.sender_id, 'author', p.name, 'body', page.body, 'created_at', page.created_at,
      'activity',page.activity,'avatar_style',p.avatar_style,
      'avatar_path',case when p.profile_visible or p.id=auth.uid() then p.avatar_path end,
      'accomplishment', case when c.id is not null then dayclose.post(c) end
    ) order by page.id)
    from (select * from dayclose.messages m where m.group_id = target_group and (before_message is null or m.id < before_message)
      order by m.id desc limit 50) page
    join dayclose.profiles p on p.id = page.sender_id left join dayclose.checkins c on c.id = page.checkin_id
  ), '[]');
end;
$$;

revoke execute on function dayclose.goal_progress(dayclose.goals),dayclose.add_default_badge(),dayclose.badges(uuid)
from public,anon,authenticated;
revoke execute on function public.open_checkin(date),public.save_checkin(uuid,integer,jsonb),
  public.update_profile(boolean,text,text),public.create_goal(text,text,integer,date),public.personal_goals(),
  public.create_group_badge(uuid,text,integer),public.group_badges(uuid),public.view_profile(uuid),
  public.poke_member(uuid,uuid),public.propose_challenge(uuid,uuid,date,text,integer),public.respond_to_challenge(uuid,boolean),
  public.list_challenges(uuid),public.weekly_recap(date),public.share_weekly_recap(uuid,date) from public,anon;
grant execute on function public.open_checkin(date),public.save_checkin(uuid,integer,jsonb),
  public.update_profile(boolean,text,text),public.create_goal(text,text,integer,date),public.personal_goals(),
  public.create_group_badge(uuid,text,integer),public.group_badges(uuid),public.view_profile(uuid),
  public.poke_member(uuid,uuid),public.propose_challenge(uuid,uuid,date,text,integer),public.respond_to_challenge(uuid,boolean),
  public.list_challenges(uuid),public.weekly_recap(date),public.share_weekly_recap(uuid,date) to authenticated;
