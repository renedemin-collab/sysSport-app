-- Optional note per student and session (e.g. "entschuldigt", "kam später"); a row may carry only a note (present = false).
alter table public.iw_marks add column if not exists note text check (length(note) <= 300);
