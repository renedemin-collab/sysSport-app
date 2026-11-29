-- me: eigene Farbvorlagen des Coachs (z. B. „Oliv“ für einen Klienten), für alle Klienten wiederverwendbar.
create table public.me_coach_themes (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 30),
  bg text not null check (bg ~ '^#[0-9a-fA-F]{6}$'),
  ac text not null check (ac ~ '^#[0-9a-fA-F]{6}$'),
  created_at timestamptz not null default now()
);
alter table public.me_coach_themes enable row level security;
revoke all on public.me_coach_themes from anon;
grant select, insert, update, delete on public.me_coach_themes to authenticated;
grant all on public.me_coach_themes to service_role;
create policy "coach all me_coach_themes" on public.me_coach_themes for all to authenticated
  using ((select public.me_is_coach())) with check ((select public.me_is_coach()));
