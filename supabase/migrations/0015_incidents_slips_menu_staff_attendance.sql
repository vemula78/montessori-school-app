-- Phase 5 (schema v9; forward-only: 0001–0014 are never edited). Policies call their helpers inside a scalar sub-select,
-- `(select app.my_role())` (0010; pgTAP checks every policy).
--   * incidents (collection incidents): incident and accident reports about one child. The principal reads all; a teacher
--     the children of their programmes; a parent their own children (app.my_student_ids: live app_account consent) and
--     only once the report is shared (shared_at: set when the principal reviews it, or at once when there is an injury);
--     the accountant and drivers nothing. Retention: the attendance period after the child leaves (persist may delete).
--   * slips / slip_replies (slips / slipReplies): permission slips and RSVP requests, and one answer per child. A request
--     goes to the whole school (doc.programIds empty) or programmes. The principal reads all; a teacher whole-school
--     requests and those to one of their programmes, and the answers of their programmes' children; a parent the requests
--     that go to one of their children and those children's answers; the accountant and drivers nothing. Requests are
--     kept (no child data); answers follow the attendance period (persist may delete them).
--   * menu_weeks (menuWeeks): the weekly menu, no personal data. Staff (not drivers) and parents with a consented child read it.
--   * staff_attendance (staffAttendance): a staff member's day. The principal and the accountant (the monthly counts) read
--     all; any other staff member their own; parents nothing. Kept (staff data): persist accepts no deletes.
--   * cover_assignments (coverAssignments): who covers a programme on a day. The principal reads all; a teacher the rows
--     where they cover or are the one away. Recording only: covering does NOT widen app.my_program_ids() (the covering
--     teacher gets no register or diary access to that programme; see README).
--   * audit_log: entity 'incident' is the principal's (0013's policy, plus the one).
--   * privacy notice v5: app.consent_version() and every photo consent flag.
-- persist / load_slice / my_snapshot of 0014 move to schema app and are wrapped here (the 0004–0014 pattern).

-- ---------------------------------------------------------------- tables
create table public.incidents (
  id text primary key, doc jsonb not null,
  student_id text generated always as (doc->>'studentId') stored not null,
  shared_at text generated always as (doc->>'sharedAt') stored,
  check (doc->>'injury' in ('none', 'graze', 'bump', 'bite', 'other')),
  -- acknowledged only once shared
  check (doc->>'ackAt' is null or doc->>'sharedAt' is not null)
);
create index incidents_student on public.incidents (student_id);
create table public.slips (
  id text primary key, doc jsonb not null,
  status text generated always as (doc->>'status') stored not null check (status in ('open', 'closed')),
  check (doc->>'kind' in ('permission', 'rsvp') and jsonb_typeof(doc->'programIds') = 'array')
);
create table public.slip_replies (
  id text primary key, doc jsonb not null,
  slip_id text generated always as (doc->>'slipId') stored not null references public.slips (id),
  student_id text generated always as (doc->>'studentId') stored not null,
  check (id = 'slr-' || slip_id || '-' || student_id)
);
create index slip_replies_student on public.slip_replies (student_id);
create index slip_replies_slip on public.slip_replies (slip_id);
create table public.menu_weeks (
  id text primary key, doc jsonb not null,
  week_start text generated always as (doc->>'weekStart') stored not null
);
create table public.staff_attendance (
  id text primary key, doc jsonb not null,
  staff_id text generated always as (doc->>'staffId') stored not null,
  date text generated always as (doc->>'date') stored not null,
  status text generated always as (doc->>'status') stored not null check (status in ('present', 'halfDay', 'late', 'absent', 'onLeave')),
  check (id = 'sat-' || date || '-' || staff_id)
);
create index staff_attendance_staff_date on public.staff_attendance (staff_id, date);
create table public.cover_assignments (
  id text primary key, doc jsonb not null,
  date text generated always as (doc->>'date') stored not null,
  program_id text generated always as (doc->>'programId') stored not null,
  cover_staff_id text generated always as (doc->>'coverStaffId') stored not null,
  absent_staff_id text generated always as (doc->>'absentStaffId') stored,
  check (id = 'cov-' || date || '-' || program_id)
);

