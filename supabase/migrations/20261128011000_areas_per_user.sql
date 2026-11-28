-- Which app areas a trainer may see (training, schulen, probe, check, putzen). Admins see everything.
alter table public.profiles add column if not exists areas text[] not null default '{training,schulen,probe,check}';
alter table public.invites add column if not exists areas text[] not null default '{training,schulen,probe,check}';

create or replace function public.has_area(a text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.profiles where id = auth.uid() and active and (role = 'admin' or a = any(areas)))
$$;
revoke all on function public.has_area(text) from public, anon;
grant execute on function public.has_area(text) to authenticated, service_role;

drop policy if exists "active read snapshots" on public.snapshots;
create policy "area read snapshots" on public.snapshots for select to authenticated using (
  case kind
    when 'kurse' then (select public.has_area('training'))
    when 'mitglieder' then (select public.has_area('training'))
    when 'probe' then (select public.has_area('probe'))
    else (select public.has_area('schulen'))
  end);

create or replace function private.profile_from_invite() returns trigger
language plpgsql security definer set search_path = '' as $$
declare inv public.invites;
begin
  select * into inv from public.invites where email = lower(new.email);
  insert into public.profiles (id, email, name, role, zeiterfassung, areas)
  values (new.id, lower(new.email), inv.name, inv.role, inv.zeiterfassung, coalesce(inv.areas, '{training,schulen,probe,check}'))
  on conflict (id) do nothing;
  update public.invites set used_at = now() where email = lower(new.email);
  return new;
end $$;

drop policy if exists "active read attendance" on public.attendance;
drop policy if exists "active insert attendance" on public.attendance;
drop policy if exists "active update open attendance" on public.attendance;
create policy "training read attendance" on public.attendance for select to authenticated using ((select public.has_area('training')));
create policy "training insert attendance" on public.attendance for insert to authenticated with check ((select public.has_area('training')) and done = false);
create policy "training update open attendance" on public.attendance for update to authenticated
  using ((select public.has_area('training')) and (done = false or (select public.is_admin())))
  with check ((select public.has_area('training')) and (done = false or (select public.is_admin())));

drop policy if exists "active read prep" on public.workshop_prep;
drop policy if exists "active insert prep" on public.workshop_prep;
drop policy if exists "active update prep" on public.workshop_prep;
create policy "schulen read prep" on public.workshop_prep for select to authenticated using ((select public.has_area('schulen')));
create policy "schulen insert prep" on public.workshop_prep for insert to authenticated with check ((select public.has_area('schulen')));
create policy "schulen update prep" on public.workshop_prep for update to authenticated using ((select public.has_area('schulen'))) with check ((select public.has_area('schulen')));
