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
  screenshot text;
  phone_token text := repeat('a',64);
  phone_grant uuid := gen_random_uuid();
  replacement_token text := repeat('c',64);
  replacement_grant uuid := gen_random_uuid();
  tab_token text := repeat('d',64);
  tab_grant uuid := gen_random_uuid();
  total jsonb;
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
    insert into dayclose.entries(checkin_id,slot,device_name,minutes,object_key)
    values(checkin,'phone','Test phone',120,owner||'/'||checkin||'/phone/test.jpg');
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
  insert into dayclose.entries(checkin_id,slot,device_name,minutes,object_key)
  values(checkin,'phone','Peer phone',160,peer||'/'||checkin||'/phone/test.jpg');
  perform public.set_checkin_groups(checkin,array[team]);
  perform set_config('request.jwt.claim.sub',owner::text,true);
  insert into dayclose.checkin_scores values(owner,today,140,now(),true);
  if not exists(select 1 from jsonb_array_elements(public.get_group_chat(team)) item
    where item->'activity'->>'id'=duel::text and item->'activity'->>'status'='completed') then raise exception 'Duel did not complete'; end if;
  if not exists(select 1 from jsonb_array_elements(public.group_challenges(team)) item
    where item->>'id'=combined::text and (item->>'days_logged')::integer=0) then raise exception 'Private check-in counted in group'; end if;
  insert into dayclose.checkins(owner_id,day,timezone,published_at,qualifies) values(owner,today,'UTC',now(),true) returning id into checkin;
  insert into dayclose.entries(checkin_id,slot,device_name,minutes,object_key)
  values(checkin,'phone','Test phone',140,owner||'/'||checkin||'/phone/test.jpg');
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

  screenshot := owner||'/'||checkin||'/phone/test.jpg';
  perform public.save_settings('Social owner','UTC','{"phone":"Test phone","tab":"Test tablet"}');
  insert into dayclose.entries(checkin_id,slot,device_name,minutes,object_key)
  values(checkin,'tab','Test tablet',110,owner||'/'||checkin||'/tab/test.jpg');
  perform set_config('request.jwt.claim.sub',peer::text,true);
  if not dayclose.can_read(screenshot) then raise exception 'A group member lost access to a visible device'; end if;
  perform set_config('request.jwt.claim.sub',owner::text,true);
  perform public.set_device_preferences('phone',false,array['com.example.notes'],0);
  perform public.set_device_preferences('tab',true,array['com.example.reader'],0);
  if not dayclose.can_read(screenshot) then raise exception 'Owner lost access to a private unsynced screenshot'; end if;
  perform set_config('request.jwt.claim.sub',peer::text,true);
  if dayclose.can_read(screenshot) then raise exception 'A private screenshot leaked to a group member'; end if;
  if not exists(select 1 from jsonb_array_elements(public.group_feed(team,today)->'posts') item
    where item->>'id'=checkin::text and jsonb_array_length(item->'entries')=1 and item->'entries'->0->>'slot'='tab')
    then raise exception 'Group feed did not apply device privacy'; end if;
  if not exists(select 1 from jsonb_array_elements(public.view_profile(owner)->'usage') item
    where item->>'day'=today::text and (item->>'minutes')::int=110)
    then raise exception 'Public profile aggregate included a hidden device'; end if;

  perform set_config('request.jwt.claim.sub',owner::text,true);
  perform public.set_device_preferences('phone',true,array['com.example.notes'],1);
  perform public.enable_android_screen_time(phone_token,today,phone_grant,'phone');
  if dayclose.can_read(screenshot) then raise exception 'Owner still sees hidden synced screenshot'; end if;
  if public.open_checkin(today)->>'checkin_timing' is distinct from 'not_applicable'
    then raise exception 'Auto-sync check-in still has a timing label'; end if;
  if public.weekly_recap(last_week)->>'average' is not null
    then raise exception 'Private recap still included historical screenshot totals for an auto-synced device'; end if;
  if public.get_android_productivity_config(phone_token) is distinct from
    '{"slot":"phone","revision":1,"packages":["com.example.notes"]}'::jsonb
    or public.get_android_productivity_config(repeat('b',64)) is not null
    then raise exception 'Productivity configuration was not scoped to the sync token'; end if;
  if not public.sync_android_screen_time(phone_token,jsonb_build_array(jsonb_build_object(
    'report_day',today,'minutes',135,'productivity_minutes',40,'productivity_revision',1,
    'estimated',false,'is_final',false,'observed_at',now())))
    then raise exception 'Productivity upload rejected'; end if;
  total := public.get_device_screen_time(today)->'phone';
  if (total->>'minutes')::int is distinct from 95 or (total->>'productivity_minutes')::int is distinct from 40
    or (total->>'productivity_pending')::boolean is distinct from false
    or public.get_device_preferences()->'phone'->>'last_synced_at' is null
    then raise exception 'Productivity or sync status was calculated incorrectly'; end if;
  perform set_config('request.jwt.claim.sub',peer::text,true);
  if dayclose.can_read(screenshot) then raise exception 'A synced screenshot leaked to a group member'; end if;
  if public.get_device_preferences()->'phone'->'productivity_apps' is distinct from '[]'::jsonb
    then raise exception 'Another account can read productivity apps'; end if;

  perform set_config('request.jwt.claim.sub',owner::text,true);
  if public.sync_android_recent_apps(repeat('b',64), '[{"package":"com.example.notes","name":"Notes"}]'::jsonb)
    then raise exception 'Inactive sync token refreshed recent apps'; end if;
  begin
    perform public.sync_android_recent_apps(phone_token, '[{"package":"com.example.notes","name":"Notes","duration":60}]'::jsonb);
    raise exception 'Extra usage metadata was accepted';
  exception when raise_exception then
    if sqlerrm <> 'Invalid Android app entry' then raise; end if;
  end;
  if not public.sync_android_recent_apps(phone_token, '[{"package":"com.example.notes","name":"Notes"},{"package":"com.example.docs","name":"Docs"}]'::jsonb)
    then raise exception 'Phone recent apps upload failed'; end if;
  perform public.enable_android_screen_time(tab_token,today,tab_grant,'tab');
  if not public.sync_android_recent_apps(tab_token, '[{"package":"com.example.reader","name":"Reader"}]'::jsonb)
    then raise exception 'Tablet recent apps upload failed'; end if;
  if public.get_device_preferences()->'phone'->'available_apps' is distinct from
    '[{"name":"Docs","package":"com.example.docs"},{"name":"Notes","package":"com.example.notes"}]'::jsonb
    or public.get_device_preferences()->'tab'->'available_apps' is distinct from
    '[{"name":"Reader","package":"com.example.reader"}]'::jsonb
    then raise exception 'Recent app lists were not stored independently per slot'; end if;
  if public.view_profile(owner)::text like '%com.example.notes%'
    or public.group_feed(team,today)::text like '%com.example.notes%'
    or public.weekly_recap(last_week)::text like '%com.example.notes%'
    then raise exception 'Recent or productivity apps leaked to profile, group, or recap'; end if;

  perform set_config('request.jwt.claim.sub',peer::text,true);
  if public.get_device_preferences()->'phone'->>'available_apps' is not null
    then raise exception 'Another account can read recent apps'; end if;

  perform set_config('request.jwt.claim.sub',owner::text,true);
  perform public.enable_android_screen_time(replacement_token,today,replacement_grant,'phone');
  if public.sync_android_recent_apps(phone_token, '[{"package":"com.old.app","name":"Old"}]'::jsonb)
    then raise exception 'Replaced sync token still updated recent apps'; end if;
  if public.get_device_preferences()->'phone'->>'available_apps' is not null
    then raise exception 'Replacement device inherited old recent apps'; end if;
  perform public.disable_android_screen_time(tab_grant);
  if public.get_device_preferences()->'tab'->>'available_apps' is not null
    or (public.get_device_preferences()->'tab'->>'connected')::boolean
    then raise exception 'Disabled device kept recent apps'; end if;

  insert into public.updates (version_code, version_name, release_url, notes, mandatory)
  values
    (2, '1.0.1', 'https://github.com/sudhanva-bh/dayclose-mobile/releases/tag/v1.0.1', 'Bug fixes', false),
    (5, '1.1.0', 'https://github.com/sudhanva-bh/dayclose-mobile/releases/download/v1.1.0/app-release.apk', 'Required sync update', true);
  if (public.latest_app_update()->>'version_code')::int is distinct from 5
    or (public.latest_app_update()->>'mandatory')::boolean is distinct from true
    then raise exception 'latest_app_update did not return the highest version_code'; end if;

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

