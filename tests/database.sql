begin;

insert into auth.users (id, email) values
  ('10000000-0000-0000-0000-000000000001', 'boundary-test@example.test');
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
select public.save_settings('Boundary test', 'Asia/Kolkata', '{"phone":"Test phone","tab":"Test tab","laptop":"Test laptop"}');

do $$
declare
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
  perform public.save_checkin((draft->>'id')::uuid, 0, items);
  if not (select qualifies from dayclose.checkins where id = (draft->>'id')::uuid) then
    raise exception '12:59 a.m. must count even when published after the cutoff';
  end if;

  draft := public.open_checkin(late);
  path := (draft->>'owner_id') || '/' || (draft->>'id') || '/tab/' || gen_random_uuid() || '.jpg';
  insert into storage.objects (bucket_id, name, created_at)
  values ('checkin-screenshots', path, (late + 1 + time '01:00') at time zone 'Asia/Kolkata');
  items := jsonb_build_array(jsonb_build_object('slot', 'tab', 'minutes', 90, 'object_key', path));
  perform public.save_checkin((draft->>'id')::uuid, 0, items);
  if (select qualifies from dayclose.checkins where id = (draft->>'id')::uuid) then
    raise exception '1:00 a.m. cannot count toward the streak';
  end if;

  perform public.save_settings('Boundary test', 'America/Los_Angeles', '{"phone":"Renamed phone"}');
  if not (select qualifies and timezone = 'Asia/Kolkata' from dayclose.checkins where day = on_time and owner_id = auth.uid()) then
    raise exception 'Changing timezone must preserve the published check-in';
  end if;
  begin
    perform public.save_checkin((draft->>'id')::uuid, 1, items);
    raise exception 'A saved total was editable';
  exception when raise_exception then
    if sqlerrm not like 'Saved check-ins are locked%' then raise; end if;
  end;
  perform public.delete_checkin((draft->>'id')::uuid);
  begin
    perform public.open_checkin(late);
    raise exception 'A deleted date was editable';
  exception when raise_exception then
    if sqlerrm not like 'This date was already finalized%' then raise; end if;
  end;
end;
$$;

insert into auth.users(id,email) values
  ('10000000-0000-0000-0000-000000000002','social-peer@example.test'),
  ('10000000-0000-0000-0000-000000000003','social-outsider@example.test'),
  ('10000000-0000-0000-0000-000000000004','social-owner@example.test');

do $$
declare
  owner uuid := '10000000-0000-0000-0000-000000000004';
  peer uuid := '10000000-0000-0000-0000-000000000002';
  outsider uuid := '10000000-0000-0000-0000-000000000003';
  team uuid;
  invite uuid;
  today date := (now() at time zone 'UTC')::date;
  last_week date := date_trunc('week', now() at time zone 'UTC')::date - 7;
  duel uuid;
  combined uuid;
  individual uuid;
  personal uuid;
  checkin uuid;
