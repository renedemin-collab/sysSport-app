-- Native app IDs for the time-tracking button (values are set in the app's admin area).
insert into public.app_settings(key, value) values ('crewmaster_android',''), ('crewmaster_ios',''), ('timetrack_android',''), ('timetrack_ios','') on conflict (key) do nothing;
