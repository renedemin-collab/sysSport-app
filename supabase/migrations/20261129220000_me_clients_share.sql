-- me-Klienten: Der Klient entscheidet, was der Coach sieht. Nicht Geteiltes bleibt nur auf seinem Handy
-- (die App schickt es gar nicht erst). share = {"all": bool, "ratings": bool, "routinen": bool, "abschluss": bool, "sorgen": bool, "zrm": bool};
-- leer = alles geteilt. Der Coach sieht die Einstellung, damit er weiß, warum etwas fehlt.
alter table public.me_clients add column share jsonb not null default '{}'::jsonb;

create or replace function public.me_client_share(p_token text, p_share jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_share is null or jsonb_typeof(p_share) <> 'object' or length(p_share::text) > 400 then raise exception 'bad share'; end if;
  update public.me_clients set share = p_share where token = p_token and active;
  return found;
end $$;

-- Mehrere Tage auf einmal setzen (z. B. nachdem der Klient das Teilen eingeschränkt hat). Leeres Objekt = Tag löschen.
create or replace function public.me_client_day_bulk(p_token text, p_days jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; k text; v jsonb; n integer := 0;
begin
  select id into v_id from public.me_clients where token = p_token and active;
  if v_id is null then return -1; end if;
  if jsonb_typeof(p_days) <> 'object' or length(p_days::text) > 2000000 then raise exception 'bad days'; end if;
  for k, v in select * from jsonb_each(p_days) loop
    if k !~ '^\d{4}-\d{2}-\d{2}$' or k::date < current_date - 400 or k::date > current_date + 1 then continue; end if;
    if v is null or jsonb_typeof(v) <> 'object' or v = '{}'::jsonb then
      delete from public.me_client_days where client_id = v_id and day = k::date;
    elsif length(v::text) <= 20000 then
      insert into public.me_client_days (client_id, day, data) values (v_id, k::date, v)
      on conflict (client_id, day) do update set data = excluded.data, updated_at = now();
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.me_client_share(text, jsonb), public.me_client_day_bulk(text, jsonb) from public;
grant execute on function public.me_client_share(text, jsonb), public.me_client_day_bulk(text, jsonb) to anon, authenticated;

create or replace function public.me_client_load(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare c public.me_clients;
begin
  select * into c from public.me_clients where token = p_token and active;
  if not found then return null; end if;
  update public.me_clients set last_seen = now() where id = c.id;
  return json_build_object(
    'name', c.name, 'cats', c.cats, 'rates', c.rates, 'scene', c.scene, 'theme', c.theme,
    'motto_on', c.motto_on, 'motto', c.motto, 'zrm', c.zrm, 'routines', c.routines, 'adhs', c.adhs, 'share', c.share, 'updated_at', c.updated_at,
    'termine', case when c.adhs then coalesce((select json_agg(t order by t.day, t.time nulls last) from (
                 select id, day, time, title, note, by_coach, done from public.me_client_termine
                  where client_id = c.id and day >= current_date - 30) t), '[]'::json) else '[]'::json end,
    'days', coalesce((select json_object_agg(d.day, d.data) from public.me_client_days d
                      where d.client_id = c.id and d.day >= current_date - 400), '{}'::json));
end $$;
