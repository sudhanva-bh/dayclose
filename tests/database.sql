begin;

insert into auth.users (id, email) values
  ('10000000-0000-0000-0000-000000000001', 'boundary-test@example.test');
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
select public.save_settings('Boundary test', 'Asia/Kolkata', '{"phone":"Test phone","tab":"Test tab","laptop":"Test laptop"}');

do $$
declare
  team uuid := public.create_group('Boundary group');
  draft jsonb;
  path text;
  on_time date := current_date - 10;
  late date := on_time + 1;
  items jsonb;
begin
  draft := public.open_checkin(on_time);
  path := (draft->>'owner_id') || '/' || (draft->>'id') || '/phone/' || gen_random_uuid() || '.jpg';
  insert into storage.objects (bucket_id, name, created_at)
  values ('checkin-screenshots', path, (on_time + 1 + time '00:59') at time zone 'Asia/Kolkata');
  items := jsonb_build_array(jsonb_build_object('slot', 'phone', 'minutes', 120, 'object_key', path));
  perform public.publish_checkin((draft->>'id')::uuid, 0, items, array[team]);
  if not (select qualifies from dayclose.checkins where id = (draft->>'id')::uuid) then
    raise exception '12:59 a.m. must count even when published after the cutoff';
  end if;

  draft := public.open_checkin(late);
  path := (draft->>'owner_id') || '/' || (draft->>'id') || '/tab/' || gen_random_uuid() || '.jpg';
  insert into storage.objects (bucket_id, name, created_at)
  values ('checkin-screenshots', path, (late + 1 + time '01:00') at time zone 'Asia/Kolkata');
  items := jsonb_build_array(jsonb_build_object('slot', 'tab', 'minutes', 90, 'object_key', path));
  perform public.publish_checkin((draft->>'id')::uuid, 0, items, array[team]);
  if (select qualifies from dayclose.checkins where id = (draft->>'id')::uuid) then
    raise exception '1:00 a.m. cannot count toward the streak';
  end if;

  perform public.save_settings('Boundary test', 'America/Los_Angeles', '{"phone":"Renamed phone"}');
  if not (select qualifies and timezone = 'Asia/Kolkata' from dayclose.checkins where day = on_time and owner_id = auth.uid()) then
    raise exception 'Changing timezone must preserve the published check-in';
  end if;
  perform public.publish_checkin((draft->>'id')::uuid, 1, items, array[team]);
  if (select qualifies from dayclose.checkins where id = (draft->>'id')::uuid) then
    raise exception 'Editing a retired device must not change this credit';
  end if;
end;
$$;

rollback;
