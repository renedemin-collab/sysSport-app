-- me-Klienten: Motiv und Farben legt nur der Coach fest (Klient darf nur noch sein Motto ändern).
-- Tagesabschluss (drei Fragen + Sorgen) braucht mehr Platz pro Tag.
create or replace function public.me_client_prefs(p_token text, p_scene text, p_theme jsonb, p_motto jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if length(coalesce(p_motto::text, '')) > 4000 then raise exception 'too large'; end if;
  update public.me_clients set motto = coalesce(p_motto, motto) where token = p_token and active;
  return found;
end $$;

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
    if length(p_data::text) > 20000 then raise exception 'too large'; end if;
    insert into public.me_client_days (client_id, day, data) values (v_id, p_day, p_data)
    on conflict (client_id, day) do update set data = excluded.data, updated_at = now();
  end if;
  return true;
end $$;