alter table public.incidents enable row level security;
alter table public.incidents force row level security;
alter table public.slips enable row level security;
alter table public.slips force row level security;
alter table public.slip_replies enable row level security;
alter table public.slip_replies force row level security;
alter table public.menu_weeks enable row level security;
alter table public.menu_weeks force row level security;
alter table public.staff_attendance enable row level security;
alter table public.staff_attendance force row level security;
alter table public.cover_assignments enable row level security;
alter table public.cover_assignments force row level security;

create policy read_scoped on public.incidents for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then exists (select 1 from public.students s where s.id = student_id and s.program_id = any ((select app.my_program_ids())::text[]))
    when 'parent' then shared_at is not null and student_id = any ((select app.my_student_ids())::text[])
    else false end);
-- slips.doc, qualified: inside the parent's sub-select a bare doc would be the student's document
create policy read_scoped on public.slips for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then jsonb_array_length(doc->'programIds') = 0 or doc->'programIds' ?| (select app.my_program_ids())::text[]
    when 'parent' then exists (select 1 from public.students s where s.id = any ((select app.my_student_ids())::text[])
      and (jsonb_array_length(slips.doc->'programIds') = 0 or slips.doc->'programIds' ? s.program_id))
    else false end);
create policy read_scoped on public.slip_replies for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then exists (select 1 from public.students s where s.id = student_id and s.program_id = any ((select app.my_program_ids())::text[]))
    when 'parent' then student_id = any ((select app.my_student_ids())::text[])
    else false end);
create policy read_scoped on public.menu_weeks for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then true
    when 'accountant' then true
    when 'parent' then cardinality((select app.my_student_ids())::text[]) > 0
    else false end);
create policy read_scoped on public.staff_attendance for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then true
    when 'teacher' then staff_id = (select app.my_staff_id())
    when 'driver' then staff_id = (select app.my_staff_id())
    else false end);
create policy read_scoped on public.cover_assignments for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then cover_staff_id = (select app.my_staff_id()) or absent_staff_id = (select app.my_staff_id())
    else false end);

