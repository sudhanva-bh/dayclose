create table dayclose.android_device_apps (
  owner_id uuid not null,
  slot text not null check (slot in ('phone', 'tab')),
  grant_id uuid not null,
  apps jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  primary key (owner_id, slot),
  foreign key (owner_id, slot) references dayclose.android_screen_time_grants (owner_id, slot) on delete cascade
);
alter table dayclose.android_device_apps enable row level security;
revoke all on dayclose.android_device_apps from public, anon, authenticated;

create function dayclose.clear_replaced_device_apps() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.grant_id is distinct from old.grant_id then
    delete from dayclose.android_device_apps
      where owner_id = new.owner_id and slot = new.slot;
  end if;
  return new;
end;
$$;

create trigger android_screen_time_grant_replaced
  after update of grant_id on dayclose.android_screen_time_grants
  for each row execute function dayclose.clear_replaced_device_apps();

revoke execute on function dayclose.clear_replaced_device_apps() from public, anon, authenticated;

create function public.sync_android_recent_apps(sync_token text, apps jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  grant_row dayclose.android_screen_time_grants;
  normalized jsonb;
begin
  if sync_token is null or sync_token !~ '^[0-9a-f]{64}$' then return false; end if;
  select g.* into grant_row from dayclose.android_screen_time_grants g
    join dayclose.devices d using (owner_id, slot)
    where g.token_hash = sha256(convert_to(sync_token, 'UTF8')) for share of g;
  if not found then return false; end if;
  if jsonb_typeof(apps) is distinct from 'array' or jsonb_array_length(apps) > 500
    then raise exception 'Invalid Android app list'; end if;
  if exists (
    select 1 from jsonb_array_elements(apps) as item
    where jsonb_typeof(item) is distinct from 'object'
      or (item - 'package' - 'name') <> '{}'::jsonb
      or jsonb_typeof(item->'package') is distinct from 'string'
      or jsonb_typeof(item->'name') is distinct from 'string'
      or length(item->>'package') > 200
      or (item->>'package') !~ '^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$'
      or char_length(btrim(item->>'name')) not between 1 and 120
  ) then
    raise exception 'Invalid Android app entry';
  end if;

  select coalesce((
    select jsonb_agg(jsonb_build_object('package', dedup.package, 'name', dedup.name)
      order by lower(dedup.name), dedup.package)
    from (
      select distinct on (item->>'package')
        item->>'package' as package,
        btrim(item->>'name') as name
      from jsonb_array_elements(apps) as item
      order by item->>'package', length(btrim(item->>'name')) desc
    ) dedup
  ), '[]'::jsonb) into normalized;

  insert into dayclose.android_device_apps (owner_id, slot, grant_id, apps, updated_at)
  values (grant_row.owner_id, grant_row.slot, grant_row.grant_id, normalized, now())
  on conflict (owner_id, slot) do update
    set grant_id = excluded.grant_id,
        apps = excluded.apps,
        updated_at = excluded.updated_at;
  return true;
end;
$$;

create or replace function public.get_device_preferences() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(d.slot, jsonb_build_object(
    'visible', coalesce(p.visible, true),
    'productivity_apps', coalesce(p.productivity_apps, '{}'),
    'productivity_revision', coalesce(p.productivity_revision, 0),
    'connected', g.grant_id is not null,
    'last_synced_at', (select max(s.observed_at) from dayclose.android_screen_time s
      where (s.owner_id, s.slot) = (d.owner_id, d.slot) and g.grant_id is not null),
    'available_apps', case when g.grant_id is not null and a.grant_id = g.grant_id then a.apps else null end
  )), '{}')
  from dayclose.devices d
  left join dayclose.device_preferences p using(owner_id, slot)
  left join dayclose.android_screen_time_grants g using(owner_id, slot)
  left join dayclose.android_device_apps a using(owner_id, slot)
  where d.owner_id = auth.uid();
$$;

revoke execute on function public.sync_android_recent_apps(text, jsonb) from public, anon, authenticated;
grant execute on function public.sync_android_recent_apps(text, jsonb) to anon, authenticated;
