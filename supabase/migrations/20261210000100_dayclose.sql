create schema dayclose;
revoke all on schema dayclose from public;
grant usage on schema dayclose to authenticated;

create table dayclose.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  timezone text not null
);

create table dayclose.devices (
  owner_id uuid not null references dayclose.profiles on delete cascade,
  slot text not null check (slot in ('phone', 'tab', 'laptop')),
  name text not null check (char_length(name) between 1 and 40),
  primary key (owner_id, slot)
);

create table dayclose.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  owner_id uuid not null references dayclose.profiles on delete cascade
);

create table dayclose.members (
  group_id uuid not null references dayclose.groups on delete cascade,
  user_id uuid not null references dayclose.profiles on delete cascade,
  primary key (group_id, user_id)
);
create index on dayclose.members (user_id);

create table dayclose.invites (
  token uuid primary key default gen_random_uuid(),
  group_id uuid not null references dayclose.groups on delete cascade,
  expires_at timestamptz not null default (now() + interval '7 days'),
  redeemed_by uuid references dayclose.profiles on delete cascade
);

create table dayclose.checkins (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references dayclose.profiles on delete cascade,
  day date not null check (day > '-infinity' and day < 'infinity'),
  timezone text not null,
  published_at timestamptz,
  qualifies boolean not null default false,
  revision integer not null default 0,
  unique (owner_id, day)
);

create table dayclose.entries (
  checkin_id uuid not null references dayclose.checkins on delete cascade,
  slot text not null check (slot in ('phone', 'tab', 'laptop')),
  device_name text not null,
  minutes integer not null check (minutes between 0 and 1440),
  object_key text not null unique,
  primary key (checkin_id, slot)
);

create table dayclose.shares (
  checkin_id uuid not null references dayclose.checkins on delete cascade,
  group_id uuid not null references dayclose.groups on delete cascade,
  primary key (checkin_id, group_id)
);
create index on dayclose.shares (group_id);

alter table dayclose.profiles enable row level security;
alter table dayclose.devices enable row level security;
alter table dayclose.groups enable row level security;
alter table dayclose.members enable row level security;
alter table dayclose.invites enable row level security;
alter table dayclose.checkins enable row level security;
alter table dayclose.entries enable row level security;
alter table dayclose.shares enable row level security;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('checkin-screenshots', 'checkin-screenshots', false, 4194304, array['image/jpeg']);

create function dayclose.can_upload(key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from dayclose.checkins c
    join dayclose.devices d on d.owner_id = c.owner_id
    where c.owner_id = auth.uid()
      and key ~ ('^' || c.owner_id || '/' || c.id || '/' || d.slot ||
        '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$')
  );
$$;