-- ---------------------------------------------------------------- load_slice wrapper: the v9 collections (small: loaded whole)
alter function public.load_slice(text[], jsonb) set schema app;
alter function app.load_slice(text[], jsonb) rename to load_slice_0014;
create function public.load_slice(p_collections text[], p_hints jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  v9 constant jsonb := '{"incidents":"incidents","slips":"slips","slipReplies":"slip_replies","menuWeeks":"menu_weeks","staffAttendance":"staff_attendance","coverAssignments":"cover_assignments"}';
  r jsonb := app.load_slice_0014(array(select c from unnest(p_collections) c where not v9 ? c), p_hints);
  c text;
  v jsonb;
begin
  foreach c in array p_collections loop
    continue when not v9 ? c;
    execute format('select jsonb_agg(doc order by id) from public.%I', v9->>c) into v;
    r := jsonb_set(r, array['db', c], coalesce(v, '[]'::jsonb));
  end loop;
  return jsonb_set(r, '{db,schemaVersion}', '9'::jsonb);
end $$;

-- ---------------------------------------------------------------- persist wrapper: v9 upserts; retention deletes of incidents and answers
alter function public.persist(text, bigint, jsonb) set schema app;
alter function app.persist(text, bigint, jsonb) rename to persist_0014;
create function public.persist(p_rev_key text, p_expected bigint, p_changes jsonb) returns bigint
language plpgsql volatile security invoker set search_path = public, app, pg_temp as $$
declare
  v9 constant jsonb := '{"incidents":"incidents","slips":"slips","slipReplies":"slip_replies","menuWeeks":"menu_weeks","staffAttendance":"staff_attendance","coverAssignments":"cover_assignments"}';
  deletable constant jsonb := '{"incidents":"incidents","slipReplies":"slip_replies"}';
  inner_changes jsonb := p_changes;
  col text;
  arr jsonb;
  res bigint;
begin
  -- the earlier persist first: revision locks and checks, the caller check, request id, every older collection, audit;
  -- a delete of any other v9 collection is passed on, so it is refused there like any delete outside the allow-list
  if p_changes ? 'upserts' then
    inner_changes := jsonb_set(inner_changes, '{upserts}', (p_changes->'upserts') - array(select jsonb_object_keys(v9)));
  end if;
  if p_changes ? 'deletes' then
    inner_changes := jsonb_set(inner_changes, '{deletes}', (p_changes->'deletes') - array(select jsonb_object_keys(deletable)));
  end if;
  res := app.persist_0014(p_rev_key, p_expected, inner_changes);
  -- requests before the answers that name them
  for col in select k from unnest(array['incidents', 'slips', 'slipReplies', 'menuWeeks', 'staffAttendance', 'coverAssignments']) k loop
    arr := p_changes->'upserts'->col;
    continue when arr is null or jsonb_typeof(arr) <> 'array';
    execute format('insert into public.%I (id, doc) select e->>''id'', e from jsonb_array_elements($1) e on conflict (id) do update set doc = excluded.doc', v9->>col)
      using arr;
  end loop;
  for col in select k from unnest(array['slipReplies', 'incidents']) k loop
    arr := p_changes->'deletes'->col;
    continue when arr is null or jsonb_typeof(arr) <> 'array';
    execute format('delete from public.%I where id = any(array(select jsonb_array_elements_text($1)))', deletable->>col) using arr;
  end loop;
  return res;
end $$;

-- ---------------------------------------------------------------- my_snapshot wrapper: schema v9 collections (RLS decides every row)
alter function public.my_snapshot() set schema app;
alter function app.my_snapshot() rename to my_snapshot_0014;
create function public.my_snapshot() returns jsonb language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  r jsonb := app.my_snapshot_0014();
begin
  if r->>'status' <> 'active' then return r; end if;
  return r || jsonb_build_object(
    'schemaVersion', 9,
    'incidents', coalesce((select jsonb_agg(doc order by id) from public.incidents), '[]'::jsonb),
    'slips', coalesce((select jsonb_agg(doc order by id) from public.slips), '[]'::jsonb),
    'slipReplies', coalesce((select jsonb_agg(doc order by id) from public.slip_replies), '[]'::jsonb),
    'menuWeeks', coalesce((select jsonb_agg(doc order by id) from public.menu_weeks), '[]'::jsonb),
    'staffAttendance', coalesce((select jsonb_agg(doc order by id) from public.staff_attendance), '[]'::jsonb),
    'coverAssignments', coalesce((select jsonb_agg(doc order by id) from public.cover_assignments), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- audit log: incident reports are the principal's
-- (0013's policy, plus 'incident': a child's welfare record, not the fee office's)
drop policy read_scoped on public.audit_log;
create policy read_scoped on public.audit_log for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then entity is distinct from 'appUser' and entity is distinct from 'staffLeave' and entity is distinct from 'leaveAdjustment'
      and entity is distinct from 'staffDocument' and entity is distinct from 'medication' and entity is distinct from 'incident'
    else false end);

-- ---------------------------------------------------------------- privacy notice v5 (Phase 5)
-- Must equal CONSENT_VERSION (src/domain/commands.js) and PRIVACY_VERSION (src/ui/privacy.js). Every parent accepts v5
-- before their children's data shows again (RLS evaluates consent at this version). The photo consent flags are kept by
-- triggers on consents and guardians only, so they are recomputed here against v5 (0006: a version change must refresh
-- every flag): until a guardian accepts v5 with photos, that child's photos are hidden and the nightly sweep deletes them.
create or replace function app.consent_version() returns text language sql immutable set search_path = pg_catalog as $$ select 'v5'::text $$;
select app.refresh_photo_consent(array(select id from public.students));

-- ---------------------------------------------------------------- grants
revoke all on public.incidents, public.slips, public.slip_replies, public.menu_weeks, public.staff_attendance, public.cover_assignments from anon, authenticated;
grant select on public.incidents, public.slips, public.slip_replies, public.menu_weeks, public.staff_attendance, public.cover_assignments to authenticated;
grant all on public.incidents, public.slips, public.slip_replies, public.menu_weeks, public.staff_attendance, public.cover_assignments to service_role;
revoke all on function public.my_snapshot(), public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.my_snapshot() to authenticated, service_role;
grant execute on function public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) to service_role;
revoke all on function app.my_snapshot_0014(), app.load_slice_0014(text[], jsonb), app.persist_0014(text, bigint, jsonb) from public, anon;
revoke all on function app.load_slice_0014(text[], jsonb), app.persist_0014(text, bigint, jsonb) from authenticated;
grant execute on function app.my_snapshot_0014() to authenticated, service_role;
grant execute on function app.load_slice_0014(text[], jsonb), app.persist_0014(text, bigint, jsonb) to service_role;
