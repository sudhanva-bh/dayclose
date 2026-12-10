create or replace function public.delete_checkin(target_id uuid) returns text[]
language plpgsql security definer set search_path = '' as $$
declare deleted_owner uuid; files text[];
begin
  delete from dayclose.checkins c where c.id = target_id and c.owner_id = auth.uid()
    returning c.owner_id into deleted_owner;
  if deleted_owner is null then raise exception 'Check-in not found'; end if;
  select coalesce(array_agg(o.name), '{}') into files from storage.objects o
    where o.bucket_id = 'checkin-screenshots' and split_part(o.name, '/', 1) = deleted_owner::text
      and split_part(o.name, '/', 2) = target_id::text;
  return files;
end;
$$;
