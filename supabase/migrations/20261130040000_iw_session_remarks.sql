-- General remarks per session of an attendance list (injuries, observations, talks with the school ...).
alter table public.iw_courses add column if not exists remarks jsonb not null default '{}';
-- Set/clear the remark of one session without overwriting the others (runs with the caller's rights, RLS applies).
create or replace function public.iw_set_remark(p_course uuid, p_session int, p_text text, p_by text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare r jsonb;
begin
  if p_session < 1 or p_session > 20 or length(coalesce(p_text, '')) > 2000 then raise exception 'invalid'; end if;
  update public.iw_courses
     set remarks = case when coalesce(btrim(p_text), '') = '' then remarks - p_session::text
                        else jsonb_set(remarks, array[p_session::text], jsonb_build_object('t', btrim(p_text), 'by', p_by, 'at', now())) end
   where id = p_course
   returning remarks into r;
  if r is null then raise exception 'not found'; end if;
  return r;
end $$;
revoke all on function public.iw_set_remark(uuid, int, text, text) from public;
grant execute on function public.iw_set_remark(uuid, int, text, text) to authenticated;
