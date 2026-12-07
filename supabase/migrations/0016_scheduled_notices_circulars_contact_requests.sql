-- Phase 6B (schema v10; forward-only: 0001–0015 are never edited). Policies call their helpers inside a scalar sub-select,
-- `(select app.my_role())` (0010; pgTAP checks every policy).
--   * security fix: the accountant no longer reads public.staff_attendance (0015 let them read whole rows: correction
--     notes, history, who marked). They need the monthly COUNTS only: staff_attendance_days (trigger-kept, like 0012's
--     staff_leave_days) holds staff, date and status, nothing else; my_snapshot gives the accountant those rows as their
--     staffAttendance.
--   * scheduled notices (notices.doc.sendAt / sentAt / cancelledAt): a draft (sendAt set, sentAt null) has no receipts and is
--     readable only by its author and principals — the notices, notice_students and notice_files policies below. The 15-minute
--     cron-trips job now also runs the cron-daily step noticesDue (notices.sendDue sends each due draft once).
--   * staff circulars (audience {scope:'staff', roles?}): notice_staff_receipts, one per staff member it reached (id
--     `nsr-<noticeId>-<staffId>`). Staff read a circular through their own receipt; the principal reads all; parents never
--     (a family reads notices through notice_receipts only, and a circular has none). Kept: persist accepts no deletes.
--   * contact_requests (contactRequests): a parent's request to change their own phone, alternate phone or postal address.
--     The parent reads their own, the principal all, nobody else. One open request per guardian (unique index). Deleted by
--     retention 90 days after the decision and by guardian erasure (persist's delete allow-list).
--   * audit_log: entities scheduledNotice (a draft's existence) and contactRequest are the principal's.
-- persist / load_slice / my_snapshot of 0015 move to schema app and are wrapped here (the 0004–0015 pattern).

-- ---------------------------------------------------------------- staff attendance: the accountant's reduced rows
create table public.staff_attendance_days (
  id text primary key references public.staff_attendance (id) on delete cascade,
  staff_id text not null,
  date text not null,
  status text not null,
  doc jsonb not null
);
create index staff_attendance_days_staff_date on public.staff_attendance_days (staff_id, date);
create function app.staff_attendance_days_sync() returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  insert into public.staff_attendance_days (id, staff_id, date, status, doc) values (new.id, new.staff_id, new.date, new.status,
    jsonb_build_object('id', new.id, 'staffId', new.staff_id, 'date', new.date, 'status', new.status))
  on conflict (id) do update set staff_id = excluded.staff_id, date = excluded.date, status = excluded.status, doc = excluded.doc;
  return null;
end $$;
create trigger staff_attendance_days_sync after insert or update on public.staff_attendance for each row execute function app.staff_attendance_days_sync();
insert into public.staff_attendance_days (id, staff_id, date, status, doc)
  select id, staff_id, date, status, jsonb_build_object('id', id, 'staffId', staff_id, 'date', date, 'status', status) from public.staff_attendance;
alter table public.staff_attendance_days enable row level security;
alter table public.staff_attendance_days force row level security;
create policy read_scoped on public.staff_attendance_days for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then true
    else false end);
drop policy read_scoped on public.staff_attendance;
create policy read_scoped on public.staff_attendance for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then staff_id = (select app.my_staff_id())
    when 'driver' then staff_id = (select app.my_staff_id())
    else false end);

-- ---------------------------------------------------------------- staff circulars
create table public.notice_staff_receipts (
  id text primary key, doc jsonb not null,
  notice_id text generated always as (doc->>'noticeId') stored not null references public.notices (id),
  staff_id text generated always as (doc->>'staffId') stored not null,
  check (id = 'nsr-' || notice_id || '-' || staff_id)
);
create index notice_staff_receipts_staff on public.notice_staff_receipts (staff_id);
create index notice_staff_receipts_notice on public.notice_staff_receipts (notice_id);
alter table public.notice_staff_receipts enable row level security;
alter table public.notice_staff_receipts force row level security;
create policy read_scoped on public.notice_staff_receipts for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'teacher' then staff_id = (select app.my_staff_id())
    when 'accountant' then staff_id = (select app.my_staff_id())
    when 'driver' then staff_id = (select app.my_staff_id())
    else false end);

-- ---------------------------------------------------------------- notices: drafts and circulars
-- A draft (sendAt set, sentAt null) only for its author and principals; a staff circular only for those it reached (their
-- receipt) and principals; families through their receipts, as before (a draft or a circular has none).
drop policy read_scoped on public.notices;
create policy read_scoped on public.notices for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then (doc->>'sendAt' is null or doc->>'sentAt' is not null)
      and (doc->'audience'->>'scope' is distinct from 'staff'
        or exists (select 1 from public.notice_staff_receipts r where r.notice_id = notices.id and r.staff_id = (select app.my_staff_id())))
    when 'teacher' then doc->>'createdBy' = (select app.my_staff_id())
      or ((doc->>'sendAt' is null or doc->>'sentAt' is not null) and (
        doc->'audience'->>'scope' = 'school'
        or (doc->'audience'->>'scope' = 'program' and (doc->'audience'->'programIds') ?| (select app.my_program_ids()))
        or (doc->'audience'->>'scope' = 'students' and exists (select 1 from public.notice_students ns join public.students s on s.id = ns.student_id
              where ns.notice_id = notices.id and s.program_id = any ((select app.my_program_ids())::text[])))
        or exists (select 1 from public.notice_staff_receipts r where r.notice_id = notices.id and r.staff_id = (select app.my_staff_id()))))
    when 'driver' then exists (select 1 from public.notice_staff_receipts r where r.notice_id = notices.id and r.staff_id = (select app.my_staff_id()))
    when 'parent' then exists (select 1 from public.notice_receipts r where r.notice_id = notices.id and r.guardian_id = (select app.my_guardian_id()))
    else false end);
