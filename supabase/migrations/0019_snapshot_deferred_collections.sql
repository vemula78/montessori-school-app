-- Phase 9: a smaller sign-in snapshot for the principal and the accountant (forward-only: 0001–0018 are never edited).
-- No table or policy change: what every role may read is exactly as before (RLS is still the only gate); schemaVersion
-- stays 11 and the Db shape is unchanged.
-- Measured with scripts/perf-snapshot.mjs (`npm run perf`, README "Performance"): at one school year (150 children) the
-- principal's my_snapshot() was 17.7 MB (0.78 MB gzipped), mostly collections no home card reads — the latest progress
-- per child and presentation (3.8 MB), every family's notice receipts (2.8 MB), 120 days of observations (1.8 MB), 8 weeks
-- of lesson plans (1.4 MB) — and 30–60 days (staff attendance: the whole year) of the dated registers. The accountant's
-- 4.1 MB was mostly notice receipts.
--   * public.my_collection(name, from?, to?) (SECURITY INVOKER, authenticated only): one collection exactly as 0018's
--     my_snapshot builds it for the caller (same filters, order and shape; RLS decides every row), optionally limited to a
--     date range for the dated ones (diaryEntries, attendance, pickups, staffAttendance). The app fetches it on first use
--     (src/api/remote.js ensure); pgTAP holds it equal to app.my_snapshot_0017() for every role and name.
--   * my_snapshot wraps 0018's (the 0004–0017 pattern; 0018 did not change it, so it moves to app.my_snapshot_0017). For
--     the principal (admin) and the accountant only:
--       deferred — sent as [] and named in `deferred`: progressEvents, observations, photos, lessonPlans, noticeReceipts;
--       windowed — named in `windows` with the first date sent: diaryEntries, attendance, pickups from 7 days back (the
--         IST business date, as the snapshot's other windows), staffAttendance from the 1st of the previous month;
--       summary.noticeAck — the one home figure that read a deferred collection: receipts of notices that ask for an
--         acknowledgement and have none ({notices, receipts}), computed from the full receipts before they are dropped.
--     Every other role's snapshot is byte-for-byte 0018's.
-- Date indexes for the range reads (attendance has one: attendance_key (date, student_id)).

create index diary_entries_date on public.diary_entries (date);
create index staff_attendance_date on public.staff_attendance (date);
create index staff_attendance_days_date on public.staff_attendance_days (date);

-- ---------------------------------------------------------------- my_collection
create function public.my_collection(p_name text, p_from text default null, p_to text default null) returns jsonb
language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  who text := app.my_role(); -- null unless an active, unblocked, two-step-satisfied, not-cut-off link (app.my_link)
  today date := app.ist_today();
  since text := (today - 120)::text;
  lo text := coalesce(p_from, '');
  hi text := coalesce(p_to, '9999-12-31');
  r jsonb;
begin
  if p_name is null or not p_name = any(array['progressEvents', 'observations', 'photos', 'lessonPlans', 'noticeReceipts',
      'diaryEntries', 'attendance', 'pickups', 'staffAttendance']) then
    raise exception 'unknown collection: %', coalesce(p_name, 'null') using errcode = '22023';
  end if;
  if (p_from is not null or p_to is not null) and not p_name = any(array['diaryEntries', 'attendance', 'pickups', 'staffAttendance']) then
    raise exception 'collection % has no date range', p_name using errcode = '22023';
  end if;
  if (p_from is not null and p_from !~ '^\d{4}-\d{2}-\d{2}$') or (p_to is not null and p_to !~ '^\d{4}-\d{2}-\d{2}$') then
    raise exception 'dates are YYYY-MM-DD' using errcode = '22023';
  end if;
  if who is null then raise exception 'no school data for this sign-in' using errcode = '42501'; end if;
  case p_name
    -- 0005: the latest event per child and presentation
    when 'progressEvents' then
      r := (select jsonb_agg(e.doc order by e.student_id, e.presentation_id) from (
        select distinct on (student_id, presentation_id) doc, student_id, presentation_id from public.progress_events
        order by student_id, presentation_id, seq desc) e);
    -- 0005: staff the last 120 days, a parent every row RLS gives them
    when 'observations' then
      r := (select jsonb_agg(doc order by id) from public.observations where who = 'parent' or date >= since);
    when 'photos' then
      r := (select jsonb_agg(p.doc order by p.id) from public.photos p
        where exists (select 1 from public.observations o where o.id = p.observation_id and (who = 'parent' or o.date >= since)));
    -- 0017: weeks from 56 days back
    when 'lessonPlans' then
      r := (select jsonb_agg(doc order by week, id) from public.lesson_plans where week >= (today - 56)::text);
    -- 0003's shape (each receipt with its children), built by 0018's grouped join
    when 'noticeReceipts' then
      r := (select jsonb_agg(n.doc || jsonb_build_object('studentIds', coalesce(x.ids, '[]'::jsonb)) order by n.id)
        from public.notice_receipts n
        left join (select s.notice_id, s.guardian_id, jsonb_agg(s.student_id order by s.student_id) as ids
                   from public.notice_receipt_students s group by s.notice_id, s.guardian_id) x
          on x.notice_id = n.notice_id and x.guardian_id = n.guardian_id);
    -- 0003: the diary 30 days, the register 60 days; 0009: pick-ups 30 days, newest first
    when 'diaryEntries' then
      r := (select jsonb_agg(doc order by id) from public.diary_entries where date >= (today - 30)::text and date >= lo and date <= hi);
    when 'attendance' then
      r := (select jsonb_agg(doc order by id) from public.attendance where date >= (today - 60)::text and date >= lo and date <= hi);
    when 'pickups' then
      r := (select jsonb_agg(doc order by date desc, id) from public.pickups where date >= (today - 30)::text and date >= lo and date <= hi);
    -- 0015: every row RLS gives; 0016: the accountant date and status only
    when 'staffAttendance' then
      if who = 'accountant' then
        r := (select jsonb_agg(d.doc order by d.id) from public.staff_attendance_days d where d.date >= lo and d.date <= hi);
      else
        r := (select jsonb_agg(doc order by id) from public.staff_attendance where date >= lo and date <= hi);
      end if;
  end case;
  return coalesce(r, '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- my_snapshot wrapper: the principal and the accountant
alter function public.my_snapshot() set schema app;
alter function app.my_snapshot() rename to my_snapshot_0017;
create function public.my_snapshot() returns jsonb language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  r jsonb := app.my_snapshot_0017();
  today date := app.ist_today();
  week_ago text := (today - 7)::text;
  month_ago text := to_char(date_trunc('month', today) - interval '1 month', 'YYYY-MM-DD');
begin
  if r->>'status' <> 'active' or coalesce(r->'me'->>'role', '') not in ('admin', 'accountant') then return r; end if;
  -- one concatenation (each copy of the full document costs tens of ms at school size)
  return r || jsonb_build_object(
    'progressEvents', '[]'::jsonb, 'observations', '[]'::jsonb, 'photos', '[]'::jsonb, 'lessonPlans', '[]'::jsonb, 'noticeReceipts', '[]'::jsonb,
    -- the dated registers from their window on, in the order 0018 sent them
    'diaryEntries', coalesce((select jsonb_agg(e order by n) from jsonb_array_elements(r->'diaryEntries') with ordinality x(e, n) where e->>'date' >= week_ago), '[]'::jsonb),
    'attendance', coalesce((select jsonb_agg(e order by n) from jsonb_array_elements(r->'attendance') with ordinality x(e, n) where e->>'date' >= week_ago), '[]'::jsonb),
    'pickups', coalesce((select jsonb_agg(e order by n) from jsonb_array_elements(r->'pickups') with ordinality x(e, n) where e->>'date' >= week_ago), '[]'::jsonb),
    'staffAttendance', coalesce((select jsonb_agg(e order by n) from jsonb_array_elements(r->'staffAttendance') with ordinality x(e, n) where e->>'date' >= month_ago), '[]'::jsonb),
    'deferred', jsonb_build_array('progressEvents', 'observations', 'photos', 'lessonPlans', 'noticeReceipts'),
    'windows', jsonb_build_object('diaryEntries', week_ago, 'attendance', week_ago, 'pickups', week_ago, 'staffAttendance', month_ago),
    -- the home's "notices awaiting acknowledgement" (receipts of notices that ask for one, not yet given) over the same
    -- rows the snapshot's notices and receipts hold (RLS); a join on the tables, not a scan of the documents (~3 ms, not ~600)
    'summary', jsonb_build_object('noticeAck', (
      select jsonb_build_object('notices', count(distinct x.notice_id), 'receipts', count(*))
      from public.notice_receipts x join public.notices n on n.id = x.notice_id
      where n.doc->'requiresAck' = 'true'::jsonb and coalesce(x.doc->>'ackAt', '') = '')));
end $$;

-- ---------------------------------------------------------------- grants (the 0017 pattern)
revoke all on function public.my_collection(text, text, text) from public, anon, authenticated;
grant execute on function public.my_collection(text, text, text) to authenticated;
revoke all on function public.my_snapshot() from public, anon, authenticated;
grant execute on function public.my_snapshot() to authenticated, service_role;
revoke all on function app.my_snapshot_0017() from public, anon;
grant execute on function app.my_snapshot_0017() to authenticated, service_role;
