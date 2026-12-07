-- Staff leave (schema v6; forward-only: 0001–0011 are never edited). Policies call their helpers inside a scalar
-- sub-select, `(select app.my_role())` (0010; pgTAP checks every policy).
--   * leave_types (collection leaveTypes): the kinds of leave the principal sets, with a yearly allowance. Every staff
--     member reads them; parents nothing.
--   * staff_leave_requests (staffLeaveRequests): a staff member's leave, applied for and sanctioned by a principal.
--     The principal reads every row; any other staff member only their own. Teachers and drivers never read a
--     colleague's leave; parents read nothing.
--   * leave_adjustments (leaveAdjustments): opening balances and corrections; read like the requests.
--   * staff_leave_days: the dates and type (never the reason or the notes) of every request, kept by a trigger. The
--     accountant reads the approved ones (payroll); the snapshot adds them to the accountant's staffLeaveRequests with
--     reason, decisionNote and cancelReason null.
--   * audit_log: staff-leave decisions and corrections (entities staffLeave, leaveAdjustment) are the principal's.
-- Writes only through the command function (persist, service role). Nothing here is deleted by retention: staff leave
-- records are kept (owner decision pending); persist therefore accepts no deletes for these collections.
-- persist / load_slice / my_snapshot of 0011 move to schema app and are wrapped here (the 0004–0011 pattern).

-- ---------------------------------------------------------------- tables
create table public.leave_types (
  id text primary key, doc jsonb not null
);
create table public.staff_leave_requests (
  id text primary key, doc jsonb not null,
  staff_id text generated always as (doc->>'staffId') stored not null,
  from_date text generated always as (doc->>'fromDate') stored not null,
  to_date text generated always as (doc->>'toDate') stored not null,
  status text generated always as (doc->>'status') stored check (status in ('pending', 'approved', 'rejected', 'cancelled'))
);
create index staff_leave_requests_staff on public.staff_leave_requests (staff_id, from_date);
create table public.leave_adjustments (
  id text primary key, doc jsonb not null,
  staff_id text generated always as (doc->>'staffId') stored not null
);
create index leave_adjustments_staff on public.leave_adjustments (staff_id);

create table public.staff_leave_days (
  id text primary key references public.staff_leave_requests (id) on delete cascade,
  staff_id text not null,
  status text not null,
  doc jsonb not null
);
create function app.staff_leave_days_sync() returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  insert into public.staff_leave_days (id, staff_id, status, doc) values (new.id, new.staff_id, new.status,
    jsonb_build_object('id', new.id, 'staffId', new.staff_id, 'typeId', new.doc->'typeId', 'academicYearId', new.doc->'academicYearId',
      'fromDate', new.from_date, 'toDate', new.to_date, 'halfDay', new.doc->'halfDay', 'days', new.doc->'days', 'status', new.status,
      'reason', null, 'decisionNote', null, 'cancelReason', null))
  on conflict (id) do update set staff_id = excluded.staff_id, status = excluded.status, doc = excluded.doc;
  return null;
end $$;
create trigger staff_leave_days_sync after insert or update on public.staff_leave_requests for each row execute function app.staff_leave_days_sync();

alter table public.leave_types enable row level security;
alter table public.leave_types force row level security;
alter table public.staff_leave_requests enable row level security;
alter table public.staff_leave_requests force row level security;
alter table public.leave_adjustments enable row level security;
alter table public.leave_adjustments force row level security;
alter table public.staff_leave_days enable row level security;
alter table public.staff_leave_days force row level security;

create policy read_scoped on public.leave_types for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true when 'teacher' then true when 'accountant' then true when 'driver' then true
    else false end);
create policy read_scoped on public.staff_leave_requests for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then staff_id = (select app.my_staff_id())
    when 'accountant' then staff_id = (select app.my_staff_id())
    when 'driver' then staff_id = (select app.my_staff_id())
    else false end);
create policy read_scoped on public.leave_adjustments for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then staff_id = (select app.my_staff_id())
    when 'accountant' then staff_id = (select app.my_staff_id())
    when 'driver' then staff_id = (select app.my_staff_id())
    else false end);
create policy read_scoped on public.staff_leave_days for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then status = 'approved'
    else false end);

