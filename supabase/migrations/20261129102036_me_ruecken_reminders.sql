-- me (persönliche App, Repo renedemin-collab/Me): Rücken-Erinnerungen per Web-Push.
-- Ohne Login: Geräte melden sich per RPC an und bekommen ein geheimes Token (nur als Hash gespeichert).
-- Gespeichert wird nur die Push-Adresse des Geräts und die heutige Rücken-Bewertung.
create table public.me_devices (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  ruecken_date date,
  ruecken_value smallint check (ruecken_value between 0 and 3),
  last_sent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.me_devices enable row level security;
-- keine Policies: Zugriff nur über die Funktionen unten
revoke all on public.me_devices from anon, authenticated;
grant all on public.me_devices to service_role;

create or replace function public.me_vapid() returns text language sql stable security definer set search_path = '' as $$
  select value from private.config where key = 'vapid_public'
$$;

create or replace function public.me_register(p_endpoint text, p_p256dh text, p_auth text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_token text := encode(extensions.gen_random_bytes(24), 'hex'); v_id uuid;
begin
  if p_endpoint is null or p_endpoint !~ '^https://' or length(p_endpoint) > 1000 then raise exception 'bad endpoint'; end if;
  if (select count(*) from public.me_devices) >= 20 then raise exception 'limit'; end if;
  insert into public.me_devices (token_hash, endpoint, p256dh, auth)
  values (encode(extensions.digest(v_token, 'sha256'), 'hex'), p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set token_hash = excluded.token_hash, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = now()
  returning id into v_id;
  return json_build_object('id', v_id, 'token', v_token);
end $$;

create or replace function public.me_set_ruecken(p_id uuid, p_token text, p_date date, p_value smallint) returns boolean
language sql security definer set search_path = '' as $$
  with u as (
    update public.me_devices set ruecken_date = p_date, ruecken_value = p_value, updated_at = now()
    where id = p_id and token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    returning 1)
  select exists (select 1 from u)
$$;

create or replace function public.me_unregister(p_id uuid, p_token text) returns boolean
language sql security definer set search_path = '' as $$
  with d as (delete from public.me_devices where id = p_id and token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') returning 1)
  select exists (select 1 from d)
$$;

revoke all on function public.me_vapid(), public.me_register(text, text, text), public.me_set_ruecken(uuid, text, date, smallint), public.me_unregister(uuid, text) from public;
grant execute on function public.me_vapid(), public.me_register(text, text, text), public.me_set_ruecken(uuid, text, date, smallint), public.me_unregister(uuid, text) to anon, authenticated;

-- Jede Minute: ist gerade ein Erinnerungs-Zeitpunkt (Berliner Zeit, 5-Min-Fenster) und Rücken heute noch nicht "top"?
create or replace function private.me_reminders() returns void language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamp := (now() at time zone 'Europe/Berlin');
  v_today date := v_now::date;
  v_slot text; v_key text; v_ids uuid[];
begin
  select s into v_slot from unnest(array['09:30','11:15','13:30','16:00']) s
   where v_now >= v_today + s::time and v_now < v_today + s::time + interval '5 minutes' limit 1;
  if v_slot is null then return; end if;
  v_key := v_today::text || ' ' || v_slot;
  with t as (
    update public.me_devices set last_sent = v_key
     where last_sent is distinct from v_key
       and not (ruecken_date = v_today and ruecken_value = 3)
    returning id)
  select array_agg(id) into v_ids from t;
  if v_ids is null then return; end if;
  perform net.http_post(url := 'https://iictpaiwrrnpbyxvbiyl.supabase.co/functions/v1/me-push',
    headers := jsonb_build_object('Content-Type','application/json','apikey','sb_publishable_1goVIveBhUOlLPlrsH9Tig_shwnLuKw','x-maint',(select value from private.config where key='ingest_secret')),
    body := jsonb_build_object('ids', to_jsonb(v_ids), 'slot', v_slot), timeout_milliseconds := 20000);
end $$;

select cron.schedule('me-ruecken-reminders', '* * * * *', 'select private.me_reminders()');
