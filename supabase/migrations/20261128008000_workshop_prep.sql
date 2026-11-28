-- Workshop preparation per school appointment: "Material gepackt" and label colour, stamped with who/when.
-- Colours are managed centrally by admins.
create table public.label_colors (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) <= 30),
  hex text not null check (hex ~ '^#[0-9A-Fa-f]{6}$'),
  sort int not null default 50
);
create table public.workshop_prep (
  event_id text primary key,
  title text,
  s bigint,
  packed boolean not null default false,
  packed_by_name text,
  packed_at timestamptz,
  color_id uuid references public.label_colors(id) on delete set null,
  color_by_name text,
  color_at timestamptz
);
alter table public.label_colors enable row level security;
alter table public.workshop_prep enable row level security;
create policy "active read colors" on public.label_colors for select to authenticated using ((select public.is_active()));
create policy "admin write colors" on public.label_colors for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "active read prep" on public.workshop_prep for select to authenticated using ((select public.is_active()));
create policy "active insert prep" on public.workshop_prep for insert to authenticated with check ((select public.is_active()));
create policy "active update prep" on public.workshop_prep for update to authenticated using ((select public.is_active())) with check ((select public.is_active()));
create policy "admin delete prep" on public.workshop_prep for delete to authenticated using ((select public.is_admin()));
grant select on public.label_colors to authenticated;
grant insert, update, delete on public.label_colors to authenticated;
grant select, insert, update, delete on public.workshop_prep to authenticated;
grant all on public.label_colors, public.workshop_prep to service_role;

insert into public.label_colors (name, hex, sort) values
  ('Rot', '#D32F2F', 10), ('Blau', '#1E5BD8', 20), ('Grün', '#2E9E44', 30), ('Gelb', '#F2C200', 40),
  ('Orange', '#F07C00', 50), ('Lila', '#7B3FB8', 60), ('Pink', '#E0428F', 70), ('Weiß', '#FFFFFF', 80);