-- ---------------------------------------------------------------- load_slice wrapper: the staff-leave collections (small: loaded whole)
alter function public.load_slice(text[], jsonb) set schema app;
alter function app.load_slice(text[], jsonb) rename to load_slice_0011;
create function public.load_slice(p_collections text[], p_hints jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  v6 constant jsonb := '{"leaveTypes":"leave_types","staffLeaveRequests":"staff_leave_requests","leaveAdjustments":"leave_adjustments"}';
  r jsonb := app.load_slice_0011(array(select c from unnest(p_collections) c where not v6 ? c), p_hints);
  c text;
  v jsonb;
begin
  foreach c in array p_collections loop
    continue when not v6 ? c;
    execute format('select jsonb_agg(doc order by id) from public.%I', v6->>c) into v;
    r := jsonb_set(r, array['db', c], coalesce(v, '[]'::jsonb));
  end loop;
  return jsonb_set(r, '{db,schemaVersion}', '6'::jsonb);
end $$;

-- ---------------------------------------------------------------- persist wrapper: staff-leave upserts (no deletes)
alter function public.persist(text, bigint, jsonb) set schema app;
alter function app.persist(text, bigint, jsonb) rename to persist_0011;
create function public.persist(p_rev_key text, p_expected bigint, p_changes jsonb) returns bigint
language plpgsql volatile security invoker set search_path = public, app, pg_temp as $$
declare
  v6 constant jsonb := '{"leaveTypes":"leave_types","staffLeaveRequests":"staff_leave_requests","leaveAdjustments":"leave_adjustments"}';
  inner_changes jsonb := p_changes;
  col text;
  arr jsonb;
  res bigint;
begin
  -- the earlier persist first: revision locks and checks, the caller check, request id, every older collection, audit;
  -- a delete of a staff-leave collection is passed on, so it is refused there like any delete outside the allow-list
  if p_changes ? 'upserts' then
    inner_changes := jsonb_set(inner_changes, '{upserts}', (p_changes->'upserts') - array(select jsonb_object_keys(v6)));
  end if;
  res := app.persist_0011(p_rev_key, p_expected, inner_changes);
  -- leave types before the requests that name them
  for col in select k from unnest(array['leaveTypes', 'staffLeaveRequests', 'leaveAdjustments']) k loop
    arr := p_changes->'upserts'->col;
    continue when arr is null or jsonb_typeof(arr) <> 'array';
    execute format('insert into public.%I (id, doc) select e->>''id'', e from jsonb_array_elements($1) e on conflict (id) do update set doc = excluded.doc', v6->>col)
      using arr;
  end loop;
  return res;
end $$;

-- ---------------------------------------------------------------- my_snapshot wrapper: schema v6 collections (RLS decides every row)
alter function public.my_snapshot() set schema app;
alter function app.my_snapshot() rename to my_snapshot_0011;
create function public.my_snapshot() returns jsonb language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  r jsonb := app.my_snapshot_0011();
begin
  if r->>'status' <> 'active' then return r; end if;
  r := r || jsonb_build_object(
    'schemaVersion', 6,
    'leaveTypes', coalesce((select jsonb_agg(doc order by id) from public.leave_types), '[]'::jsonb),
    'staffLeaveRequests', coalesce((select jsonb_agg(doc order by from_date, id) from public.staff_leave_requests), '[]'::jsonb),
    'leaveAdjustments', coalesce((select jsonb_agg(doc order by id) from public.leave_adjustments), '[]'::jsonb));
  -- the accountant: colleagues' approved leave, dates and type only (no reason, no notes)
  if r->'me'->>'role' = 'accountant' then
    r := jsonb_set(r, '{staffLeaveRequests}', (r->'staffLeaveRequests') || coalesce((select jsonb_agg(d.doc order by d.doc->>'fromDate', d.id)
      from public.staff_leave_days d where d.staff_id <> (select app.my_staff_id())), '[]'::jsonb));
  end if;
  return r;
end $$;

-- ---------------------------------------------------------------- audit log: staff-leave rows are the principal's
-- A decision, cancellation or balance correction would show the accountant a rejected or cancelled leave; the
-- accountant reads approved dates through staff_leave_days instead. (0008's policy, plus the two staff-leave entities.)
drop policy read_scoped on public.audit_log;
create policy read_scoped on public.audit_log for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then entity is distinct from 'appUser' and entity is distinct from 'staffLeave' and entity is distinct from 'leaveAdjustment'
    else false end);

-- ---------------------------------------------------------------- grants
revoke all on public.leave_types, public.staff_leave_requests, public.leave_adjustments, public.staff_leave_days from anon, authenticated;
grant select on public.leave_types, public.staff_leave_requests, public.leave_adjustments, public.staff_leave_days to authenticated;
grant all on public.leave_types, public.staff_leave_requests, public.leave_adjustments, public.staff_leave_days to service_role;
revoke all on function app.staff_leave_days_sync() from public, anon, authenticated;
grant execute on function app.staff_leave_days_sync() to service_role;
revoke all on function public.my_snapshot(), public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.my_snapshot() to authenticated, service_role;
grant execute on function public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) to service_role;
revoke all on function app.my_snapshot_0011(), app.load_slice_0011(text[], jsonb), app.persist_0011(text, bigint, jsonb) from public, anon;
revoke all on function app.load_slice_0011(text[], jsonb), app.persist_0011(text, bigint, jsonb) from authenticated;
grant execute on function app.my_snapshot_0011() to authenticated, service_role;
grant execute on function app.load_slice_0011(text[], jsonb), app.persist_0011(text, bigint, jsonb) to service_role;
