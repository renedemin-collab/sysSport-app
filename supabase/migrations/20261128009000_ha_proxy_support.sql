-- Support for the Home Assistant proxy edge function (maintenance calls signed with the ingest secret).
create extension if not exists pg_net with schema extensions;
create or replace function public.verify_ingest_secret(s text) returns boolean
language sql stable security definer set search_path = '' as $$
  select s is not null and s = (select value from private.config where key = 'ingest_secret')
$$;
revoke all on function public.verify_ingest_secret(text) from public, anon, authenticated;
grant execute on function public.verify_ingest_secret(text) to service_role;
