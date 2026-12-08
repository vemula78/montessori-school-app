-- Phase 7A (schema v11; forward-only: 0001–0016 are never edited). Policies call their helpers inside a scalar sub-select,
-- `(select app.my_role())` (0010; pgTAP checks every policy).
--   * pickup_changes (pickupChanges): a family's pick-up change for one school day (late or early pick-up with a time, or
--     someone on the child's pick-up list collects). Read like the other care tables (0009, rewritten with scalar
--     sub-selects): the principal all; a teacher the children of their programmes; a parent their own children with live
--     app_account consent; the accountant and drivers nothing (a pick-up at school is not a bus matter). One active change
--     per child and day (unique index). Retention: the attendance period (persist may delete); guardian erasure blanks the
--     note (the domain).
--   * lesson_plans (lessonPlans): the weekly lesson planner, staff working notes. The principal all; a teacher the plans of
--     their programmes; parents, the accountant and drivers nothing. Id `pln-<week>-<studentId>-<presentationId>` (CHECK).
--     Deleted when a teacher removes a planned item and with the child's progress records (observations period).
--   * audit_log: entities pickupChange and lessonPlan are the principal's (0016's policy plus the two).
--   * privacy notice v6: app.consent_version() and every photo consent flag.
-- persist / load_slice / my_snapshot of 0016 move to schema app and are wrapped here (the 0004–0016 pattern).

-- ---------------------------------------------------------------- tables
create table public.pickup_changes (
  id text primary key, doc jsonb not null,
  student_id text generated always as (doc->>'studentId') stored not null,
  date text generated always as (doc->>'date') stored not null,
  status text generated always as (doc->>'status') stored not null check (status in ('active', 'withdrawn')),
  check (doc->>'kind' in ('late', 'early', 'collector')),
  -- someone else collects names a person on the family's list; a late or early pick-up has its time
  check (doc->>'kind' <> 'collector' or coalesce(doc->>'contactId', '') <> ''),
  check (doc->>'kind' = 'collector' or coalesce(doc->>'time', '') <> '')
);
create unique index pickup_changes_one_active on public.pickup_changes (student_id, date) where status = 'active';
create index pickup_changes_date on public.pickup_changes (date);

create table public.lesson_plans (
  id text primary key, doc jsonb not null,
  week text generated always as (doc->>'week') stored not null,
  program_id text generated always as (doc->>'programId') stored not null,
  student_id text generated always as (doc->>'studentId') stored not null,
  presentation_id text generated always as (doc->>'presentationId') stored not null,
  status text generated always as (doc->>'status') stored not null check (status in ('planned', 'given')),
  check (id = 'pln-' || week || '-' || student_id || '-' || presentation_id),
  check (status = 'planned' or coalesce(doc->>'progressEventId', '') <> '')
);
create index lesson_plans_program_week on public.lesson_plans (program_id, week);
create index lesson_plans_student on public.lesson_plans (student_id);

alter table public.pickup_changes enable row level security;
alter table public.pickup_changes force row level security;
alter table public.lesson_plans enable row level security;
alter table public.lesson_plans force row level security;

create policy read_scoped on public.pickup_changes for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then exists (select 1 from public.students s where s.id = student_id and s.program_id = any ((select app.my_program_ids())::text[]))
    when 'parent' then student_id = any ((select app.my_student_ids())::text[])
    else false end);
create policy read_scoped on public.lesson_plans for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then program_id = any ((select app.my_program_ids())::text[])
    else false end);

