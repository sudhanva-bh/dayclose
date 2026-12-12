alter table dayclose.android_screen_time_grants
  add column slot text not null default 'phone' check (slot in ('phone', 'tab')),
  drop constraint android_screen_time_grants_pkey,
  add primary key (owner_id, slot),
  add unique (owner_id, grant_id);

alter table dayclose.android_screen_time
  add column slot text not null default 'phone' check (slot in ('phone', 'tab')),
  drop constraint android_screen_time_pkey,
  add primary key (owner_id, slot, report_day);

create function public.enable_android_screen_time(
  sync_token text, since_day date, target_grant uuid, target_slot text
) returns date language plpgsql security definer set search_path = '' as $$
declare
  first_day date;
  today date;
begin
  select greatest(since_day, (u.created_at at time zone p.timezone)::date),
         (now() at time zone p.timezone)::date
    into first_day, today
    from dayclose.profiles p join auth.users u on u.id = p.id
    join dayclose.devices d on d.owner_id = p.id and d.slot = target_slot
    where p.id = auth.uid() and d.slot in ('phone', 'tab');
  if today is null or since_day is null or not isfinite(since_day)
    or first_day > today or target_grant is null or sync_token is null or sync_token !~ '^[0-9a-f]{64}$'
    then raise exception 'Choose a configured phone or tablet'; end if;
  insert into dayclose.android_screen_time_grants (owner_id, slot, grant_id, token_hash, first_day)
    values (auth.uid(), target_slot, target_grant, sha256(convert_to(sync_token, 'UTF8')), first_day)
    on conflict (owner_id, slot) do update
      set token_hash = excluded.token_hash, grant_id = excluded.grant_id,
          first_day = least(android_screen_time_grants.first_day, excluded.first_day)
    returning android_screen_time_grants.first_day into first_day;
  return first_day;
end;
$$;

create or replace function public.enable_android_screen_time(sync_token text, since_day date, target_grant uuid)
returns date language sql security definer set search_path = '' as $$
  select public.enable_android_screen_time(sync_token, since_day, target_grant, 'phone');
$$;

create or replace function public.sync_android_screen_time(sync_token text, totals jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  grant_row dayclose.android_screen_time_grants;
  reporting_zone text;
  today date;
begin
  if sync_token is null or sync_token !~ '^[0-9a-f]{64}$' then return false; end if;
  select g.* into grant_row from dayclose.android_screen_time_grants g
    join dayclose.devices d on (d.owner_id, d.slot) = (g.owner_id, g.slot)
    where g.token_hash = sha256(convert_to(sync_token, 'UTF8')) for share of g;
  if not found then return false; end if;
  select timezone into reporting_zone from dayclose.profiles where id = grant_row.owner_id;
  today := (now() at time zone reporting_zone)::date;
  if jsonb_typeof(totals) is distinct from 'array'
    or jsonb_array_length(totals) > 60 then raise exception 'Invalid Android screen time batch'; end if;
  insert into dayclose.android_screen_time as saved
    (owner_id, slot, report_day, minutes, is_final, estimated, observed_at)
  select grant_row.owner_id, grant_row.slot, item.report_day, item.minutes, item.is_final, item.estimated, item.observed_at
    from jsonb_to_recordset(totals) as item (
      report_day date, minutes integer, is_final boolean, estimated boolean, observed_at timestamptz
    )
    where item.report_day between grant_row.first_day and today
      and item.observed_at <= now() + interval '5 minutes'
      and (item.observed_at at time zone reporting_zone)::date >= item.report_day
      and item.is_final = ((item.observed_at at time zone reporting_zone)::date > item.report_day)
    on conflict (owner_id, slot, report_day) do update
      set minutes = excluded.minutes, is_final = excluded.is_final,
          estimated = excluded.estimated, observed_at = excluded.observed_at
      where (excluded.is_final, not excluded.estimated, excluded.observed_at)
          > (saved.is_final, not saved.estimated, saved.observed_at);
  return true;
end;
$$;

create function public.get_device_screen_time(target_day date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(d.slot, jsonb_build_object(
    'minutes', s.minutes, 'is_final', s.is_final, 'estimated', s.estimated,
    'connected', g.grant_id is not null
  )), '{}'::jsonb)
  from dayclose.devices d
  left join dayclose.android_screen_time s
    on (s.owner_id, s.slot, s.report_day) = (d.owner_id, d.slot, target_day)
  left join dayclose.android_screen_time_grants g
    on (g.owner_id, g.slot) = (d.owner_id, d.slot)
  where d.owner_id = auth.uid();
$$;

create or replace function public.get_android_screen_time(target_day date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'minutes', s.minutes, 'is_final', s.is_final, 'estimated', s.estimated
  ) from dayclose.android_screen_time s
  where s.owner_id = auth.uid() and s.slot = 'phone' and s.report_day = target_day;
$$;

revoke execute on function public.enable_android_screen_time(text, date, uuid, text),
  public.get_device_screen_time(date) from public, anon, authenticated;
grant execute on function public.enable_android_screen_time(text, date, uuid, text),
  public.get_device_screen_time(date) to authenticated;
