-- Trainers with their own Virtuagym access confirm attendance there, not in the app.
alter table public.profiles add column if not exists virtuagym boolean not null default false;
alter table public.invites add column if not exists virtuagym boolean not null default false;

create or replace function public.can_mark_attendance() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.profiles where id = auth.uid() and active and not virtuagym
    and (role = 'admin' or 'training' = any(areas)))
$$;
revoke all on function public.can_mark_attendance() from public;
grant execute on function public.can_mark_attendance() to authenticated;

create or replace function private.profile_from_invite() returns trigger
language plpgsql security definer set search_path = '' as $$
declare inv public.invites;
begin
  select * into inv from public.invites where email = lower(new.email);
  insert into public.profiles (id, email, name, role, zeiterfassung, areas, virtuagym)
  values (new.id, lower(new.email), inv.name, inv.role, inv.zeiterfassung, coalesce(inv.areas, '{training,schulen,probe,check}'), coalesce(inv.virtuagym, false))
  on conflict (id) do nothing;
  update public.invites set used_at = now() where email = lower(new.email);
  return new;
end $$;

drop policy if exists "training insert attendance" on public.attendance;
drop policy if exists "training update open attendance" on public.attendance;
create policy "training insert attendance" on public.attendance for insert to authenticated
  with check ((select public.can_mark_attendance()) and done = false);
-- Admins may always update (mark as transferred to Virtuagym); others only open entries and only without Virtuagym access.
create policy "training update open attendance" on public.attendance for update to authenticated
  using ((select public.is_admin()) or ((select public.can_mark_attendance()) and done = false))
  with check ((select public.is_admin()) or ((select public.can_mark_attendance()) and done = false));
