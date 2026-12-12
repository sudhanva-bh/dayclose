create table dayclose.device_preferences (
  owner_id uuid not null references dayclose.profiles on delete cascade,
  slot text not null check (slot in ('phone','tab','laptop')),
  visible boolean not null default true,
  productivity_apps text[] not null default '{}',
  productivity_revision integer not null default 0,
  primary key (owner_id, slot)
);
alter table dayclose.device_preferences enable row level security;
revoke all on dayclose.device_preferences from public, anon, authenticated;

alter table dayclose.android_screen_time
  add column productivity_minutes integer not null default 0 check (productivity_minutes between 0 and 1500),
  add column productivity_revision integer not null default 0;

create function public.get_device_preferences() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(d.slot, jsonb_build_object(
    'visible',coalesce(p.visible,true),
    'productivity_apps',coalesce(p.productivity_apps,'{}'),
    'productivity_revision',coalesce(p.productivity_revision,0),
    'connected',g.grant_id is not null,
    'last_synced_at',(select max(s.observed_at) from dayclose.android_screen_time s
      where (s.owner_id,s.slot)=(d.owner_id,d.slot) and g.grant_id is not null)
  )), '{}')
  from dayclose.devices d
  left join dayclose.device_preferences p using(owner_id,slot)
  left join dayclose.android_screen_time_grants g using(owner_id,slot)
  where d.owner_id=auth.uid();
$$;


create function public.set_device_preferences(
  target_slot text, share_device boolean, packages text[], expected_revision integer
) returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); normalized text[];
begin
  if share_device is null or expected_revision is null or packages is null or cardinality(packages)>100
    or exists (select 1 from unnest(packages) app where app is null or length(app)>200
      or app !~ '^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$')
    or (target_slot='laptop' and cardinality(packages)>0)
    then raise exception 'Enter up to 100 valid Android package IDs'; end if;
  perform 1 from dayclose.devices where owner_id=uid and slot=target_slot for update;
  if not found then raise exception 'Choose one of your configured devices'; end if;
  select coalesce(array_agg(distinct app order by app),'{}') into normalized from unnest(packages) app;
  insert into dayclose.device_preferences as old (owner_id,slot,visible,productivity_apps,productivity_revision)
    select uid,target_slot,share_device,normalized,case when cardinality(normalized)>0 then 1 else 0 end
    where expected_revision=0 or exists(select 1 from dayclose.device_preferences where owner_id=uid and slot=target_slot)
  on conflict (owner_id,slot) do update set visible=excluded.visible, productivity_apps=excluded.productivity_apps,
    productivity_revision=old.productivity_revision+(old.productivity_apps<>excluded.productivity_apps)::integer
    where old.productivity_revision=expected_revision;
  if not found then raise exception 'Device settings changed. Reload and try again'; end if;
end;
$$;

create function public.get_android_productivity_config(sync_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'slot',g.slot,'revision',coalesce(p.productivity_revision,0),'packages',coalesce(p.productivity_apps,'{}')
  )
  from dayclose.android_screen_time_grants g join dayclose.devices d using(owner_id,slot)
  left join dayclose.device_preferences p using(owner_id,slot)
  where sync_token ~ '^[0-9a-f]{64}$' and g.token_hash=sha256(convert_to(sync_token,'UTF8'));
$$;

