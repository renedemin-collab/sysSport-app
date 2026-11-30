-- Class of a student (e.g. 6/7, 5a) for attendance lists.
alter table public.iw_students add column if not exists klasse text check (length(klasse) <= 20);
