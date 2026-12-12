create table public.updates (
  id bigint generated always as identity primary key,
  version_code integer not null unique check (version_code > 0),
  version_name text not null check (char_length(btrim(version_name)) between 1 and 40),
  release_url text not null check (release_url ~ '^https://github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/releases(?:/.*)?$'),
  notes text not null default '',
  mandatory boolean not null default false,
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

alter table public.updates enable row level security;
revoke all on public.updates from public, anon, authenticated;
grant select on public.updates to anon, authenticated;

create policy "Anyone can read updates" on public.updates
  for select to anon, authenticated using (true);

create function public.latest_app_update() returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(u)
  from public.updates u
  order by u.version_code desc, u.id desc
  limit 1;
$$;

revoke execute on function public.latest_app_update() from public, anon, authenticated;
grant execute on function public.latest_app_update() to anon, authenticated;
