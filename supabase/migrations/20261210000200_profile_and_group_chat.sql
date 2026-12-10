create table dayclose.messages (
  id bigint generated always as identity primary key,
  group_id uuid not null references dayclose.groups on delete cascade,
  sender_id uuid not null references dayclose.profiles on delete cascade,
  created_at timestamptz not null default now(),
  body text,
  checkin_id uuid,
  client_id uuid,
  foreign key (checkin_id, group_id) references dayclose.shares on delete cascade,
  unique (checkin_id, group_id),
  unique (group_id, sender_id, client_id),
  check (
    (checkin_id is null and client_id is not null and body is not null and char_length(body) between 1 and 1000)
    or (checkin_id is not null and client_id is null and body is null)
  )
);
create index on dayclose.messages (group_id, id desc);
alter table dayclose.messages enable row level security;

insert into dayclose.messages (group_id, sender_id, created_at, checkin_id)
select s.group_id, c.owner_id, c.published_at, c.id
from dayclose.shares s join dayclose.checkins c on c.id = s.checkin_id
where c.published_at is not null
order by c.published_at, c.id;

create function dayclose.add_accomplishment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into dayclose.messages (group_id, sender_id, checkin_id)
  select new.group_id, c.owner_id, new.checkin_id from dayclose.checkins c where c.id = new.checkin_id;
  return new;
end;
$$;
revoke execute on function dayclose.add_accomplishment() from public, anon, authenticated;
create trigger add_accomplishment after insert on dayclose.shares
for each row execute function dayclose.add_accomplishment();

create or replace function public.workspace() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'profile', (select to_jsonb(p) - 'id' from dayclose.profiles p where p.id = auth.uid()),
    'devices', coalesce((select jsonb_object_agg(d.slot, d.name) from dayclose.devices d where d.owner_id = auth.uid()), '{}'),
    'groups', coalesce((select jsonb_agg(to_jsonb(g) order by g.name) from dayclose.groups g
      join dayclose.members m on m.group_id = g.id where m.user_id = auth.uid()), '[]'),
    'storage_bytes', coalesce((select sum((o.metadata->>'size')::bigint) from storage.objects o
      where o.bucket_id = 'checkin-screenshots' and split_part(o.name, '/', 1) = auth.uid()::text), 0),
    'posts', coalesce((select jsonb_agg(dayclose.post(c) || jsonb_build_object(
      'group_ids', coalesce((select jsonb_agg(s.group_id) from dayclose.shares s where s.checkin_id = c.id), '[]')
    ) order by c.day desc) from dayclose.checkins c
      where c.owner_id = auth.uid() and c.published_at is not null), '[]')
  );
$$;

create function public.save_checkin(target_id uuid, expected_revision integer, items jsonb)
returns text[]
language plpgsql security definer set search_path = '' as $$
declare c dayclose.checkins; item record; object_time timestamptz; saved_name text;
  earned boolean; unused text[]; prepared jsonb := '[]';
begin
  select * into c from dayclose.checkins where id = target_id and owner_id = auth.uid() for update;
  if c.id is null then raise exception 'Check-in not found'; end if;
  if expected_revision is distinct from c.revision then raise exception 'This check-in changed. Reopen it before saving.'; end if;
  if jsonb_typeof(items) is distinct from 'array' then raise exception 'Add a device screenshot'; end if;
  if jsonb_array_length(items) not between 1 and 3 then raise exception 'Add one to three device screenshots'; end if;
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
  update dayclose.checkins set published_at = now(), qualifies = earned, revision = revision + 1 where id = c.id;
  return unused;
end;
$$;

create function public.set_checkin_groups(target_id uuid, group_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare owner uuid; selected uuid;
begin
  select owner_id into owner from dayclose.checkins
  where id = target_id and owner_id = auth.uid() and published_at is not null for update;
  if owner is null then raise exception 'Save your check-in before sharing it'; end if;
  for selected in select distinct value from unnest(group_ids) as target(value) order by value loop
    perform 1 from dayclose.members m where m.group_id = selected and m.user_id = owner for key share;
    if not found then raise exception 'Choose a group you belong to'; end if;
  end loop;
  delete from dayclose.shares s where s.checkin_id = target_id
    and not (s.group_id = any(coalesce(group_ids, '{}'::uuid[])));
  insert into dayclose.shares select target_id, value from unnest(group_ids) as target(value)
  on conflict do nothing;
end;
$$;

create or replace function public.publish_checkin(target_id uuid, expected_revision integer, items jsonb, group_ids uuid[])
returns text[]
language plpgsql security definer set search_path = '' as $$
declare unused text[];
begin
  unused := public.save_checkin(target_id, expected_revision, items);
  perform public.set_checkin_groups(target_id, group_ids);
  return unused;
end;
$$;

create function public.get_group_chat(target_group uuid, before_message bigint default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from dayclose.members where group_id = target_group and user_id = auth.uid()) then
    raise exception 'This group is private';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', page.id, 'sender_id', page.sender_id, 'author', p.name, 'body', page.body, 'created_at', page.created_at,
      'accomplishment', case when c.id is not null then dayclose.post(c) end
    ) order by page.id)
    from (
      select * from dayclose.messages m where m.group_id = target_group
        and (before_message is null or m.id < before_message)
      order by m.id desc limit 50
    ) page
    join dayclose.profiles p on p.id = page.sender_id
    left join dayclose.checkins c on c.id = page.checkin_id
  ), '[]');
end;
$$;

create function public.send_group_message(target_group uuid, message_body text, client_message_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare content text := btrim(message_body, E' \t\r\n');
begin
  perform 1 from dayclose.members where group_id = target_group and user_id = auth.uid() for key share;
  if not found then raise exception 'This group is private'; end if;
  if content is null or char_length(content) not between 1 and 1000 or client_message_id is null then
    raise exception 'Enter a message between 1 and 1,000 characters';
  end if;
  insert into dayclose.messages (group_id, sender_id, body, client_id)
  values (target_group, auth.uid(), content, client_message_id)
  on conflict (group_id, sender_id, client_id) do nothing;
end;
$$;

revoke execute on function public.save_checkin(uuid,integer,jsonb), public.set_checkin_groups(uuid,uuid[]),
  public.get_group_chat(uuid,bigint), public.send_group_message(uuid,text,uuid) from public, anon;
grant execute on function public.save_checkin(uuid,integer,jsonb), public.set_checkin_groups(uuid,uuid[]),
  public.get_group_chat(uuid,bigint), public.send_group_message(uuid,text,uuid) to authenticated;
