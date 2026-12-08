-- Phase 8A: load_slice at a realistic one-school size (forward-only: 0001–0017 are never edited). No table, policy or
-- snapshot change: what every role may read is exactly as before; schemaVersion stays 11.
-- Measured with scripts/perf-snapshot.mjs (`npm run perf`, README "Performance"): a year of 150 children, ~140 families,
-- 15 staff on the local stack. my_snapshot() met its targets for every role (parent ~0.18 s, teacher ~0.24 s, principal
-- ~1.0 s) and is not changed. load_slice, which every command runs first, did not scale:
--   * care loaded every pick-up ever recorded (one per child per school day: ~36,000 rows, 10 MB after a year) and took
--     ~0.5 s in the database alone, because each wrapper since 0009 copies the whole result again (jsonb_set); a teacher's
--     pick-up.record took ~0.66 s end to end against ~0.11 s for a diary entry;
--   * learning loaded every lesson-plan item (~23,000 rows, 9.5 MB) for every observation, progress or planner command;
--   * messaging built every notice receipt (~20,000) with a sub-query per receipt (~0.28 s).
-- This wrapper (the 0004–0017 pattern: 0017's load_slice moves to app.load_slice_0017 and is called for everything else):
--   * pickups: the last 30 days — a pick-up is recorded at most 7 days late (PICKUP_LATE_DAYS, src/domain/care.js) and the
--     snapshot shows 30 days — and all of them with the attendanceAll hint (retention and the family export pass it);
--   * lessonPlans: weeks from 63 days back — a plan is changed from 2 weeks back (PLAN_WEEKS_BACK, src/domain/planner.js),
--     carried from the week before, and the snapshot shows weeks from 56 days back — plus every plan of the hinted
--     learningStudentId child (planner.give names it, so any item the planner shows can be given), and all of them with
--     learningAll (retention);
--   * noticeReceipts: the same rows in the same order and shape, each receipt's children from one grouped join.
-- Rows outside a window are not loaded, so a command cannot change or delete them (persist only writes what changed).

create index pickups_date on public.pickups (date);
create index lesson_plans_week on public.lesson_plans (week);

alter function public.load_slice(text[], jsonb) set schema app;
alter function app.load_slice(text[], jsonb) rename to load_slice_0017;
create function public.load_slice(p_collections text[], p_hints jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  mine constant text[] := array['pickups', 'lessonPlans', 'noticeReceipts'];
  r jsonb := app.load_slice_0017(array(select c from unnest(p_collections) c where not c = any(mine)), p_hints);
  today date := app.ist_today();
  sid text := nullif(p_hints->>'learningStudentId', '');
begin
  if 'pickups' = any(p_collections) then
    r := jsonb_set(r, '{db,pickups}', coalesce((select jsonb_agg(doc order by id) from public.pickups
      where p_hints ? 'attendanceAll' or date >= (today - 30)::text), '[]'::jsonb));
  end if;
  if 'lessonPlans' = any(p_collections) then
    r := jsonb_set(r, '{db,lessonPlans}', coalesce((select jsonb_agg(doc order by id) from public.lesson_plans
      where p_hints ? 'learningAll' or week >= (today - 63)::text or student_id = sid), '[]'::jsonb));
  end if;
  if 'noticeReceipts' = any(p_collections) then
    r := jsonb_set(r, '{db,noticeReceipts}', coalesce((select jsonb_agg(n.doc || jsonb_build_object('studentIds', coalesce(x.ids, '[]'::jsonb)) order by n.id)
      from public.notice_receipts n
      left join (select s.notice_id, s.guardian_id, jsonb_agg(s.student_id order by s.student_id) as ids
                 from public.notice_receipt_students s group by s.notice_id, s.guardian_id) x
        on x.notice_id = n.notice_id and x.guardian_id = n.guardian_id), '[]'::jsonb));
  end if;
  return r;
end $$;

-- ---------------------------------------------------------------- grants (the 0017 pattern)
revoke all on function public.load_slice(text[], jsonb) from public, anon, authenticated;
grant execute on function public.load_slice(text[], jsonb) to service_role;
revoke all on function app.load_slice_0017(text[], jsonb) from public, anon, authenticated;
grant execute on function app.load_slice_0017(text[], jsonb) to service_role;
