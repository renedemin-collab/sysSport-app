-- me-Klienten: Zugriff nur für René (fest hinterlegtes Konto), nicht für jeden Admin der sysSport-App.
-- Und Löschfrist: Tageseinträge und Termine werden nach 12 Monaten automatisch gelöscht.

-- Coach-Konto festhalten (beim Anlegen: das damals einzige aktive Admin-Konto = René)
insert into private.config (key, value)
select 'me_coach_uid', id::text from public.profiles where role = 'admin' and active order by created_at limit 1
on conflict (key) do nothing;

create or replace function public.me_is_coach() returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and auth.uid()::text = (select value from private.config where key = 'me_coach_uid')
$$;
revoke all on function public.me_is_coach() from public, anon;
grant execute on function public.me_is_coach() to authenticated;

drop policy "admin all me_clients" on public.me_clients;
drop policy "admin read me_client_days" on public.me_client_days;
drop policy "admin delete me_client_days" on public.me_client_days;
drop policy "admin all me_client_termine" on public.me_client_termine;
create policy "coach all me_clients" on public.me_clients for all to authenticated
  using ((select public.me_is_coach())) with check ((select public.me_is_coach()));
create policy "coach read me_client_days" on public.me_client_days for select to authenticated
  using ((select public.me_is_coach()));
create policy "coach delete me_client_days" on public.me_client_days for delete to authenticated
  using ((select public.me_is_coach()));
create policy "coach all me_client_termine" on public.me_client_termine for all to authenticated
  using ((select public.me_is_coach())) with check ((select public.me_is_coach()));

-- Löschfrist 12 Monate (täglich 03:17 UTC)
create or replace function private.me_retention() returns void language sql security definer set search_path = '' as $$
  delete from public.me_client_days where day < current_date - interval '12 months';
  delete from public.me_client_termine where day < current_date - interval '12 months';
$$;
select cron.schedule('me-retention', '17 3 * * *', 'select private.me_retention()');
select private.me_retention();

-- Laden: nur noch 12 Monate zurück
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
                      where d.client_id = c.id and d.day >= current_date - interval '12 months'), '{}'::json));
end $$;