create or replace function public.sync_android_screen_time(sync_token text, totals jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  grant_row dayclose.android_screen_time_grants;
  reporting_zone text;
  today date;
  current_revision integer;
begin
  if sync_token is null or sync_token !~ '^[0-9a-f]{64}$' then return false; end if;
  select g.* into grant_row from dayclose.android_screen_time_grants g
    join dayclose.devices d using(owner_id,slot)
    where g.token_hash=sha256(convert_to(sync_token,'UTF8')) for share of g;
  if not found then return false; end if;
  select timezone into reporting_zone from dayclose.profiles where id=grant_row.owner_id;
  today := (now() at time zone reporting_zone)::date;
  select coalesce((select p.productivity_revision from dayclose.device_preferences p
    where (p.owner_id,p.slot)=(grant_row.owner_id,grant_row.slot)),0) into current_revision;
  if jsonb_typeof(totals) is distinct from 'array' or jsonb_array_length(totals)>60
    then raise exception 'Invalid Android screen time batch'; end if;
  if exists(select 1 from jsonb_to_recordset(totals) as i(minutes integer, productivity_minutes integer, productivity_revision integer)
    where coalesce(i.productivity_minutes,0) not between 0 and i.minutes
      or (i.productivity_revision is null and coalesce(i.productivity_minutes,0)>0))
    then raise exception 'Invalid productivity totals'; end if;
  if exists(select 1 from jsonb_to_recordset(totals) as i(productivity_revision integer)
    where i.productivity_revision is not null and i.productivity_revision<>current_revision)
    then raise exception 'Productivity settings changed. Refresh the device configuration and retry'; end if;
  insert into dayclose.android_screen_time as saved
    (owner_id,slot,report_day,minutes,is_final,estimated,observed_at,productivity_minutes,productivity_revision)
  select grant_row.owner_id,grant_row.slot,i.report_day,i.minutes-coalesce(i.productivity_minutes,0),
    i.is_final,i.estimated,i.observed_at,coalesce(i.productivity_minutes,0),coalesce(i.productivity_revision,0)
  from jsonb_to_recordset(totals) as i(
    report_day date,minutes integer,is_final boolean,estimated boolean,observed_at timestamptz,
    productivity_minutes integer,productivity_revision integer
  )
  where i.report_day between grant_row.first_day and today and i.observed_at<=now()+interval '5 minutes'
    and (i.observed_at at time zone reporting_zone)::date>=i.report_day
    and i.is_final=((i.observed_at at time zone reporting_zone)::date>i.report_day)
    and coalesce(i.productivity_revision,0)=current_revision
  on conflict (owner_id,slot,report_day) do update set minutes=excluded.minutes,is_final=excluded.is_final,
    estimated=excluded.estimated,observed_at=excluded.observed_at,productivity_minutes=excluded.productivity_minutes,
    productivity_revision=excluded.productivity_revision
    where (excluded.is_final,excluded.productivity_revision,not excluded.estimated,excluded.observed_at)
      > (saved.is_final,saved.productivity_revision,not saved.estimated,saved.observed_at);
  return true;
end;
$$;

create or replace function public.get_device_screen_time(target_day date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(d.slot,jsonb_build_object(
    'minutes',s.minutes,'is_final',s.is_final,'estimated',s.estimated,
    'connected',g.grant_id is not null,'productivity_minutes',s.productivity_minutes,
    'productivity_pending',coalesce(p.productivity_revision,0)>coalesce(s.productivity_revision,0)
  )), '{}')
  from dayclose.devices d left join dayclose.android_screen_time s
    on (s.owner_id,s.slot,s.report_day)=(d.owner_id,d.slot,target_day)
  left join dayclose.android_screen_time_grants g on (g.owner_id,g.slot)=(d.owner_id,d.slot)
  left join dayclose.device_preferences p on (p.owner_id,p.slot)=(d.owner_id,d.slot)
  where d.owner_id=auth.uid();
$$;

revoke execute on function public.get_device_preferences(),public.set_device_preferences(text,boolean,text[],integer),
  public.get_android_productivity_config(text) from public,anon,authenticated;
grant execute on function public.get_device_preferences(),public.set_device_preferences(text,boolean,text[],integer) to authenticated;
grant execute on function public.get_android_productivity_config(text) to anon,authenticated;

create function dayclose.sync_active(target_user uuid, target_slot text default null) returns boolean
language sql stable set search_path = '' as $$
  select exists(select 1 from dayclose.android_screen_time_grants g join dayclose.devices d using(owner_id,slot)
    where g.owner_id=target_user and (target_slot is null or g.slot=target_slot));
$$;

create function dayclose.device_is_shared(target_user uuid,target_slot text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select p.visible from dayclose.device_preferences p where (p.owner_id,p.slot)=(target_user,target_slot)),true);
$$;

