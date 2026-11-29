-- me-Klienten: Modul „ADHS“ – Termine (Arzttermine, Schulaufgaben …), die Klient und Coach eintragen.
-- Erinnert im Tagesabschluss an morgen/übermorgen und tagsüber in den Push-Erinnerungen an heute.
alter table public.me_clients add column adhs boolean not null default false;

create table public.me_client_termine (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.me_clients(id) on delete cascade,
  day date not null,
  time text check (time is null or time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  title text not null check (length(title) between 1 and 120),
  note text check (note is null or length(note) <= 500),
  by_coach boolean not null default false,
  done boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index me_client_termine_client_day on public.me_client_termine (client_id, day);
alter table public.me_client_termine enable row level security;
revoke all on public.me_client_termine from anon;
grant select, insert, update, delete on public.me_client_termine to authenticated;
grant all on public.me_client_termine to service_role;
create policy "admin all me_client_termine" on public.me_client_termine for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- Klient: Termin anlegen oder ändern (p_id null = neu). Gibt die Zeile zurück.
create or replace function public.me_client_termin_save(p_token text, p_id uuid, p_day date, p_time text, p_title text, p_note text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; r public.me_client_termine;
begin
  select id into v_client from public.me_clients where token = p_token and active and adhs;
  if v_client is null then return null; end if;
  if p_day < current_date - 30 or p_day > current_date + 730 then raise exception 'bad day'; end if;
  if nullif(p_time, '') is not null and p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'bad time'; end if;
  if p_id is null then
    if (select count(*) from public.me_client_termine where client_id = v_client and day >= current_date) >= 200 then raise exception 'limit'; end if;
    insert into public.me_client_termine (client_id, day, time, title, note)
    values (v_client, p_day, nullif(p_time, ''), left(trim(p_title), 120), nullif(left(trim(coalesce(p_note, '')), 500), ''))
    returning * into r;
  else
    update public.me_client_termine set day = p_day, time = nullif(p_time, ''), title = left(trim(p_title), 120),
      note = nullif(left(trim(coalesce(p_note, '')), 500), ''), updated_at = now()
     where id = p_id and client_id = v_client returning * into r;
  end if;
  return row_to_json(r);
end $$;

create or replace function public.me_client_termin_done(p_token text, p_id uuid, p_done boolean) returns boolean
language sql security definer set search_path = '' as $$
  with u as (update public.me_client_termine t set done = coalesce(p_done, false), updated_at = now()
              from public.me_clients c where t.id = p_id and t.client_id = c.id and c.token = p_token and c.active returning 1)
  select exists (select 1 from u)
$$;

create or replace function public.me_client_termin_delete(p_token text, p_id uuid) returns boolean
language sql security definer set search_path = '' as $$
  with d as (delete from public.me_client_termine t using public.me_clients c
              where t.id = p_id and t.client_id = c.id and c.token = p_token and c.active returning 1)
  select exists (select 1 from d)
$$;

revoke all on function public.me_client_termin_save(text, uuid, date, text, text, text), public.me_client_termin_done(text, uuid, boolean), public.me_client_termin_delete(text, uuid) from public;
grant execute on function public.me_client_termin_save(text, uuid, date, text, text, text), public.me_client_termin_done(text, uuid, boolean), public.me_client_termin_delete(text, uuid) to anon, authenticated;

-- Laden: zusätzlich Modul-Schalter und Termine (ab 30 Tage zurück)
create or replace function public.me_client_load(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare c public.me_clients;
begin
  select * into c from public.me_clients where token = p_token and active;
  if not found then return null; end if;
  update public.me_clients set last_seen = now() where id = c.id;
  return json_build_object(
    'name', c.name, 'cats', c.cats, 'rates', c.rates, 'scene', c.scene, 'theme', c.theme,
    'motto_on', c.motto_on, 'motto', c.motto, 'routines', c.routines, 'adhs', c.adhs, 'updated_at', c.updated_at,
    'termine', case when c.adhs then coalesce((select json_agg(t order by t.day, t.time nulls last) from (
                 select id, day, time, title, note, by_coach, done from public.me_client_termine
                  where client_id = c.id and day >= current_date - 30) t), '[]'::json) else '[]'::json end,
    'days', coalesce((select json_object_agg(d.day, d.data) from public.me_client_days d
                      where d.client_id = c.id and d.day >= current_date - 400), '{}'::json));
end $$;

drop trigger me_clients_touch on public.me_clients;
create trigger me_clients_touch before update on public.me_clients for each row
  when (old.cats is distinct from new.cats or old.name is distinct from new.name or old.rates is distinct from new.rates
     or old.scene is distinct from new.scene or old.theme is distinct from new.theme or old.motto_on is distinct from new.motto_on
     or old.motto is distinct from new.motto or old.active is distinct from new.active or old.routines is distinct from new.routines
     or old.adhs is distinct from new.adhs)
  execute function private.me_touch();
