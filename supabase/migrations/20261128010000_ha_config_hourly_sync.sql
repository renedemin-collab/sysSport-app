-- Hourly: rebuild the app's Feierabend-Check configuration from the Home Assistant trainer dashboard.
create extension if not exists pg_cron;
create or replace function private.sync_ha_config() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post(
    url := 'https://iictpaiwrrnpbyxvbiyl.supabase.co/functions/v1/ha',
    headers := jsonb_build_object('Content-Type','application/json','apikey','sb_publishable_1goVIveBhUOlLPlrsH9Tig_shwnLuKw',
      'x-maint', (select value from private.config where key = 'ingest_secret')),
    body := '{"action":"sync_config"}'::jsonb,
    timeout_milliseconds := 25000);
end $$;
select cron.schedule('ha-config-sync', '7 * * * *', 'select private.sync_ha_config()');
