-- Batch 2 (schema v7; forward-only: 0001–0012 are never edited). Policies call their helpers inside a scalar
-- sub-select, `(select app.my_role())` (0010; pgTAP checks every policy).
--   * med_authorisations (collection medAuthorisations): a medicine a parent authorised the school to give their child.
--   * med_doses (medDoses): each dose staff recorded as given or not given.
--     Both read like the diary and the health alerts: the principal all; a teacher the children of their programmes; a
--     parent their own children with live app_account consent (app.my_student_ids); the accountant and drivers nothing.
--     Retention deletes the rows of a child who left, under the attendance period (src/domain/retention.js): persist's
--     delete allow-list gains these two tables.
--   * staff_documents (staffDocuments): a staff member's certificates and checks, with only the last 4 characters of a
--     reference (a CHECK refuses more). The principal reads every row; any other staff member their own; parents nothing.
--     Kept (staff data): persist accepts no deletes for it.
--   * urgent notices need no table: notices.doc.urgent, and receipt.doc.calledAt / calledBy.
--   * audit_log: entities staffDocument and medication are the principal's (0012's policy, plus the two).
--   * privacy notice v4: app.consent_version() and every photo consent flag.
-- persist / load_slice / my_snapshot of 0012 move to schema app and are wrapped here (the 0004–0012 pattern).

-- ---------------------------------------------------------------- tables
create table public.med_authorisations (
  id text primary key, doc jsonb not null,
  student_id text generated always as (doc->>'studentId') stored not null,
  status text generated always as (doc->>'status') stored check (status in ('active', 'stopped'))
);
create index med_authorisations_student on public.med_authorisations (student_id);
create table public.med_doses (
  id text primary key, doc jsonb not null,
  student_id text generated always as (doc->>'studentId') stored not null,
  auth_id text generated always as (doc->>'authId') stored not null,
  date text generated always as (doc->>'date') stored not null
);
create index med_doses_student_date on public.med_doses (student_id, date);
create table public.staff_documents (
  id text primary key, doc jsonb not null,
  staff_id text generated always as (doc->>'staffId') stored not null,
  status text generated always as (doc->>'status') stored check (status in ('active', 'removed')),
  -- never the whole reference number: at most its last 4 characters
  check (char_length(coalesce(doc->>'refLast4', '')) <= 4)
);
create index staff_documents_staff on public.staff_documents (staff_id);

alter table public.med_authorisations enable row level security;
alter table public.med_authorisations force row level security;
alter table public.med_doses enable row level security;
alter table public.med_doses force row level security;
alter table public.staff_documents enable row level security;
alter table public.staff_documents force row level security;

create policy read_scoped on public.med_authorisations for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then exists (select 1 from public.students s where s.id = student_id and s.program_id = any ((select app.my_program_ids())::text[]))
    when 'parent' then student_id = any ((select app.my_student_ids())::text[])
    else false end);
create policy read_scoped on public.med_doses for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then exists (select 1 from public.students s where s.id = student_id and s.program_id = any ((select app.my_program_ids())::text[]))
    when 'parent' then student_id = any ((select app.my_student_ids())::text[])
    else false end);
create policy read_scoped on public.staff_documents for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then staff_id = (select app.my_staff_id())
    when 'accountant' then staff_id = (select app.my_staff_id())
    when 'driver' then staff_id = (select app.my_staff_id())
    else false end);

