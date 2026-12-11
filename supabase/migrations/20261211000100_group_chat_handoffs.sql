alter table dayclose.profiles alter column profile_visible set default true;

create function public.share_checkin_to_group(target_id uuid, target_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from dayclose.checkins c
    where c.id = target_id and c.owner_id = auth.uid() and c.published_at is not null for update;
  if not found then raise exception 'Save your check-in before sharing it'; end if;
  perform 1 from dayclose.members m
    where m.group_id = target_group and m.user_id = auth.uid() for key share;
  if not found then raise exception 'Choose a group you belong to'; end if;

  insert into dayclose.shares (checkin_id, group_id) values (target_id, target_group)
  on conflict do nothing;
end;
$$;

revoke execute on function public.share_checkin_to_group(uuid, uuid) from public, anon;
grant execute on function public.share_checkin_to_group(uuid, uuid) to authenticated;

create function dayclose.announce_group_challenge() returns trigger
language plpgsql set search_path = '' as $$
begin
  insert into dayclose.messages (group_id, sender_id, body, client_id, activity)
  values (new.group_id, new.creator_id, 'New challenge: ' || new.title, gen_random_uuid(),
    jsonb_build_object('kind', 'group_challenge', 'title', new.title));
  return new;
end;
$$;

create trigger announce_group_challenge after insert on dayclose.group_challenges
for each row execute function dayclose.announce_group_challenge();
