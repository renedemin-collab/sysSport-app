-- Virtuagym member list (active members, names + ids) for the attendance picker.
alter table public.snapshots drop constraint snapshots_kind_check;
alter table public.snapshots add constraint snapshots_kind_check check (kind in ('kurse','probe','schulen','deals','contacts','mitglieder'));