create function dayclose.can_read(key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select split_part(key, '/', 1) = auth.uid()::text or exists (
    select 1 from dayclose.entries e
    join dayclose.shares s using (checkin_id)
    join dayclose.members m using (group_id)
    where e.object_key = key and m.user_id = auth.uid()
  );
$$;

create function dayclose.can_delete(key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select split_part(key, '/', 1) = auth.uid()::text and not exists (
    select 1 from dayclose.entries e where e.object_key = key
  );
$$;

create policy "Upload to own check-in" on storage.objects for insert to authenticated
with check (bucket_id = 'checkin-screenshots' and dayclose.can_upload(name));
create policy "Read own or shared screenshots" on storage.objects for select to authenticated
using (bucket_id = 'checkin-screenshots' and dayclose.can_read(name));
create policy "Delete own unused screenshots" on storage.objects for delete to authenticated
using (bucket_id = 'checkin-screenshots' and dayclose.can_delete(name));

create function dayclose.post(c dayclose.checkins) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'day', c.day, 'author', p.name, 'owner_id', c.owner_id,
    'published_at', c.published_at, 'qualifies', c.qualifies, 'revision', c.revision,
    'entries', coalesce((
      select jsonb_agg(to_jsonb(e) - 'checkin_id' order by array_position(array['phone','tab','laptop'], e.slot))
      from dayclose.entries e where e.checkin_id = c.id
    ), '[]'::jsonb)
  ) from dayclose.profiles p where p.id = c.owner_id;
$$;

create function public.save_settings(display_name text, time_zone text, device_names jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Sign in first'; end if;
  if not exists (select 1 from pg_timezone_names where name = time_zone) then
    raise exception 'Select a valid timezone';
  end if;
  if jsonb_typeof(device_names) is distinct from 'object'
    or nullif(btrim(device_names->>'phone'), '') is null
    or exists (select 1 from jsonb_each(device_names) d
      where d.key not in ('phone','tab','laptop') or jsonb_typeof(d.value) <> 'string') then
    raise exception 'A primary phone is required';
  end if;
  insert into dayclose.profiles values (uid, btrim(display_name), time_zone)
  on conflict (id) do update set name = excluded.name, timezone = excluded.timezone;
  delete from dayclose.devices where owner_id = uid;
  insert into dayclose.devices
  select uid, d.key, btrim(d.value) from jsonb_each_text(device_names) d
  where btrim(d.value) <> '';
end;
$$;

create function public.workspace() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'profile', (select to_jsonb(p) - 'id' from dayclose.profiles p where p.id = auth.uid()),
    'devices', coalesce((select jsonb_object_agg(d.slot, d.name) from dayclose.devices d where d.owner_id = auth.uid()), '{}'),
    'groups', coalesce((select jsonb_agg(to_jsonb(g) order by g.name) from dayclose.groups g
      join dayclose.members m on m.group_id = g.id where m.user_id = auth.uid()), '[]'),
    'storage_bytes', coalesce((select sum((o.metadata->>'size')::bigint) from storage.objects o
      where o.bucket_id = 'checkin-screenshots' and split_part(o.name, '/', 1) = auth.uid()::text), 0),
    'posts', coalesce((select jsonb_agg(dayclose.post(c) order by c.day desc) from dayclose.checkins c
      where c.owner_id = auth.uid() and c.published_at is not null), '[]')
  );
$$;

create function public.create_group(group_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare created_id uuid;
begin
  insert into dayclose.groups (name, owner_id) values (btrim(group_name), auth.uid()) returning id into created_id;
  insert into dayclose.members values (created_id, auth.uid());
  return created_id;
end;
$$;

create function public.create_invite(target_group uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare invite_token uuid;
begin
  if not exists (select 1 from dayclose.groups where id = target_group and owner_id = auth.uid()) then
    raise exception 'Only the group owner can invite';
  end if;
  insert into dayclose.invites (group_id) values (target_group) returning token into invite_token;
  return invite_token;
end;
$$;

create function public.accept_invite(invite_token uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare invitation dayclose.invites;
begin
  select * into invitation from dayclose.invites where token = invite_token for update;
  if invitation.token is null or invitation.expires_at <= now() then
    raise exception 'This invite has expired or already been used';
  end if;
  if invitation.redeemed_by is not null then
    if invitation.redeemed_by = auth.uid() and exists (select 1 from dayclose.members
      where group_id = invitation.group_id and user_id = auth.uid()) then
      return invitation.group_id;
    end if;
    raise exception 'This invite has expired or already been used';
  end if;
  insert into dayclose.members values (invitation.group_id, auth.uid()) on conflict do nothing;
  update dayclose.invites set redeemed_by = auth.uid() where token = invite_token;
  return invitation.group_id;
end;
$$;

create function public.remove_member(target_group uuid, target_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare group_owner uuid;
begin
  select owner_id into group_owner from dayclose.groups where id = target_group for update;
  if group_owner is null or auth.uid() is null or target_user = group_owner or
    (target_user <> auth.uid() and group_owner <> auth.uid()) then
    raise exception 'This member cannot be removed';
  end if;
  delete from dayclose.members where group_id = target_group and user_id = target_user;
end;
$$;

create function public.group_feed(target_group uuid, report_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from dayclose.members m where m.group_id = target_group and m.user_id = auth.uid()) then
    raise exception 'This group is private';
  end if;
  return jsonb_build_object(
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.name)
      from dayclose.members m join dayclose.profiles p on p.id = m.user_id where m.group_id = target_group), '[]'),
    'posts', coalesce((select jsonb_agg(dayclose.post(c) order by c.published_at desc)
      from dayclose.shares s join dayclose.checkins c on c.id = s.checkin_id
      where s.group_id = target_group and c.day = report_day and c.published_at is not null), '[]')
  );
end;
$$;

create function public.open_checkin(report_day date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c dayclose.checkins; tz text;
begin
  select timezone into tz from dayclose.profiles where id = auth.uid();
  if tz is null or report_day is null or not isfinite(report_day) or report_day > (now() at time zone tz)::date then
    raise exception 'Choose today or a past date';
  end if;
  insert into dayclose.checkins (owner_id, day, timezone) values (auth.uid(), report_day, tz)
  on conflict (owner_id, day) do nothing;
  select * into c from dayclose.checkins where owner_id = auth.uid() and day = report_day;
  return dayclose.post(c) || jsonb_build_object(
    'group_ids', coalesce((select jsonb_agg(s.group_id) from dayclose.shares s where s.checkin_id = c.id), '[]'),
    'uploads', coalesce((
      select jsonb_object_agg(recent.slot, recent.name) from (
        select distinct on (split_part(o.name, '/', 3)) split_part(o.name, '/', 3) as slot, o.name
        from storage.objects o
        where o.bucket_id = 'checkin-screenshots'
          and split_part(o.name, '/', 1) = c.owner_id::text and split_part(o.name, '/', 2) = c.id::text
          and o.created_at > coalesce(c.published_at, '-infinity'::timestamptz)
        order by split_part(o.name, '/', 3), o.created_at desc
      ) recent
    ), '{}')
  );
end;
$$;

create function public.publish_checkin(target_id uuid, expected_revision integer, items jsonb, group_ids uuid[])
returns text[]
language plpgsql security definer set search_path = '' as $$
declare c dayclose.checkins; item record; object_time timestamptz; saved_name text;
  earned boolean; unused text[]; prepared jsonb := '[]';
begin
  select * into c from dayclose.checkins where id = target_id and owner_id = auth.uid() for update;
  if c.id is null then raise exception 'Check-in not found'; end if;
  if expected_revision is distinct from c.revision then raise exception 'This check-in changed. Reopen it before saving.'; end if;
  if jsonb_typeof(items) is distinct from 'array' then raise exception 'Add a device screenshot'; end if;
  if jsonb_array_length(items) not between 1 and 3 or coalesce(cardinality(group_ids), 0) = 0 then
    raise exception 'Add at least one device screenshot and choose a group';
  end if;
  if exists (select 1 from unnest(group_ids) selected(id) where not exists (
    select 1 from dayclose.members m where m.group_id = selected.id and m.user_id = c.owner_id
  )) then raise exception 'Choose a group you belong to'; end if;
  earned := c.qualifies;
  for item in select * from jsonb_to_recordset(items) as i(slot text, minutes integer, object_key text) loop
    select coalesce(
      (select e.device_name from dayclose.entries e where e.checkin_id = c.id and e.slot = item.slot and e.object_key = item.object_key),
      (select d.name from dayclose.devices d where d.owner_id = c.owner_id and d.slot = item.slot)
    ) into saved_name;
    select o.created_at into object_time from storage.objects o
    where o.bucket_id = 'checkin-screenshots' and o.name = item.object_key
      and split_part(o.name, '/', 1) = c.owner_id::text
      and split_part(o.name, '/', 2) = c.id::text and split_part(o.name, '/', 3) = item.slot;
    if saved_name is null or object_time is null or item.minutes is null or item.minutes not between 0 and 1440 then
      raise exception 'Each selected device needs an uploaded screenshot and valid minutes';
    end if;
    earned := earned or object_time < ((c.day + 1 + time '01:00') at time zone c.timezone);
    prepared := prepared || jsonb_build_object(
      'slot', item.slot, 'device_name', saved_name, 'minutes', item.minutes, 'object_key', item.object_key
    );
  end loop;
  select coalesce(array_agg(o.name), '{}') into unused from storage.objects o
  where o.bucket_id = 'checkin-screenshots' and split_part(o.name, '/', 1) = c.owner_id::text
    and split_part(o.name, '/', 2) = c.id::text and o.created_at <= statement_timestamp()
    and not exists (select 1 from jsonb_array_elements(prepared) i where i->>'object_key' = o.name);
  delete from dayclose.entries where checkin_id = c.id;
  insert into dayclose.entries
  select c.id, i.* from jsonb_to_recordset(prepared) as i(slot text, device_name text, minutes integer, object_key text);
  delete from dayclose.shares where checkin_id = c.id;
  insert into dayclose.shares select distinct c.id, id from unnest(group_ids) as groups(id);
  update dayclose.checkins set published_at = now(), qualifies = earned, revision = revision + 1 where id = c.id;
  return unused;
end;
$$;

create function public.delete_checkin(target_id uuid) returns text[]
language plpgsql security definer set search_path = '' as $$
declare owner uuid; files text[];
begin
  delete from dayclose.checkins where id = target_id and owner_id = auth.uid() returning owner_id into owner;
  if owner is null then raise exception 'Check-in not found'; end if;
  select coalesce(array_agg(name), '{}') into files from storage.objects
    where bucket_id = 'checkin-screenshots' and split_part(name, '/', 1) = owner::text
      and split_part(name, '/', 2) = target_id::text;
  return files;
end;
$$;

revoke execute on all functions in schema dayclose from public, anon, authenticated;
grant execute on function dayclose.can_upload(text), dayclose.can_read(text), dayclose.can_delete(text) to authenticated;
revoke execute on function public.save_settings(text,text,jsonb), public.workspace(),
  public.create_group(text), public.create_invite(uuid), public.accept_invite(uuid),
  public.remove_member(uuid,uuid), public.group_feed(uuid,date), public.open_checkin(date),
  public.publish_checkin(uuid,integer,jsonb,uuid[]), public.delete_checkin(uuid) from public, anon;
grant execute on function public.save_settings(text,text,jsonb), public.workspace(),
  public.create_group(text), public.create_invite(uuid), public.accept_invite(uuid),
  public.remove_member(uuid,uuid), public.group_feed(uuid,date), public.open_checkin(date),
  public.publish_checkin(uuid,integer,jsonb,uuid[]), public.delete_checkin(uuid) to authenticated;
