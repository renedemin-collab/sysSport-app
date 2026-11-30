-- Inner Warrior attendance lists: one list per course (up to ~16 sessions), students, ticks per session.
-- Visible/editable for everyone with area "schulen"; deleting lists/students is admin-only.
create table public.iw_courses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 120),
  school text,
  match text,                       -- text that identifies the calendar appointments of this course
  sessions int not null default 12 check (sessions between 1 and 20),
  dates jsonb not null default '{}', -- {"1":"2026-11-30", ...}
  archived boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create table public.iw_students (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.iw_courses(id) on delete cascade,
  first_name text not null check (length(first_name) between 1 and 60),
  last_name text not null default '' check (length(last_name) <= 60),
  school text check (length(school) <= 120),
  created_at timestamptz not null default now()
);
create index on public.iw_students(course_id);
create table public.iw_marks (
  course_id uuid not null references public.iw_courses(id) on delete cascade,
  student_id uuid not null references public.iw_students(id) on delete cascade,
  session int not null check (session between 1 and 20),
  present boolean not null default true,
  by_name text,
  at timestamptz not null default now(),
  primary key (student_id, session)
);
create index on public.iw_marks(course_id);

alter table public.iw_courses enable row level security;
alter table public.iw_students enable row level security;
alter table public.iw_marks enable row level security;

create policy "schulen read iw courses" on public.iw_courses for select to authenticated using ((select public.has_area('schulen')));
create policy "schulen insert iw courses" on public.iw_courses for insert to authenticated with check ((select public.has_area('schulen')));
create policy "schulen update iw courses" on public.iw_courses for update to authenticated using ((select public.has_area('schulen'))) with check ((select public.has_area('schulen')));
create policy "admin delete iw courses" on public.iw_courses for delete to authenticated using ((select public.is_admin()));

create policy "schulen read iw students" on public.iw_students for select to authenticated using ((select public.has_area('schulen')));
create policy "schulen insert iw students" on public.iw_students for insert to authenticated with check ((select public.has_area('schulen')));
create policy "schulen update iw students" on public.iw_students for update to authenticated using ((select public.has_area('schulen'))) with check ((select public.has_area('schulen')));
create policy "schulen delete iw students" on public.iw_students for delete to authenticated using ((select public.has_area('schulen')));

create policy "schulen read iw marks" on public.iw_marks for select to authenticated using ((select public.has_area('schulen')));
create policy "schulen insert iw marks" on public.iw_marks for insert to authenticated with check ((select public.has_area('schulen')));
create policy "schulen update iw marks" on public.iw_marks for update to authenticated using ((select public.has_area('schulen'))) with check ((select public.has_area('schulen')));
create policy "schulen delete iw marks" on public.iw_marks for delete to authenticated using ((select public.has_area('schulen')));

grant select, insert, update, delete on public.iw_courses, public.iw_students, public.iw_marks to authenticated;
grant all on public.iw_courses, public.iw_students, public.iw_marks to service_role;