do $$
declare
  owner uuid := '10000000-0000-0000-0000-000000000001';
  peer uuid := '10000000-0000-0000-0000-000000000002';
  outsider uuid := '10000000-0000-0000-0000-000000000003';
  today date := (now() at time zone 'UTC')::date;
  team uuid;
  another_team uuid;
  invite uuid;
  long_id uuid := gen_random_uuid();
  reply_id uuid := gen_random_uuid();
  original_id bigint;
  posted_id uuid;
  device_installation uuid := gen_random_uuid();
  web_installation uuid := gen_random_uuid();
  web_sub jsonb := jsonb_build_object(
    'endpoint','https://web.push.apple.com/QFixturesEndpointForDaycloseTestingOnly123456',
    'keys',jsonb_build_object(
      'p256dh','BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
      'auth','tBHItJI5svbpez7KI4CCXg'
    )
  );
  web_transport text;
  web_payload jsonb;
  web_push_id bigint;
  web_push_access text;
  suppressed_id bigint;
  push_id bigint;
  push_access text;
  progress jsonb;
begin
  perform set_config('request.jwt.claim.sub',owner::text,true);
  perform public.save_settings('Parity owner','UTC','{"phone":"Fixture Android"}');
  team := public.create_group('Context fixture');
  another_team := public.create_group('Other context fixture');
  invite := public.create_invite(team);
  perform set_config('request.jwt.claim.sub',peer::text,true);
  perform public.accept_invite(invite);
  perform public.register_mobile_push(device_installation,'local-fixture-token-context-only',array['chat']);
  perform public.register_web_push(web_installation,web_sub,array['chat','checkin']);

  begin
    perform public.register_web_push(gen_random_uuid(),jsonb_build_object('endpoint','http://insecure.example/push','keys',web_sub->'keys'),array['chat']);
    raise exception 'Insecure Web Push endpoint accepted';
  exception when raise_exception then
    if sqlerrm <> 'Invalid notification registration' then raise; end if;
  end;

  perform set_config('request.jwt.claim.sub',owner::text,true);
  perform public.send_group_message(team,'Website fixture message',gen_random_uuid());
  select id into original_id from dayclose.messages where group_id=team and body='Website fixture message';
  with claimed as materialized (
    select id, chat_access, token, event_key, transport, subscription
    from public.claim_mobile_push_delivery()
  )
  select
    max(case when token='local-fixture-token-context-only' then id end),
    max(case when token='local-fixture-token-context-only' then chat_access end),
    max(case when token=web_sub->>'endpoint' then id end),
    max(case when token=web_sub->>'endpoint' then chat_access end),
    max(case when token=web_sub->>'endpoint' then transport end),
    (array_agg(subscription) filter (where token=web_sub->>'endpoint'))[1]
  into push_id, push_access, web_push_id, web_push_access, web_transport, web_payload
  from claimed
  where event_key='message:' || original_id;
  if push_id is null or public.get_mobile_chat_preview(push_id,push_access)->>'message' is distinct from 'Website fixture message' then
    raise exception 'Website message did not queue an Android message preview';
  end if;
  if web_push_id is null or web_transport is distinct from 'webpush'
    or web_payload->'keys'->>'auth' is distinct from 'tBHItJI5svbpez7KI4CCXg'
    or public.get_mobile_chat_preview(web_push_id,web_push_access)->>'message' is distinct from 'Website fixture message' then
    raise exception 'Website message did not queue a Web Push preview';
  end if;
  perform public.finish_mobile_push(web_push_id,web_sub->>'endpoint','invalid_token');
  if exists(select 1 from dayclose.mobile_push_devices where installation=web_installation) then
    raise exception 'Invalid Web Push token was not removed';
  end if;
  perform set_config('request.jwt.claim.sub',peer::text,true);
  perform public.register_web_push(web_installation,web_sub,array['chat']);
  perform public.set_active_push_group(web_installation,team);
  perform set_config('request.jwt.claim.sub',owner::text,true);
  perform public.send_group_message(team,'Active window message',gen_random_uuid());
  select id into suppressed_id from dayclose.messages where group_id=team and body='Active window message';
  if exists(
    select 1 from public.claim_mobile_push_delivery()
    where event_key='message:' || suppressed_id and token=web_sub->>'endpoint'
  ) then
    raise exception 'Queued chat push even though web user was actively viewing that group';
  end if;
  perform set_config('request.jwt.claim.sub',peer::text,true);
  perform public.set_active_push_group(web_installation,null);
  perform public.register_web_push(web_installation,null,array[]::text[]);
  if exists(select 1 from dayclose.mobile_push_devices where installation=web_installation) then
    raise exception 'Empty Web Push kinds did not clear installation';
  end if;
  perform set_config('request.jwt.claim.sub',owner::text,true);
  if public.get_mobile_chat_preview(push_id,repeat('0',64)) is not null then raise exception 'Push preview accepted a wrong capability'; end if;
  if not public.reply_mobile_chat(push_id,push_access,'Android inline fixture reply') then raise exception 'Inline reply failed'; end if;
  if not public.reply_mobile_chat(push_id,push_access,'Android inline fixture reply') then raise exception 'Inline retry failed'; end if;
  if exists(select 1 from jsonb_array_elements(public.get_group_chat(team)) item
    where item->>'body'='Android inline fixture reply' and item->'reply'->>'id' is distinct from original_id::text) then raise exception 'Inline reply context missing'; end if;
  if (select count(*) from dayclose.messages where group_id=team and body='Android inline fixture reply') <> 1 then
    raise exception 'Inline reply leaked or duplicated';
  end if;
  update dayclose.mobile_push_queue set chat_access_until=now()-interval '1 second' where id=push_id;
  if public.get_mobile_chat_preview(push_id,push_access) is not null or public.reply_mobile_chat(push_id,push_access,'Expired reply') then
    raise exception 'Expired push capability remained valid';
  end if;

  perform public.send_group_reply(team,'Web fixture reply',reply_id,original_id);
  perform public.send_group_reply(team,'Web fixture reply',reply_id,original_id);
  if (select count(*) from dayclose.messages where group_id=team and client_id=reply_id) <> 1 then raise exception 'Web reply duplicated'; end if;
  begin
    perform public.send_group_reply(another_team,'Wrong group',gen_random_uuid(),original_id);
    raise exception 'Cross-group reply succeeded';
  exception when raise_exception then
    if sqlerrm <> 'The message you are replying to is no longer available' then raise; end if;
  end;

  insert into dayclose.checkins(owner_id,day,timezone,published_at) values(owner,today,'UTC',now())
    on conflict(owner_id,day) do update set published_at=excluded.published_at returning id into posted_id;
  perform public.share_checkin_to_group(posted_id,team);
  select id into original_id from dayclose.messages where group_id=team and checkin_id=posted_id;
  select id, chat_access into push_id, push_access from public.claim_mobile_push_delivery()
    where event_key='message:' || original_id and token='local-fixture-token-context-only';
  if push_id is null or public.get_mobile_chat_preview(push_id,push_access)->>'message' is distinct from 'Shared an accomplishment' then
    raise exception 'Shared accomplishment did not queue an Android preview';
  end if;

  perform public.start_personal_challenge(long_id,'Long fixture','Test grace and missing days',today,today+119,100,15);
  if public.start_personal_challenge(long_id,'Long fixture','Test grace and missing days',today,today+119,100,15) <> long_id then
    raise exception 'Challenge retry changed its identifier';
  end if;
  insert into dayclose.android_screen_time(owner_id,report_day,minutes,is_final,estimated,observed_at,slot) values
    (owner,today,145,true,false,now(),'phone'),
    (owner,today+1,120,true,false,now(),'phone'),
    (owner,today+2,5,false,false,now(),'phone');
  insert into dayclose.checkin_scores values(owner,today,100,now(),true) on conflict(owner_id,report_day) do update set minutes=100;
  progress := public.challenge_details(long_id);
  if progress->>'days_logged' <> '2' or progress->>'days_met' <> '1' or progress->>'days_over' <> '1'
    or progress->>'grace_days' <> '15' or progress->>'status' <> 'active'
    or (progress->'days'->0->>'minutes')::integer <> 100 then raise exception 'Long challenge scoring mismatch'; end if;
  perform public.enable_android_screen_time(repeat('9',64),today,gen_random_uuid(),'phone');
  if (public.get_device_screen_time(today)->'phone'->>'connected')::boolean is not true then raise exception 'Device connection status missing'; end if;

  perform set_config('request.jwt.claim.sub',outsider::text,true);
  begin
    perform public.challenge_details(long_id);
    raise exception 'Private challenge exposed';
  exception when raise_exception then
    if sqlerrm <> 'Challenge not found' then raise; end if;
  end;
end;
$$;

rollback;
