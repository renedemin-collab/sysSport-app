-- me-Klienten: bis zu 5 tägliche Routinen pro Klient (vom Coach festgelegt).
-- Erledigte Routinen stehen im Tageseintrag (data.routinen), der Tagesabschluss in data.abschluss.
alter table public.me_clients add column routines jsonb not null default '[]'::jsonb;
alter table public.me_clients add constraint me_clients_routines_max check (jsonb_typeof(routines) = 'array' and jsonb_array_length(routines) <= 5);

drop trigger me_clients_touch on public.me_clients;
create trigger me_clients_touch before update on public.me_clients for each row
  when (old.cats is distinct from new.cats or old.name is distinct from new.name or old.rates is distinct from new.rates
     or old.scene is distinct from new.scene or old.theme is distinct from new.theme or old.motto_on is distinct from new.motto_on
     or old.motto is distinct from new.motto or old.active is distinct from new.active or old.routines is distinct from new.routines)
  execute function private.me_touch();

create or replace function public.me_client_load(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare c public.me_clients;
begin
  select * into c from public.me_clients where token = p_token and active;
  if not found then return null; end if;
  update public.me_clients set last_seen = now() where id = c.id;
  return json_build_object(
    'name', c.name, 'cats', c.cats, 'rates', c.rates, 'scene', c.scene, 'theme', c.theme,
    'motto_on', c.motto_on, 'motto', c.motto, 'routines', c.routines, 'updated_at', c.updated_at,
    'days', coalesce((select json_object_agg(d.day, d.data) from public.me_client_days d
                      where d.client_id = c.id and d.day >= current_date - 400), '{}'::json));
end $$;