begin
  perform set_config('request.jwt.claim.sub',owner::text,true);
  perform public.save_settings('Social owner','UTC','{"phone":"Test phone"}');
  team := public.create_group('Social regression');
  invite := public.create_invite(team);
  if jsonb_array_length(public.group_badges(team)) <> 1 then raise exception 'Missing seed badge'; end if;
  perform public.create_group_badge(team,'On a roll',2);
  perform public.update_profile(false,'moon',null);
  perform public.save_settings('Boundary test','UTC','{"phone":"Test phone"}');
  for offset_day in 0..2 loop
    insert into dayclose.checkins(owner_id,day,timezone,published_at,qualifies)
    values(owner,last_week + offset_day,'UTC',now(),true) returning id into checkin;
    insert into dayclose.checkin_scores values(owner,last_week + offset_day,120,now(),true);
    perform public.set_checkin_groups(checkin,array[team]);
  end loop;
  if (public.weekly_recap(last_week)->>'days')::integer <> 3 then raise exception 'Recap missed check-ins'; end if;
  if not public.share_weekly_recap(team,last_week) then raise exception 'Recap was not shared'; end if;
  if public.share_weekly_recap(team,last_week) then raise exception 'Recap was not deduplicated'; end if;
  perform set_config('request.jwt.claim.sub',peer::text,true);
  perform public.save_settings('Peer','UTC','{"phone":"Peer phone"}');
  perform public.accept_invite(invite);
  if public.view_profile(owner) is not null then raise exception 'Private profile leaked'; end if;
  perform public.create_goal('Under three hours','minutes',180,today);
  insert into dayclose.checkin_scores values(peer,today,160,now(),true);
  if (public.personal_goals()->0->>'progress')::integer <> 160 then raise exception 'Goal progress missing'; end if;
  perform set_config('request.jwt.claim.sub',owner::text,true);
  perform public.update_profile(true,'leaf',null);
  if not public.poke_member(team,peer) then raise exception 'Poke was not sent'; end if;
  if public.poke_member(team,peer) then raise exception 'Poke was not deduplicated'; end if;
  if public.group_inbox()->0->>'preview' <> 'Asked for a check-in' then raise exception 'Inbox preview missing'; end if;
  personal := public.create_personal_challenge('Under five hours','Every day',today,today+1,300);
  combined := public.create_group_challenge(team,'Together under','Share both check-ins',today,today,'combined',301);
  individual := public.create_group_challenge(team,'Below 160 each','Share both check-ins',today,today,'per_member',160);
  duel := public.invite_duel(team,peer,today);
  perform set_config('request.jwt.claim.sub',peer::text,true);
  perform public.respond_to_duel(duel,true);
  if public.personal_challenges() <> '[]'::jsonb then raise exception 'Personal challenge leaked'; end if;
  if not exists(select 1 from jsonb_array_elements(public.get_group_chat(team)) item
    where item->'activity'->>'id'=duel::text and item->'activity'->>'status'='accepted'
      and not (item->'activity' ? 'participant_minutes')) then raise exception 'Duel did not stay in chat without scores'; end if;
  if jsonb_array_length(public.view_profile(owner)->'badges') <> 2 then raise exception 'Group achievements missing'; end if;
  if public.view_profile(owner)->'usage'->0 ? 'object_key' then raise exception 'Profile exposed a screenshot'; end if;

  insert into dayclose.checkins(owner_id,day,timezone,published_at,qualifies) values(peer,today,'UTC',now(),true) returning id into checkin;
  perform public.set_checkin_groups(checkin,array[team]);
  perform set_config('request.jwt.claim.sub',owner::text,true);
  insert into dayclose.checkin_scores values(owner,today,140,now(),true);
  if not exists(select 1 from jsonb_array_elements(public.get_group_chat(team)) item
    where item->'activity'->>'id'=duel::text and item->'activity'->>'status'='completed') then raise exception 'Duel did not complete'; end if;
  if not exists(select 1 from jsonb_array_elements(public.group_challenges(team)) item
    where item->>'id'=combined::text and (item->>'days_logged')::integer=0) then raise exception 'Private check-in counted in group'; end if;
  insert into dayclose.checkins(owner_id,day,timezone,published_at,qualifies) values(owner,today,'UTC',now(),true) returning id into checkin;
  perform public.set_checkin_groups(checkin,array[team]);
  if not exists(select 1 from jsonb_array_elements(public.group_challenges(team)) item
    where item->>'id'=combined::text and item->>'status'='completed') then raise exception 'Combined group cap not met'; end if;
  if not exists(select 1 from jsonb_array_elements(public.group_challenges(team)) item
    where item->>'id'=individual::text and item->>'status'='missed') then raise exception 'Strict individual cap was ignored'; end if;
  if not exists(select 1 from jsonb_array_elements(public.personal_challenges()) item
    where item->>'id'=personal::text and item->>'status'='active') then raise exception 'Personal challenge ended early'; end if;
  insert into dayclose.checkin_scores values(owner,today+1,299,now(),true);
  if not exists(select 1 from jsonb_array_elements(public.personal_challenges()) item
    where item->>'id'=personal::text and item->>'status'='completed') then raise exception 'Personal challenge did not complete'; end if;

  perform set_config('request.jwt.claim.sub',outsider::text,true);
  begin
    perform public.group_challenges(team);
    raise exception 'Group challenges leaked';
  exception when raise_exception then
    if sqlerrm <> 'This group is private' then raise; end if;
  end;
  if jsonb_array_length(public.view_profile(owner)->'badges') <> 0 then raise exception 'A private group badge leaked'; end if;
end;
$$;

rollback;
