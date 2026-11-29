-- me-Klienten: ZRM-Bausteine einzeln schaltbar. motto_on = Motto-Ziel; zrm = {"bild": bool, "body": bool, "plans": bool}
-- (Ressourcenbild, Embodiment, Wenn-Dann-Pläne). Die Texte schreibt der Klient in motto (text, bild, body, plans{kategorie: text}).
alter table public.me_clients add column zrm jsonb not null default '{}'::jsonb;

create or replace function public.me_client_load(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare c public.me_clients;
begin
  select * into c from public.me_clients where token = p_token and active;
  if not found then return null; end if;
  update public.me_clients set last_seen = now() where id = c.id;
  return json_build_object(
    'name', c.name, 'cats', c.cats, 'rates', c.rates, 'scene', c.scene, 'theme', c.theme,
    'motto_on', c.motto_on, 'motto', c.motto, 'zrm', c.zrm, 'routines', c.routines, 'adhs', c.adhs, 'updated_at', c.updated_at,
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
     or old.adhs is distinct from new.adhs or old.zrm is distinct from new.zrm)
  execute function private.me_touch();
