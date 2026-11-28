-- Invitation e-mail via Make (Gmail) whenever an open invite is created or gets a new code.
-- private.config holds 'invite_hook_url' (Make webhook) and 'app_url'; values are set in the database, not here.
create or replace function private.send_invite_mail() returns trigger
language plpgsql security definer set search_path = '' as $$
declare hook text := (select value from private.config where key = 'invite_hook_url');
begin
  if new.used_at is null and hook is not null and (tg_op = 'INSERT' or new.code is distinct from old.code) then
    perform net.http_post(url := hook,
      body := jsonb_build_object('name', new.name, 'email', new.email, 'code', new.code,
        'url', (select value from private.config where key = 'app_url')),
      headers := '{"Content-Type":"application/json"}'::jsonb);
  end if;
  return new;
end $$;
drop trigger if exists send_invite_mail on public.invites;
create trigger send_invite_mail after insert or update of code, used_at on public.invites
  for each row execute function private.send_invite_mail();
