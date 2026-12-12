create table dayclose.android_screen_time_grants (
  owner_id uuid primary key references dayclose.profiles on delete cascade,
  grant_id uuid not null,
  token_hash bytea not null unique,
  first_day date not null
);

create table dayclose.android_screen_time (
  owner_id uuid not null references dayclose.profiles on delete cascade,
  report_day date not null,
  minutes integer not null check (minutes between 0 and 1500),
  is_final boolean not null,
  estimated boolean not null,
  observed_at timestamptz not null,
  primary key (owner_id, report_day)
);

alter table dayclose.android_screen_time_grants enable row level security;
alter table dayclose.android_screen_time enable row level security;
revoke all on dayclose.android_screen_time_grants, dayclose.android_screen_time
  from public, anon, authenticated;

create function public.enable_android_screen_time(sync_token text, since_day date, target_grant uuid)
returns date language plpgsql security definer set search_path = '' as $$
declare
  first_day date;
  today date;
begin
  select greatest(since_day, (u.created_at at time zone p.timezone)::date),
         (now() at time zone p.timezone)::date
    into first_day, today
    from dayclose.profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid();
  if today is null or since_day is null or not isfinite(since_day)
    or first_day > today or target_grant is null or sync_token is null or sync_token !~ '^[0-9a-f]{64}$'
    then raise exception 'Invalid Android screen time setup'; end if;
  insert into dayclose.android_screen_time_grants (owner_id, grant_id, token_hash, first_day)
    values (auth.uid(), target_grant, sha256(convert_to(sync_token, 'UTF8')), first_day)
    on conflict (owner_id) do update
      set token_hash = excluded.token_hash, grant_id = excluded.grant_id,
          first_day = least(android_screen_time_grants.first_day, excluded.first_day)
    returning android_screen_time_grants.first_day into first_day;
  return first_day;
end;
$$;

create function public.disable_android_screen_time(target_grant uuid)
returns void language sql security definer set search_path = '' as $$
  delete from dayclose.android_screen_time_grants where owner_id = auth.uid() and grant_id = target_grant;
$$;

create function public.sync_android_screen_time(sync_token text, totals jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  grant_row dayclose.android_screen_time_grants;
  reporting_zone text;
  today date;
begin
  if sync_token is null or sync_token !~ '^[0-9a-f]{64}$' then return false; end if;
  select * into grant_row from dayclose.android_screen_time_grants g
    where g.token_hash = sha256(convert_to(sync_token, 'UTF8')) for share;
  if not found then return false; end if;
  select timezone into reporting_zone from dayclose.profiles where id = grant_row.owner_id;
  today := (now() at time zone reporting_zone)::date;
  if jsonb_typeof(totals) is distinct from 'array'
    or jsonb_array_length(totals) > 60 then raise exception 'Invalid Android screen time batch'; end if;

  insert into dayclose.android_screen_time as saved
    (owner_id, report_day, minutes, is_final, estimated, observed_at)
  select grant_row.owner_id, item.report_day, item.minutes, item.is_final, item.estimated, item.observed_at
    from jsonb_to_recordset(totals) as item (
      report_day date, minutes integer, is_final boolean, estimated boolean, observed_at timestamptz
    )
    where item.report_day between grant_row.first_day and today
      and item.observed_at <= now() + interval '5 minutes'
      and (item.observed_at at time zone reporting_zone)::date >= item.report_day
      and item.is_final = ((item.observed_at at time zone reporting_zone)::date > item.report_day)
    on conflict (owner_id, report_day) do update
      set minutes = excluded.minutes, is_final = excluded.is_final,
          estimated = excluded.estimated, observed_at = excluded.observed_at
      where (excluded.is_final, not excluded.estimated, excluded.observed_at)
          > (saved.is_final, not saved.estimated, saved.observed_at);
  return true;
end;
$$;

create function public.get_android_screen_time(target_day date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'minutes', usage.minutes, 'is_final', usage.is_final, 'estimated', usage.estimated
  ) from dayclose.android_screen_time usage
    where usage.owner_id = auth.uid() and usage.report_day = target_day;
$$;

revoke execute on function public.enable_android_screen_time(text, date, uuid),
  public.disable_android_screen_time(uuid), public.sync_android_screen_time(text, jsonb),
  public.get_android_screen_time(date) from public, anon, authenticated;
grant execute on function public.enable_android_screen_time(text, date, uuid),
  public.disable_android_screen_time(uuid), public.get_android_screen_time(date) to authenticated;
grant execute on function public.sync_android_screen_time(text, jsonb) to anon;
