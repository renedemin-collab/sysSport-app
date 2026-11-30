-- Archived attendance lists: remember when they were archived and when the admin should be asked (after 12 months) whether to delete them.
alter table public.iw_courses add column if not exists archived_at timestamptz;
alter table public.iw_courses add column if not exists review_at timestamptz;
create or replace function private.iw_archive_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.archived and not coalesce(old.archived, false) then
    new.archived_at := now(); new.review_at := now() + interval '12 months';
  elsif not new.archived then
    new.archived_at := null; new.review_at := null;
  end if;
  return new;
end $$;
drop trigger if exists iw_archive_stamp on public.iw_courses;
create trigger iw_archive_stamp before insert or update of archived on public.iw_courses
  for each row execute function private.iw_archive_stamp();
