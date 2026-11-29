-- me-Klienten: Einwilligung (Art. 9 DSGVO) beim ersten Öffnen. minor = minderjährig → ein Elternteil willigt ein.
-- consent = {"version": "...", "at": "...", "by": "self"|"parent", "parent": "Name", "revoked_at": "..."}
alter table public.me_clients add column minor boolean not null default false;
alter table public.me_clients add column consent jsonb;

create or replace function public.me_client_consent(p_token text, p_consent jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if p_consent is null or jsonb_typeof(p_consent) <> 'object' or length(p_consent::text) > 500 then raise exception 'bad consent'; end if;
  -- Zeitpunkt setzt der Server
  v := p_consent || case when p_consent ? 'revoked' then jsonb_build_object('revoked_at', now()) else jsonb_build_object('at', now()) end;
  update public.me_clients set consent = v where token = p_token and active;
  return found;
end $$;
revoke all on function public.me_client_consent(text, jsonb) from public;
grant execute on function public.me_client_consent(text, jsonb) to anon, authenticated;

create or replace function public.me_client_load(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare c public.me_clients;
begin
  select * into c from public.me_clients where token = p_token and active;
  if not found then return null; end if;
  update public.me_clients set last_seen = now() where id = c.id;
  return json_build_object(
    'name', c.name, 'cats', c.cats, 'rates', c.rates, 'scene', c.scene, 'theme', c.theme,
    'motto_on', c.motto_on, 'motto', c.motto, 'zrm', c.zrm, 'routines', c.routines, 'adhs', c.adhs, 'share', c.share,
    'minor', c.minor, 'consent', c.consent, 'updated_at', c.updated_at,
    'termine', case when c.adhs then coalesce((select json_agg(t order by t.day, t.time nulls last) from (
                 select id, day, time, title, note, by_coach, done from public.me_client_termine
                  where client_id = c.id and day >= current_date - 30) t), '[]'::json) else '[]'::json end,
    'days', coalesce((select json_object_agg(d.day, d.data) from public.me_client_days d
                      where d.client_id = c.id and d.day >= current_date - interval '12 months'), '{}'::json));
end $$;
