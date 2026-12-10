create function public.profile_challenges(target_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(shared.challenge order by shared.challenge->>'report_day' desc), '[]')
  from (
    select item.challenge
    from dayclose.profiles p
    join dayclose.members target on target.user_id = p.id
    join dayclose.members viewer on viewer.group_id = target.group_id and viewer.user_id = auth.uid()
    cross join lateral jsonb_array_elements(public.list_challenges(viewer.group_id)) as item(challenge)
    where p.id = target_user and (p.profile_visible or p.id = auth.uid())
      and item.challenge->>'decision' = 'accepted'
      and p.id::text in (item.challenge->>'creator_id', item.challenge->>'participant_id')
    order by item.challenge->>'report_day' desc
    limit 20
  ) shared;
$$;
revoke execute on function public.profile_challenges(uuid) from public,anon;
grant execute on function public.profile_challenges(uuid) to authenticated;
