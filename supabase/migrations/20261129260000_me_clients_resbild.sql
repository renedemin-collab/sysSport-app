-- me-Klienten: ZRM-Ressourcenbild als eigenes Bild (vom Coach hochgeladen, verkleinert als JPEG-Daten-URL, max. ~500 KB).
alter table public.me_clients add column resbild text check (resbild is null or (resbild like 'data:image/%' and length(resbild) <= 700000));

create or replace function public.me_client_load(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare c public.me_clients;
begin
  select * into c from public.me_clients where token = p_token and active;
  if not found then return null; end if;
  update public.me_clients set last_seen = now() where id = c.id;
  return json_build_object(
    'name', c.name, 'cats', c.cats, 'rates', c.rates, 'scene', c.scene, 'theme', c.theme,
    'motto_on', c.motto_on, 'motto', c.motto, 'zrm', c.zrm, 'resbild', case when coalesce((c.zrm ->> 'bild')::boolean, false) then c.resbild end,
    'routines', c.routines, 'adhs', c.adhs, 'share', c.share,
    'minor', c.minor, 'consent', c.consent, 'updated_at', c.updated_at,
    'termine', case when c.adhs then coalesce((select json_agg(t order by t.day, t.time nulls last) from (
                 select id, day, time, title, note, by_coach, done from public.me_client_termine
                  where client_id = c.id and day >= current_date - 30) t), '[]'::json) else '[]'::json end,
    'days', coalesce((select json_object_agg(d.day, d.data) from public.me_client_days d
                      where d.client_id = c.id and d.day >= current_date - interval '12 months'), '{}'::json));
end $$;
