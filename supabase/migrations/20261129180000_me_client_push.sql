-- me-Klienten: Push-Erinnerungen. Jedes Gerät eines Klienten meldet sich mit seinem Token an und wählt bis zu 4 Uhrzeiten.
-- Ohne eigene Zeiten gelten 08:00, 12:00, 15:00, 19:00 (Berliner Zeit). Ist der Tagesabschluss schon erledigt, kommt nichts mehr.
create table public.me_client_push (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.me_clients(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  times text[] check (times is null or cardinality(times) <= 4),
  last_sent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.me_client_push enable row level security;
revoke all on public.me_client_push from anon, authenticated;
grant all on public.me_client_push to service_role;

-- Zeiten bereinigen: nur gültige HH:MM, sortiert, ohne Doppelte, höchstens 4
create or replace function private.me_clean_times(p text[]) returns text[] language sql immutable set search_path = '' as $$
  select case when p is null then null else
    (select coalesce(array_agg(x order by x), '{}') from (
       select distinct t as x from unnest(p) t where t ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' order by 1 limit 4) s) end
$$;

create or replace function public.me_client_push_on(p_token text, p_endpoint text, p_p256dh text, p_auth text, p_times text[]) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_times text[] := private.me_clean_times(p_times);
begin
  select id into v_id from public.me_clients where token = p_token and active;
  if v_id is null then return false; end if;
  if p_endpoint is null or p_endpoint !~ '^https://' or length(p_endpoint) > 1000 then raise exception 'bad endpoint'; end if;
  if (select count(*) from public.me_client_push where client_id = v_id) >= 5
     and not exists (select 1 from public.me_client_push where endpoint = p_endpoint) then raise exception 'limit'; end if;
  insert into public.me_client_push (client_id, endpoint, p256dh, auth, times)
  values (v_id, p_endpoint, p_p256dh, p_auth, v_times)
  on conflict (endpoint) do update set client_id = excluded.client_id, p256dh = excluded.p256dh, auth = excluded.auth, times = excluded.times, updated_at = now();
  return true;
end $$;

create or replace function public.me_client_push_off(p_token text, p_endpoint text) returns boolean
language sql security definer set search_path = '' as $$
  with d as (delete from public.me_client_push p using public.me_clients c
             where p.client_id = c.id and c.token = p_token and p.endpoint = p_endpoint returning 1)
  select exists (select 1 from d)
$$;

revoke all on function public.me_client_push_on(text, text, text, text, text[]), public.me_client_push_off(text, text) from public;
grant execute on function public.me_client_push_on(text, text, text, text, text[]), public.me_client_push_off(text, text) to anon, authenticated;

-- Jede Minute: welche Klienten-Geräte sind gerade dran (5-Minuten-Fenster ab ihrer Uhrzeit)?
create or replace function private.me_client_reminders() returns void language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamp := (now() at time zone 'Europe/Berlin');
  v_today date := v_now::date;
  v_rows jsonb;
begin
  with due as (
    select p.id, s.slot
      from public.me_client_push p
      join public.me_clients c on c.id = p.client_id and c.active
      cross join lateral unnest(coalesce(p.times, array['08:00','12:00','15:00','19:00'])) s(slot)
     where v_now >= v_today + s.slot::time and v_now < v_today + s.slot::time + interval '5 minutes'
       and p.last_sent is distinct from (v_today::text || ' ' || s.slot)
       and not exists (select 1 from public.me_client_days d where d.client_id = c.id and d.day = v_today
                        and coalesce((d.data -> 'abschluss' ->> 'done')::boolean, false))
  ), upd as (
    update public.me_client_push p set last_sent = v_today::text || ' ' || due.slot
      from due where p.id = due.id returning p.id, due.slot)
  select jsonb_agg(jsonb_build_object('id', id, 'slot', slot)) into v_rows from upd;
  if v_rows is null then return; end if;
  perform net.http_post(url := 'https://iictpaiwrrnpbyxvbiyl.supabase.co/functions/v1/me-push',
    headers := jsonb_build_object('Content-Type','application/json','apikey','sb_publishable_1goVIveBhUOlLPlrsH9Tig_shwnLuKw','x-maint',(select value from private.config where key='ingest_secret')),
    body := jsonb_build_object('kind', 'client', 'rows', v_rows), timeout_milliseconds := 20000);
end $$;

select cron.schedule('me-client-reminders', '* * * * *', 'select private.me_client_reminders()');
