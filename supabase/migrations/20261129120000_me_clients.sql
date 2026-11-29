-- me (Repo renedemin-collab/Me): Klienten.
-- René (Admin der sysSport-App) legt Klienten mit Kategorien an. Der Klient öffnet seinen persönlichen Link
-- (geheimes Token) und bewertet seine Tage. Klienten haben kein Konto: Zugriff nur über die Funktionen unten.
-- Gesundheitsnahe Daten: nur Name/Kürzel, Kategorien, Bewertungen und Motto. Zugriff: Admin (RLS) oder Token.

create table public.me_clients (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 60),
  token text not null unique default encode(extensions.gen_random_bytes(18), 'hex'),
  cats jsonb not null default '[]'::jsonb,
  rates jsonb,
  scene text not null default 'loewe' check (scene ~ '^[a-z0-9-]{1,30}$'),
  theme jsonb,
  motto_on boolean not null default true,
  motto jsonb,
  note text,
  active boolean not null default true,
  last_seen timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.me_client_days (
  client_id uuid not null references public.me_clients(id) on delete cascade,
  day date not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (client_id, day)
);

alter table public.me_clients enable row level security;
alter table public.me_client_days enable row level security;
revoke all on public.me_clients, public.me_client_days from anon;
grant select, insert, update, delete on public.me_clients, public.me_client_days to authenticated;
grant all on public.me_clients, public.me_client_days to service_role;
create policy "admin all me_clients" on public.me_clients for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "admin read me_client_days" on public.me_client_days for select to authenticated
  using ((select public.is_admin()));
create policy "admin delete me_client_days" on public.me_client_days for delete to authenticated
  using ((select public.is_admin()));

create or replace function private.me_touch() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
create trigger me_clients_touch before update on public.me_clients for each row
  when (old.cats is distinct from new.cats or old.name is distinct from new.name or old.rates is distinct from new.rates
     or old.scene is distinct from new.scene or old.theme is distinct from new.theme or old.motto_on is distinct from new.motto_on
     or old.motto is distinct from new.motto or old.active is distinct from new.active)
  execute function private.me_touch();

-- Klient: alles laden (Einstellungen + Einträge der letzten 400 Tage)
create or replace function public.me_client_load(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare c public.me_clients;
begin
  select * into c from public.me_clients where token = p_token and active;
  if not found then return null; end if;
  update public.me_clients set last_seen = now() where id = c.id;
  return json_build_object(
    'name', c.name, 'cats', c.cats, 'rates', c.rates, 'scene', c.scene, 'theme', c.theme,
    'motto_on', c.motto_on, 'motto', c.motto, 'updated_at', c.updated_at,
    'days', coalesce((select json_object_agg(d.day, d.data) from public.me_client_days d
                      where d.client_id = c.id and d.day >= current_date - 400), '{}'::json));
end $$;

-- Klient: einen Tag speichern (leeres Objekt = löschen)
create or replace function public.me_client_day(p_token text, p_day date, p_data jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  select id into v_id from public.me_clients where token = p_token and active;
  if v_id is null then return false; end if;
  if p_day < current_date - 400 or p_day > current_date + 1 then raise exception 'bad day'; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' or p_data = '{}'::jsonb then
    delete from public.me_client_days where client_id = v_id and day = p_day;
  else
    if length(p_data::text) > 8000 then raise exception 'too large'; end if;
    insert into public.me_client_days (client_id, day, data) values (v_id, p_day, p_data)
    on conflict (client_id, day) do update set data = excluded.data, updated_at = now();
  end if;
  return true;
end $$;

-- Klient: Motiv, Farben, Motto selbst wählen
create or replace function public.me_client_prefs(p_token text, p_scene text, p_theme jsonb, p_motto jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_scene is not null and p_scene !~ '^[a-z0-9-]{1,30}$' then raise exception 'bad scene'; end if;
  if length(coalesce(p_theme::text, '')) > 500 or length(coalesce(p_motto::text, '')) > 4000 then raise exception 'too large'; end if;
  update public.me_clients set scene = coalesce(p_scene, scene), theme = coalesce(p_theme, theme), motto = coalesce(p_motto, motto)
   where token = p_token and active;
  return found;
end $$;

revoke all on function public.me_client_load(text), public.me_client_day(text, date, jsonb), public.me_client_prefs(text, text, jsonb, jsonb) from public;
grant execute on function public.me_client_load(text), public.me_client_day(text, date, jsonb), public.me_client_prefs(text, text, jsonb, jsonb) to anon, authenticated;