-- ---------------------------------------------------------------- load_slice wrapper: the v7 collections (small: loaded whole)
alter function public.load_slice(text[], jsonb) set schema app;
alter function app.load_slice(text[], jsonb) rename to load_slice_0012;
create function public.load_slice(p_collections text[], p_hints jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  v7 constant jsonb := '{"medAuthorisations":"med_authorisations","medDoses":"med_doses","staffDocuments":"staff_documents"}';
  r jsonb := app.load_slice_0012(array(select c from unnest(p_collections) c where not v7 ? c), p_hints);
  c text;
  v jsonb;
begin
  foreach c in array p_collections loop
    continue when not v7 ? c;
    execute format('select jsonb_agg(doc order by id) from public.%I', v7->>c) into v;
    r := jsonb_set(r, array['db', c], coalesce(v, '[]'::jsonb));
  end loop;
  return jsonb_set(r, '{db,schemaVersion}', '7'::jsonb);
end $$;

-- ---------------------------------------------------------------- persist wrapper: v7 upserts; retention deletes of medicines
alter function public.persist(text, bigint, jsonb) set schema app;
alter function app.persist(text, bigint, jsonb) rename to persist_0012;
create function public.persist(p_rev_key text, p_expected bigint, p_changes jsonb) returns bigint
language plpgsql volatile security invoker set search_path = public, app, pg_temp as $$
declare
  v7 constant jsonb := '{"medAuthorisations":"med_authorisations","medDoses":"med_doses","staffDocuments":"staff_documents"}';
  deletable constant jsonb := '{"medAuthorisations":"med_authorisations","medDoses":"med_doses"}';
  inner_changes jsonb := p_changes;
  col text;
  arr jsonb;
  res bigint;
begin
  -- the earlier persist first: revision locks and checks, the caller check, request id, every older collection, audit;
  -- a delete of staffDocuments is passed on, so it is refused there like any delete outside the allow-list
  if p_changes ? 'upserts' then
    inner_changes := jsonb_set(inner_changes, '{upserts}', (p_changes->'upserts') - array(select jsonb_object_keys(v7)));
  end if;
  if p_changes ? 'deletes' then
    inner_changes := jsonb_set(inner_changes, '{deletes}', (p_changes->'deletes') - array(select jsonb_object_keys(deletable)));
  end if;
  res := app.persist_0012(p_rev_key, p_expected, inner_changes);
  -- authorisations before the doses that name them
  for col in select k from unnest(array['medAuthorisations', 'medDoses', 'staffDocuments']) k loop
    arr := p_changes->'upserts'->col;
    continue when arr is null or jsonb_typeof(arr) <> 'array';
    execute format('insert into public.%I (id, doc) select e->>''id'', e from jsonb_array_elements($1) e on conflict (id) do update set doc = excluded.doc', v7->>col)
      using arr;
  end loop;
  -- doses before their authorisations
  for col in select k from unnest(array['medDoses', 'medAuthorisations']) k loop
    arr := p_changes->'deletes'->col;
    continue when arr is null or jsonb_typeof(arr) <> 'array';
    execute format('delete from public.%I where id = any(array(select jsonb_array_elements_text($1)))', deletable->>col) using arr;
  end loop;
  return res;
end $$;

-- ---------------------------------------------------------------- my_snapshot wrapper: schema v7 collections (RLS decides every row)
alter function public.my_snapshot() set schema app;
alter function app.my_snapshot() rename to my_snapshot_0012;
create function public.my_snapshot() returns jsonb language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  r jsonb := app.my_snapshot_0012();
begin
  if r->>'status' <> 'active' then return r; end if;
  return r || jsonb_build_object(
    'schemaVersion', 7,
    'medAuthorisations', coalesce((select jsonb_agg(doc order by id) from public.med_authorisations), '[]'::jsonb),
    'medDoses', coalesce((select jsonb_agg(doc order by date, id) from public.med_doses), '[]'::jsonb),
    'staffDocuments', coalesce((select jsonb_agg(doc order by id) from public.staff_documents), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- audit log: staff documents and medicines are the principal's
-- (0012's policy, plus the two batch-2 entities: staff data and a child's health)
drop policy read_scoped on public.audit_log;
create policy read_scoped on public.audit_log for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then entity is distinct from 'appUser' and entity is distinct from 'staffLeave' and entity is distinct from 'leaveAdjustment'
      and entity is distinct from 'staffDocument' and entity is distinct from 'medication'
    else false end);

-- ---------------------------------------------------------------- privacy notice v4 (batch 2)
-- Must equal CONSENT_VERSION (src/domain/commands.js) and PRIVACY_VERSION (src/ui/privacy.js). Every parent accepts v4
-- before their children's data shows again (RLS evaluates consent at this version). The photo consent flags are kept by
-- triggers on consents and guardians only, so they are recomputed here against v4 (0006: a version change must refresh
-- every flag): until a guardian accepts v4 with photos, that child's photos are hidden and the nightly sweep deletes them.
create or replace function app.consent_version() returns text language sql immutable set search_path = pg_catalog as $$ select 'v4'::text $$;
select app.refresh_photo_consent(array(select id from public.students));

-- ---------------------------------------------------------------- grants
revoke all on public.med_authorisations, public.med_doses, public.staff_documents from anon, authenticated;
grant select on public.med_authorisations, public.med_doses, public.staff_documents to authenticated;
grant all on public.med_authorisations, public.med_doses, public.staff_documents to service_role;
revoke all on function public.my_snapshot(), public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.my_snapshot() to authenticated, service_role;
grant execute on function public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) to service_role;
revoke all on function app.my_snapshot_0012(), app.load_slice_0012(text[], jsonb), app.persist_0012(text, bigint, jsonb) from public, anon;
revoke all on function app.load_slice_0012(text[], jsonb), app.persist_0012(text, bigint, jsonb) from authenticated;
grant execute on function app.my_snapshot_0012() to authenticated, service_role;
grant execute on function app.load_slice_0012(text[], jsonb), app.persist_0012(text, bigint, jsonb) to service_role;
