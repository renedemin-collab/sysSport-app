-- me (persönliche App): automatischer Handy-Hintergrund. Bereits per MCP angewendet (Migration "me_wallpaper").
-- Die App lädt vorgerenderte Varianten (Helligkeitsstufen + Sturm) in den privaten Bucket me-wallpapers
-- und meldet die heutige Leuchtkraft. Die Edge Function me-wallpaper liefert das passende Bild.
create table public.me_walls (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null,
  glow real,
  glow_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.me_walls enable row level security;
revoke all on public.me_walls from anon, authenticated;
grant all on public.me_walls to service_role;

create or replace function public.me_wall_register() returns json
language plpgsql security definer set search_path = '' as $$
declare v_token text := encode(extensions.gen_random_bytes(24), 'hex'); v_id uuid;
begin
  if (select count(*) from public.me_walls) >= 20 then raise exception 'limit'; end if;
  insert into public.me_walls (token_hash) values (encode(extensions.digest(v_token, 'sha256'), 'hex')) returning id into v_id;
  return json_build_object('id', v_id, 'token', v_token);
end $$;

create or replace function public.me_wall_set(p_id uuid, p_token text, p_date date, p_glow real) returns boolean
language sql security definer set search_path = '' as $$
  with u as (
    update public.me_walls set glow = greatest(0, least(1, p_glow)), glow_date = p_date, updated_at = now()
    where id = p_id and token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    returning 1)
  select exists (select 1 from u)
$$;

create or replace function public.me_wall_unregister(p_id uuid, p_token text) returns boolean
language sql security definer set search_path = '' as $$
  with d as (delete from public.me_walls where id = p_id and token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') returning 1)
  select exists (select 1 from d)
$$;

revoke all on function public.me_wall_register(), public.me_wall_set(uuid, text, date, real), public.me_wall_unregister(uuid, text) from public;
grant execute on function public.me_wall_register(), public.me_wall_set(uuid, text, date, real), public.me_wall_unregister(uuid, text) to anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('me-wallpapers', 'me-wallpapers', false, 3145728, array['image/jpeg'])
on conflict (id) do nothing;