create or replace function dayclose.can_read(key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when split_part(key,'/',1)=auth.uid()::text
    then not dayclose.sync_active(auth.uid(),split_part(key,'/',3))
      or not exists (select 1 from dayclose.entries e join dayclose.checkins c on c.id=e.checkin_id
        where e.object_key=key and c.published_at is not null)
    else exists (
      select 1 from dayclose.entries e join dayclose.checkins c on c.id=e.checkin_id
      join dayclose.shares s using(checkin_id) join dayclose.members m using(group_id)
      where e.object_key=key and m.user_id=auth.uid()
        and dayclose.device_is_shared(c.owner_id,e.slot) and not dayclose.sync_active(c.owner_id,e.slot)
    ) end;
$$;

-- Preserve the saved rows while filtering screenshot-backed history at the read boundary.
create or replace function dayclose.post(c dayclose.checkins) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id',c.id,'day',c.day,'author',p.name,'owner_id',c.owner_id,'published_at',c.published_at,
    'qualifies',c.qualifies,'revision',c.revision,
    'checkin_timing',case when dayclose.sync_active(c.owner_id) then 'not_applicable'
      when c.qualifies then 'on_time' else 'late' end,
    'entries',coalesce((select jsonb_agg(to_jsonb(e)-'checkin_id' order by array_position(array['phone','tab','laptop'],e.slot))
      from dayclose.entries e where e.checkin_id=c.id and not dayclose.sync_active(c.owner_id,e.slot)
      and (c.owner_id=auth.uid() or dayclose.device_is_shared(c.owner_id,e.slot))), '[]')
  ) from dayclose.profiles p where p.id=c.owner_id;
$$;