-- The children a draft names are not shown early either. The notices policy reads notice_students (a teacher's
-- students-scope case), so this policy cannot read notices back (Postgres refuses recursive policies): notice_students
-- carries draft_author instead — the author's staff id while its notice is a draft, null once sent — kept by two
-- triggers (a row written for a notice; a notice changed).
alter table public.notice_students add column draft_author text;
create function app.notice_students_draft() returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  new.draft_author := (select case when n.doc->>'sendAt' is not null and n.doc->>'sentAt' is null then coalesce(n.doc->>'createdBy', '') end
    from public.notices n where n.id = new.notice_id);
  return new;
end $$;
create trigger notice_students_draft before insert or update on public.notice_students for each row execute function app.notice_students_draft();
create function app.notices_draft_sync() returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  a text := case when new.doc->>'sendAt' is not null and new.doc->>'sentAt' is null then coalesce(new.doc->>'createdBy', '') end;
begin
  update public.notice_students set draft_author = a where notice_id = new.id and draft_author is distinct from a;
  return null;
end $$;
create trigger notices_draft_sync after insert or update on public.notices for each row execute function app.notices_draft_sync();
drop policy read_scoped on public.notice_students;
create policy read_scoped on public.notice_students for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then draft_author is null
    when 'teacher' then (draft_author is null or draft_author = (select app.my_staff_id()))
      and exists (select 1 from public.students s where s.id = notice_students.student_id and s.program_id = any ((select app.my_program_ids())::text[]))
    when 'parent' then draft_author is null and student_id = any ((select app.my_student_ids())::text[])
    else false end);
-- attachments: the accountant reads the files of notices they may see (a draft's files are its author's and the principals')
drop policy read_scoped on public.notice_files;
create policy read_scoped on public.notice_files for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then status <> 'staged' and (notice_id is null or exists (select 1 from public.notices n where n.id = notice_files.notice_id))
    when 'teacher' then (status = 'staged' and uploaded_by = (select app.my_staff_id()))
      or (status = 'attached' and exists (select 1 from public.notices n where n.id = notice_files.notice_id))
    when 'parent' then status = 'attached' and exists (select 1 from public.notices n where n.id = notice_files.notice_id and n.doc->>'withdrawnAt' is null)
    else false end);

-- ---------------------------------------------------------------- contact-detail requests
create table public.contact_requests (
  id text primary key, doc jsonb not null,
  guardian_id text generated always as (doc->>'guardianId') stored not null,
  status text generated always as (doc->>'status') stored not null check (status in ('open', 'approved', 'declined')),
  -- never the sign-in email, never anything but the three contact fields
  check (jsonb_typeof(doc->'changes') = 'object' and (doc->'changes') - array['phone', 'altPhone', 'address'] = '{}'::jsonb)
);
create unique index contact_requests_one_open on public.contact_requests (guardian_id) where status = 'open';
alter table public.contact_requests enable row level security;
alter table public.contact_requests force row level security;
create policy read_scoped on public.contact_requests for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'parent' then guardian_id = (select app.my_guardian_id())
    else false end);

