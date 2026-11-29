-- Chat channels per area, messages, read markers and web-push subscriptions.
-- VAPID keys live in private.config ('vapid_public', 'vapid_private') and app_settings ('vapid_public'); values are not committed.
create table public.chat_channels (id text primary key, name text not null, area text, sort int not null default 50);
insert into public.chat_channels (id, name, area, sort) values
  ('team', 'Team', null, 10), ('training', 'Training', 'training', 20), ('schulen', 'Schulen', 'schulen', 30),
  ('probe', 'Probe', 'probe', 40), ('gym', 'Gym', 'check', 50), ('putzen', 'Putzen', 'putzen', 60);

create or replace function public.can_chat(ch text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.chat_channels c where c.id = ch and (c.area is null and public.is_active() or c.area is not null and public.has_area(c.area)))
$$;
revoke all on function public.can_chat(text) from public, anon;
grant execute on function public.can_chat(text) to authenticated, service_role;

create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  channel text not null references public.chat_channels(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  user_name text not null,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index on public.chat_messages (channel, created_at desc);
create table public.chat_reads (
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  channel text not null references public.chat_channels(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (user_id, channel)
);
create table public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  p256dh text not null, auth text not null, created_at timestamptz not null default now()
);
alter table public.chat_channels enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_reads enable row level security;
alter table public.push_subscriptions enable row level security;
create policy "read channels" on public.chat_channels for select to authenticated using ((select public.can_chat(id)));
create policy "read messages" on public.chat_messages for select to authenticated using ((select public.can_chat(channel)));
create policy "write messages" on public.chat_messages for insert to authenticated with check (user_id = (select auth.uid()) and (select public.can_chat(channel)));
create policy "delete own messages" on public.chat_messages for delete to authenticated using (user_id = (select auth.uid()) or (select public.is_admin()));
create policy "own reads" on public.chat_reads for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own push subs" on public.push_subscriptions for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and (select public.is_active()));
grant select on public.chat_channels to authenticated;
grant select, insert, delete on public.chat_messages to authenticated;
grant select, insert, update, delete on public.chat_reads, public.push_subscriptions to authenticated;
grant all on public.chat_channels, public.chat_messages, public.chat_reads, public.push_subscriptions to service_role;
alter publication supabase_realtime add table public.chat_messages;

create or replace function public.get_vapid() returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('pub', (select value from private.config where key='vapid_public'), 'priv', (select value from private.config where key='vapid_private'))
$$;
revoke all on function public.get_vapid() from public, anon, authenticated;
grant execute on function public.get_vapid() to service_role;

create or replace function private.chat_push() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post(url := 'https://iictpaiwrrnpbyxvbiyl.supabase.co/functions/v1/push',
    headers := jsonb_build_object('Content-Type','application/json','apikey','sb_publishable_1goVIveBhUOlLPlrsH9Tig_shwnLuKw','x-maint',(select value from private.config where key='ingest_secret')),
    body := jsonb_build_object('message_id', new.id), timeout_milliseconds := 20000);
  return new;
end $$;
create trigger chat_push after insert on public.chat_messages for each row execute function private.chat_push();
