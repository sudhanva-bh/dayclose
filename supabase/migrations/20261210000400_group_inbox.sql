create function public.group_inbox() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'group_id', membership.group_id,
    'preview', case
      when latest.checkin_id is not null then 'Shared an accomplishment'
      when latest.activity->>'kind' = 'recap' then 'Shared a weekly recap'
      when latest.activity->>'kind' = 'poke' then 'Asked for a check-in'
      else left(regexp_replace(latest.body, '[[:space:]]+', ' ', 'g'), 84)
    end,
    'sent_at', latest.created_at
  ) order by latest.id desc nulls last), '[]')
  from dayclose.members membership
  left join lateral (
    select m.id,m.body,m.activity,m.checkin_id,m.created_at
    from dayclose.messages m where m.group_id = membership.group_id order by m.id desc limit 1
  ) latest on true
  where membership.user_id = auth.uid();
$$;
revoke execute on function public.group_inbox() from public,anon;
grant execute on function public.group_inbox() to authenticated;