-- ---------------------------------------------------------------- load_slice wrapper: the v10 collections (small: loaded whole)
alter function public.load_slice(text[], jsonb) set schema app;
alter function app.load_slice(text[], jsonb) rename to load_slice_0015;
create function public.load_slice(p_collections text[], p_hints jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  v10 constant jsonb := '{"noticeStaffReceipts":"notice_staff_receipts","contactRequests":"contact_requests"}';
  r jsonb := app.load_slice_0015(array(select c from unnest(p_collections) c where not v10 ? c), p_hints);
  c text;
  v jsonb;
begin
  foreach c in array p_collections loop
    continue when not v10 ? c;
    execute format('select jsonb_agg(doc order by id) from public.%I', v10->>c) into v;
    r := jsonb_set(r, array['db', c], coalesce(v, '[]'::jsonb));
  end loop;
  return jsonb_set(r, '{db,schemaVersion}', '10'::jsonb);
end $$;

-- ---------------------------------------------------------------- persist wrapper: v10 upserts; retention/erasure deletes of contact requests
alter function public.persist(text, bigint, jsonb) set schema app;
alter function app.persist(text, bigint, jsonb) rename to persist_0015;
create function public.persist(p_rev_key text, p_expected bigint, p_changes jsonb) returns bigint
language plpgsql volatile security invoker set search_path = public, app, pg_temp as $$
declare
  v10 constant jsonb := '{"noticeStaffReceipts":"notice_staff_receipts","contactRequests":"contact_requests"}';
  deletable constant jsonb := '{"contactRequests":"contact_requests"}';
  inner_changes jsonb := p_changes;
  col text;
  arr jsonb;
  res bigint;
begin
  -- the earlier persist first: revision locks and checks, the caller check, request id, every older collection (notices
  -- before their staff receipts), audit; a delete of notice_staff_receipts is passed on and refused there
  if p_changes ? 'upserts' then
    inner_changes := jsonb_set(inner_changes, '{upserts}', (p_changes->'upserts') - array(select jsonb_object_keys(v10)));
  end if;
  if p_changes ? 'deletes' then
    inner_changes := jsonb_set(inner_changes, '{deletes}', (p_changes->'deletes') - array(select jsonb_object_keys(deletable)));
  end if;
  res := app.persist_0015(p_rev_key, p_expected, inner_changes);
  -- deletes before upserts: an erased guardian's request goes before anything new (one open request per guardian)
  arr := p_changes->'deletes'->'contactRequests';
  if arr is not null and jsonb_typeof(arr) = 'array' then
    delete from public.contact_requests where id = any(array(select jsonb_array_elements_text(arr)));
  end if;
  for col in select k from unnest(array['noticeStaffReceipts', 'contactRequests']) k loop
    arr := p_changes->'upserts'->col;
    continue when arr is null or jsonb_typeof(arr) <> 'array';
    execute format('insert into public.%I (id, doc) select e->>''id'', e from jsonb_array_elements($1) e on conflict (id) do update set doc = excluded.doc', v10->>col)
      using arr;
  end loop;
  return res;
end $$;

-- ---------------------------------------------------------------- my_snapshot wrapper: schema v10 (RLS decides every row)
alter function public.my_snapshot() set schema app;
alter function app.my_snapshot() rename to my_snapshot_0015;
create function public.my_snapshot() returns jsonb language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  r jsonb := app.my_snapshot_0015();
begin
  if r->>'status' <> 'active' then return r; end if;
  r := r || jsonb_build_object(
    'schemaVersion', 10,
    'noticeStaffReceipts', coalesce((select jsonb_agg(doc order by id) from public.notice_staff_receipts), '[]'::jsonb),
    'contactRequests', coalesce((select jsonb_agg(doc order by id) from public.contact_requests), '[]'::jsonb));
  -- the accountant: every staff member's days as date and status only (the monthly counts); never a note or history
  if r->'me'->>'role' = 'accountant' then
    r := r || jsonb_build_object('staffAttendance', coalesce((select jsonb_agg(d.doc order by d.id) from public.staff_attendance_days d), '[]'::jsonb));
  end if;
  return r;
end $$;

-- ---------------------------------------------------------------- audit log: drafts and contact requests are the principal's
-- (0015's policy, plus 'scheduledNotice' — a draft's existence — and 'contactRequest')
drop policy read_scoped on public.audit_log;
create policy read_scoped on public.audit_log for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then entity is distinct from 'appUser' and entity is distinct from 'staffLeave' and entity is distinct from 'leaveAdjustment'
      and entity is distinct from 'staffDocument' and entity is distinct from 'medication' and entity is distinct from 'incident'
      and entity is distinct from 'scheduledNotice' and entity is distinct from 'contactRequest'
    else false end);

-- ---------------------------------------------------------------- cron-trips: scheduled notices every 15 minutes
-- cron.schedule with an existing job name replaces that job's command (0007's pattern); trips and photosCleanup unchanged.
select cron.schedule(
  'cron-trips',
  '*/15 * * * *',
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'functions_url') || '/cron-daily',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Cron-Secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{"steps":["trips","photosCleanup","noticesDue"]}'::jsonb,
    timeout_milliseconds := 60000
  )
  $job$
);

-- ---------------------------------------------------------------- grants
revoke all on public.staff_attendance_days, public.notice_staff_receipts, public.contact_requests from anon, authenticated;
grant select on public.staff_attendance_days, public.notice_staff_receipts, public.contact_requests to authenticated;
grant all on public.staff_attendance_days, public.notice_staff_receipts, public.contact_requests to service_role;
revoke all on function app.staff_attendance_days_sync(), app.notice_students_draft(), app.notices_draft_sync() from public, anon, authenticated;
grant execute on function app.staff_attendance_days_sync(), app.notice_students_draft(), app.notices_draft_sync() to service_role;
revoke all on function public.my_snapshot(), public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.my_snapshot() to authenticated, service_role;
grant execute on function public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) to service_role;
revoke all on function app.my_snapshot_0015(), app.load_slice_0015(text[], jsonb), app.persist_0015(text, bigint, jsonb) from public, anon;
revoke all on function app.load_slice_0015(text[], jsonb), app.persist_0015(text, bigint, jsonb) from authenticated;
grant execute on function app.my_snapshot_0015() to authenticated, service_role;
grant execute on function app.load_slice_0015(text[], jsonb), app.persist_0015(text, bigint, jsonb) to service_role;