-- ---------------------------------------------------------------- load_slice wrapper: the v11 collections (small: loaded whole)
alter function public.load_slice(text[], jsonb) set schema app;
alter function app.load_slice(text[], jsonb) rename to load_slice_0016;
create function public.load_slice(p_collections text[], p_hints jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  v11 constant jsonb := '{"pickupChanges":"pickup_changes","lessonPlans":"lesson_plans"}';
  r jsonb := app.load_slice_0016(array(select c from unnest(p_collections) c where not v11 ? c), p_hints);
  c text;
  v jsonb;
begin
  foreach c in array p_collections loop
    continue when not v11 ? c;
    execute format('select jsonb_agg(doc order by id) from public.%I', v11->>c) into v;
    r := jsonb_set(r, array['db', c], coalesce(v, '[]'::jsonb));
  end loop;
  return jsonb_set(r, '{db,schemaVersion}', '11'::jsonb);
end $$;

-- ---------------------------------------------------------------- persist wrapper: v11 upserts and deletes
alter function public.persist(text, bigint, jsonb) set schema app;
alter function app.persist(text, bigint, jsonb) rename to persist_0016;
create function public.persist(p_rev_key text, p_expected bigint, p_changes jsonb) returns bigint
language plpgsql volatile security invoker set search_path = public, app, pg_temp as $$
declare
  v11 constant jsonb := '{"pickupChanges":"pickup_changes","lessonPlans":"lesson_plans"}';
  inner_changes jsonb := p_changes;
  col text;
  arr jsonb;
  res bigint;
begin
  -- the earlier persist first: revision locks and checks, the caller check, request id, every older collection, audit
  if p_changes ? 'upserts' then
    inner_changes := jsonb_set(inner_changes, '{upserts}', (p_changes->'upserts') - array(select jsonb_object_keys(v11)));
  end if;
  if p_changes ? 'deletes' then
    inner_changes := jsonb_set(inner_changes, '{deletes}', (p_changes->'deletes') - array(select jsonb_object_keys(v11)));
  end if;
  res := app.persist_0016(p_rev_key, p_expected, inner_changes);
  -- deletes before upserts: a withdrawn-then-purged row or a removed plan item goes before anything new
  for col in select k from unnest(array['pickupChanges', 'lessonPlans']) k loop
    arr := p_changes->'deletes'->col;
    continue when arr is null or jsonb_typeof(arr) <> 'array';
    execute format('delete from public.%I where id = any(array(select jsonb_array_elements_text($1)))', v11->>col) using arr;
  end loop;
  for col in select k from unnest(array['pickupChanges', 'lessonPlans']) k loop
    arr := p_changes->'upserts'->col;
    continue when arr is null or jsonb_typeof(arr) <> 'array';
    execute format('insert into public.%I (id, doc) select e->>''id'', e from jsonb_array_elements($1) e on conflict (id) do update set doc = excluded.doc', v11->>col)
      using arr;
  end loop;
  return res;
end $$;

-- ---------------------------------------------------------------- my_snapshot wrapper: schema v11 (RLS decides every row)
-- Pick-up changes from 30 days back (and every later one); planned lessons of the last 8 weeks and later.
alter function public.my_snapshot() set schema app;
alter function app.my_snapshot() rename to my_snapshot_0016;
create function public.my_snapshot() returns jsonb language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  r jsonb := app.my_snapshot_0016();
begin
  if r->>'status' <> 'active' then return r; end if;
  return r || jsonb_build_object(
    'schemaVersion', 11,
    'pickupChanges', coalesce((select jsonb_agg(doc order by date, id) from public.pickup_changes where date >= (app.ist_today() - 30)::text), '[]'::jsonb),
    'lessonPlans', coalesce((select jsonb_agg(doc order by week, id) from public.lesson_plans where week >= (app.ist_today() - 56)::text), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- audit log: pick-up changes and the planner are the principal's
-- (0016's policy, plus 'pickupChange' and 'lessonPlan': the accountant reads neither table)
drop policy read_scoped on public.audit_log;
create policy read_scoped on public.audit_log for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then entity is distinct from 'appUser' and entity is distinct from 'staffLeave' and entity is distinct from 'leaveAdjustment'
      and entity is distinct from 'staffDocument' and entity is distinct from 'medication' and entity is distinct from 'incident'
      and entity is distinct from 'scheduledNotice' and entity is distinct from 'contactRequest'
      and entity is distinct from 'pickupChange' and entity is distinct from 'lessonPlan'
    else false end);

-- ---------------------------------------------------------------- privacy notice v6 (Phase 7A)
-- Must equal CONSENT_VERSION (src/domain/commands.js) and PRIVACY_VERSION (src/ui/privacy.js). Every parent accepts v6
-- before their children's data shows again (RLS evaluates consent at this version). The photo consent flags are kept by
-- triggers on consents and guardians only, so they are recomputed here against v6 (0006: a version change must refresh
-- every flag).
create or replace function app.consent_version() returns text language sql immutable set search_path = pg_catalog as $$ select 'v6'::text $$;
select app.refresh_photo_consent(array(select id from public.students));

-- ---------------------------------------------------------------- grants
revoke all on public.pickup_changes, public.lesson_plans from anon, authenticated;
grant select on public.pickup_changes, public.lesson_plans to authenticated;
grant all on public.pickup_changes, public.lesson_plans to service_role;
revoke all on function public.my_snapshot(), public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.my_snapshot() to authenticated, service_role;
grant execute on function public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) to service_role;
revoke all on function app.my_snapshot_0016(), app.load_slice_0016(text[], jsonb), app.persist_0016(text, bigint, jsonb) from public, anon;
revoke all on function app.load_slice_0016(text[], jsonb), app.persist_0016(text, bigint, jsonb) from authenticated;
grant execute on function app.my_snapshot_0016() to authenticated, service_role;
grant execute on function app.load_slice_0016(text[], jsonb), app.persist_0016(text, bigint, jsonb) to service_role;