create or replace function public.open_checkin(report_day date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  if exists(select 1 from dayclose.checkin_scores s where s.owner_id=auth.uid() and s.report_day=open_checkin.report_day)
     and not exists(select 1 from dayclose.checkins c where c.owner_id=auth.uid() and c.day=report_day and c.published_at is not null)
  then raise exception 'This date was already finalized. A deleted check-in cannot be replaced.'; end if;
  result := dayclose.open_draft(report_day);
  return jsonb_set(result,'{uploads}',coalesce((select jsonb_object_agg(key,value)
    from jsonb_each(result->'uploads') where not dayclose.sync_active(auth.uid(),key)), '{}'));
end;
$$;

create function dayclose.shared_checkin_minutes(c dayclose.checkins) returns bigint
language sql stable set search_path = '' as $$
  select sum(e.minutes) from dayclose.entries e where e.checkin_id=c.id
    and dayclose.device_is_shared(c.owner_id,e.slot) and not dayclose.sync_active(c.owner_id,e.slot);
$$;

create or replace function public.view_profile(target_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id',p.id,'name',p.name,'avatar_style',p.avatar_style,'avatar_path',p.avatar_path,'badges',dayclose.badges(p.id),
    'auto_sync',dayclose.sync_active(p.id),
    'usage',coalesce((select jsonb_agg(jsonb_build_object(
      'day',c.day,'minutes',v.minutes,'qualifies',c.qualifies,
      'checkin_timing',case when dayclose.sync_active(c.owner_id) then 'not_applicable'
        when c.qualifies then 'on_time' else 'late' end
    ) order by c.day) from dayclose.checkins c
    cross join lateral (select dayclose.shared_checkin_minutes(c) as minutes) v
    where c.owner_id=p.id and c.published_at is not null and c.day>=(now() at time zone p.timezone)::date-29
      and v.minutes is not null), '[]')
  ) from dayclose.profiles p
  where p.id=target_user and auth.uid() is not null and (p.id=auth.uid() or p.profile_visible);
$$;

create function dayclose.visible_recap(target_user uuid, week_start date, shared boolean) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('kind','recap','week_start',week_start,
    'days',count(*) filter(where c.day>=week_start and v.minutes is not null),
    'previous_days',count(*) filter(where c.day<week_start and v.minutes is not null),
    'average',round(avg(v.minutes) filter(where c.day>=week_start)),
    'previous_average',round(avg(v.minutes) filter(where c.day<week_start)))
  from dayclose.checkins c join dayclose.checkin_scores s on (s.owner_id,s.report_day)=(c.owner_id,c.day)
  cross join lateral (
    select case when shared then dayclose.shared_checkin_minutes(c) else (
      select sum(e.minutes) from dayclose.entries e where e.checkin_id=c.id
        and not dayclose.sync_active(c.owner_id,e.slot)
    ) end as minutes
  ) v
  where c.owner_id=target_user and c.published_at is not null and c.day between week_start-7 and week_start+6;
$$;

create or replace function public.weekly_recap(week_start date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare today date;
begin
  select (now() at time zone timezone)::date into today from dayclose.profiles where id=auth.uid();
  if today is null or week_start is null or not isfinite(week_start) or extract(isodow from week_start)<>1
    or week_start+7>today then raise exception 'Choose a completed Monday–Sunday week'; end if;
  return dayclose.visible_recap(auth.uid(),week_start,false);
end;
$$;

create or replace function public.share_weekly_recap(target_group uuid,week_start date) returns boolean
language plpgsql security definer set search_path = '' as $$
declare recap jsonb;
begin
  if not exists(select 1 from dayclose.members where group_id=target_group and user_id=auth.uid()) then
    raise exception 'Choose a group you belong to'; end if;
  perform public.weekly_recap(week_start);
  recap := dayclose.visible_recap(auth.uid(),week_start,true);
  if (recap->>'days')::int=0 then raise exception 'There are no visible check-ins to share for this week'; end if;
  insert into dayclose.messages(group_id,sender_id,body,client_id,activity)
    values(target_group,auth.uid(),'Weekly screen-time recap',gen_random_uuid(),recap) on conflict do nothing;
  return found;
end;
$$;

revoke execute on function dayclose.sync_active(uuid,text),dayclose.device_is_shared(uuid,text),
  dayclose.shared_checkin_minutes(dayclose.checkins),dayclose.visible_recap(uuid,date,boolean) from public,anon,authenticated;

create or replace function public.get_group_chat(target_group uuid, before_message bigint default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from dayclose.members where group_id = target_group and user_id = auth.uid()) then
    raise exception 'This group is private';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', page.id, 'sender_id', page.sender_id, 'author', p.name, 'body', page.body, 'created_at', page.created_at,
      'activity', case when duel.id is not null then dayclose.duel_activity(duel)
        when page.activity->>'kind'='recap' then dayclose.visible_recap(page.sender_id,(page.activity->>'week_start')::date,true)
        else page.activity end,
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

create or replace function public.get_mobile_chat_preview(target_push bigint, chat_access text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'group', g.name, 'sender', p.name,
    'message', case when m.checkin_id is not null then 'Shared an accomplishment' else m.body end,
    'accomplishment_minutes', case when m.checkin_id is not null then
      dayclose.shared_checkin_minutes(c) end,
    'sent_at', extract(epoch from m.created_at)::bigint * 1000
  )
  from dayclose.mobile_push_queue q
  join dayclose.mobile_push_devices d on d.installation = q.installation
  join dayclose.messages m on (m.id, m.group_id) = (q.message_id, q.group_id)
  left join dayclose.checkins c on c.id=m.checkin_id
  join dayclose.groups g on g.id = q.group_id
  join dayclose.profiles p on p.id = m.sender_id
  join dayclose.members member on (member.group_id, member.user_id) = (q.group_id, d.owner_id)
  where q.id = target_push and q.kind = 'chat' and 'chat' = any(d.kinds)
    and chat_access ~ '^[0-9a-f]{64}$'
    and q.chat_access_hash = sha256(convert_to(chat_access, 'UTF8'))
    and now() < q.chat_access_until;
$$;

create or replace function dayclose.group_challenge_days(c dayclose.group_challenges)
returns table(day date, minutes bigint) language sql stable set search_path = '' as $$
  select d.day, case when c.mode = 'combined' then sum(visible.minutes) else max(visible.minutes)::bigint end
    from dayclose.shares s join dayclose.checkins d on d.id = s.checkin_id
    join dayclose.checkin_scores score on score.owner_id = d.owner_id and score.report_day = d.day
    cross join lateral (select dayclose.shared_checkin_minutes(d) as minutes) visible
    where visible.minutes is not null and s.group_id = c.group_id and d.owner_id = any(c.participants) and d.day between c.start_day and c.end_day
      and score.saved_at < c.deadline and s.shared_at < c.deadline
    group by d.day having count(*) = cardinality(c.participants);
$$;
