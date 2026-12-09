-- pgTAP: access model, RLS matrix and ledger guards. Run: supabase db reset && supabase test db
-- Uses the generated seed (fake data): grd-01 = parent-siblings (stu-01 Primary A on route-1, stu-02 Primary B),
-- grd-02 = parent-bus (stu-03 Toddler on route-1, stu-04 Primary A), grd-05 (stu-09 on route-2).
-- Migration 0003 (audit fixes) is covered from "audit fixes" below: auth confirmation, per-child consent, child trip
-- events, notice/calendar scoping, cross-slice revision guards, request ids, reminder claims, order slots.
-- Migration 0005 (Phase 3 learning) from "phase 3" below: observations/photos/progress/reports RLS, consents for
-- teachers, the private photo bucket, persist's delete allow-list, the v2 snapshot, the realtime publication.
-- Migration 0006 (Phase 3 audit fixes): teachers read no consent rows (C2); a parent sees a photo only while photo
-- consent holds for the child across every app-using guardian (C3, photo_consent_flags kept by triggers).
-- Migration 0008 (administration) from "administration" below: blocked accounts, two-step (aal2) for the principal and the
-- accountant, the policy row, the authenticator mirror, sign-in events, end_sessions, the data-rights desk.
-- The definer list is exactly the auth trigger and public.end_sessions. The permission matrix is permissions.test.sql.
-- Migration 0009 (care) from "care" below: absences, pick-up people and pick-ups read like the diary; persist upserts and
-- retention deletes them; the pick-up id names the child and the day.
-- Migration 0010 (annual Progress Report) from "v5 evaluations" below: evaluations read like termly reports, signatures the
-- principal and their owner only, the private signatures bucket, persist (one current signature per person, never deleted;
-- retention deletes evaluations), the evalAttendance hint of load_slice, the v5 snapshot.
-- Migration 0011 (wave 2) from "wave 2" below: health alerts kept out of the student document, the driver's absence dates and
-- pick-up people, teachers' trips without positions, a closed staff record closing the sign-in, the multi-row load hints.
-- Migrations 0012–0020 (staff leave, batch 2, Phase 4, Phase 5, Phase 6B, Phase 7A, Phase 8A, Phase 9, Phase 10) each have their own section near the end.
-- Impersonation: set local role + request.jwt.claims, exactly what PostgREST does for a signed-in user.
begin;
create extension if not exists pgtap with schema extensions;
select plan(603);

-- ---------------------------------------------------------------- helpers (rolled back with the test)
create schema tests;
create function tests.readable_relations() returns text[] language plpgsql as $$
declare t text; ok text[] := '{}';
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p') order by 1 loop
    begin
      execute format('select 1 from public.%I limit 1', t);
      ok := ok || t;
    exception when insufficient_privilege then null;
    end;
  end loop;
  return ok;
end $$;
create function tests.as_user(uid text) returns void language sql as $$
  select set_config('role', 'authenticated', true), set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
$$;
grant usage on schema tests to anon, authenticated, service_role;
grant execute on all functions in schema tests to anon, authenticated, service_role;

-- a parent on route 2 (other route) with live-bus consent, made for this test only
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-0000000000aa', 'authenticated', 'authenticated', 'route2-parent@example.com', '', now(), now());
insert into public.app_users (user_id, role, guardian_id, status) values ('00000000-0000-4000-8000-0000000000aa', 'parent', 'grd-05', 'active');
insert into public.consents (id, doc) values ('cns-test-r2', jsonb_build_object('id', 'cns-test-r2', 'guardianId', 'grd-05', 'studentId', 'stu-09', 'purpose', 'bus_live', 'version', app.consent_version(), 'withdrawnAt', null));
insert into public.consents (id, doc) values ('cns-test-r2a', jsonb_build_object('id', 'cns-test-r2a', 'guardianId', 'grd-05', 'studentId', 'stu-09', 'purpose', 'app_account', 'version', app.consent_version(), 'withdrawnAt', null));

-- ---------------------------------------------------------------- anon
set local role anon;
select is(tests.readable_relations(), '{}'::text[], 'anon_denied_every_table');
select throws_ok('select public.my_snapshot()', '42501', null, 'anon_cannot_execute_snapshot_or_persist: my_snapshot');
select throws_ok($$select public.persist('x', 0, '{}'::jsonb)$$, '42501', null, 'anon_cannot_execute_snapshot_or_persist: persist');
select throws_ok($$select public.load_slice('{students}'::text[], '{}'::jsonb)$$, '42501', null, 'anon_cannot_execute_snapshot_or_persist: load_slice');
reset role;

-- signed-in users cannot reach the server-only functions either
select tests.as_user('00000000-0000-4000-8000-000000000001');
select throws_ok($$select public.persist('x', 0, '{}'::jsonb)$$, '42501', null, 'anon_cannot_execute_snapshot_or_persist: authenticated cannot persist');
select throws_ok($$select public.load_slice('{students}'::text[], '{}'::jsonb)$$, '42501', null, 'anon_cannot_execute_snapshot_or_persist: authenticated cannot load_slice');
select throws_ok($$insert into public.invoices (id, doc) values ('x', '{"number":"INV/26-27/9999"}')$$, '42501', null, 'authenticated cannot write ledger tables directly');
reset role;

-- ---------------------------------------------------------------- parent (bus child, consent given)
select tests.as_user('00000000-0000-4000-8000-000000000006');
select is((select array_agg(id order by id) from public.students), array['stu-03', 'stu-04'], 'parent_sees_only_own_children_invoices_payments: students');
select is((select array_agg(distinct student_id order by student_id) from public.invoices), array['stu-03', 'stu-04'], 'parent_sees_only_own_children_invoices_payments: invoices');
select ok((select bool_and(student_id in ('stu-03', 'stu-04')) from public.payments) and (select count(*) from public.payments) > 0, 'parent_sees_only_own_children_invoices_payments: payments');
select is((select array_agg(id) from public.guardians), array['grd-02'], 'parent sees only their own guardian row');
select is((select count(*)::int from public.fee_structures), 0, 'parent sees no fee structures');
select ok((select count(*) from public.trip_positions) > 0, 'parent on route 1 with bus_live consent sees the route-1 trip positions');
select is((select jsonb_array_length(public.my_snapshot()->'students')), 2, 'snapshot carries only the two own children');
select ok((select bool_and(e->>'phone' is null) from jsonb_array_elements(public.my_snapshot()->'staff') e), 'snapshot hides staff phones from a parent');
reset role;

-- ---------------------------------------------------------------- parent with siblings, no bus consent
select tests.as_user('00000000-0000-4000-8000-000000000005');
select is((select array_agg(id order by id) from public.students), array['stu-01', 'stu-02'], 'parent_sibling_guardian_sees_both_children');
select is((select count(distinct program_id)::int from public.students), 2, 'parent_sibling_guardian_sees_both_children: two programs');
select is((select count(*)::int from public.trip_positions), 0, 'parent_positions_require_bus_live_consent: none without consent');
select is((select count(*)::int from public.trips), 0, 'parent_positions_require_bus_live_consent: no trips without consent');
reset role;
-- #7 an old-version bus consent for the child, or a current one for a sibling, does not open the bus
insert into public.consents (id, doc) values ('cns-test-g1-old', jsonb_build_object('id', 'cns-test-g1-old', 'guardianId', 'grd-01', 'studentId', 'stu-01', 'purpose', 'bus_live', 'version', 'v0', 'withdrawnAt', null));
insert into public.consents (id, doc) values ('cns-test-g1-sib', jsonb_build_object('id', 'cns-test-g1-sib', 'guardianId', 'grd-01', 'studentId', 'stu-02', 'purpose', 'bus_live', 'version', app.consent_version(), 'withdrawnAt', null));
select tests.as_user('00000000-0000-4000-8000-000000000005');
select is((select count(*)::int from public.trips), 0, 'bus_consent_is_per_child_and_version: old version or sibling consent opens nothing');
reset role;
insert into public.consents (id, doc) values ('cns-test-g1', jsonb_build_object('id', 'cns-test-g1', 'guardianId', 'grd-01', 'studentId', 'stu-01', 'purpose', 'bus_live', 'version', app.consent_version(), 'withdrawnAt', null));
select tests.as_user('00000000-0000-4000-8000-000000000005');
select ok((select count(*) from public.trip_positions) > 0, 'parent_positions_require_bus_live_consent: visible once consent is given');
reset role;
update public.consents set doc = doc || jsonb_build_object('withdrawnAt', '2026-10-02T05:00:00.000Z') where id = 'cns-test-g1';
select tests.as_user('00000000-0000-4000-8000-000000000005');
select is((select count(*)::int from public.trip_positions), 0, 'parent_positions_require_bus_live_consent: withdrawal cuts access immediately');
reset role;

-- ---------------------------------------------------------------- parent on another route
select tests.as_user('00000000-0000-4000-8000-0000000000aa');
select is((select count(*)::int from public.trip_positions), 0, 'parent_other_route_trip_positions_hidden: positions');
select is((select count(*)::int from public.trips), 0, 'parent_other_route_trip_positions_hidden: trips');
select is((select array_agg(id) from public.routes), array['route-2'], 'parent of a route-2 child sees route 2 only');
reset role;

-- ---------------------------------------------------------------- teacher (Primary A)
select tests.as_user('00000000-0000-4000-8000-000000000002');
select ok((select bool_and(program_id = 'prog-primary-a') from public.students) and (select count(*) from public.students) > 0, 'teacher_program_scope_students_threads_no_fees: students');
select ok((select bool_and(program_id = 'prog-primary-a') from public.threads) and (select count(*) from public.threads) > 0, 'teacher_program_scope_students_threads_no_fees: threads');
select is((select count(*)::int from public.invoices) + (select count(*)::int from public.payments) + (select count(*)::int from public.refunds), 0, 'teacher_program_scope_students_threads_no_fees: no fees');
select is((select count(*)::int from public.trip_positions), 0, 'teacher sees no bus positions (wave 2: trips and their children''s marks, never positions)');
reset role;
create temp table expected_teacher_guardians as
  select array_agg(distinct sg.guardian_id order by sg.guardian_id) ids from public.student_guardians sg join public.students s on s.id = sg.student_id where s.program_id = 'prog-primary-a';
grant select on expected_teacher_guardians to authenticated;
select tests.as_user('00000000-0000-4000-8000-000000000002');
select is((select array_agg(id order by id) from public.guardians), (select ids from expected_teacher_guardians), 'teacher_sees_guardians_of_own_students_only');
reset role;

-- ---------------------------------------------------------------- driver (route 1)
select tests.as_user('00000000-0000-4000-8000-000000000004');
select ok((select bool_and(route_id = 'route-1') from public.students) and (select count(*) from public.students) > 0, 'driver_own_route_students_without_health: own route');
select is((select count(*)::int from public.student_health), 0, 'driver_own_route_students_without_health: no health notes');
select is((select count(*)::int from public.invoices) + (select count(*)::int from public.payments), 0, 'driver_no_fees_no_guardians: no fees');
select is((select count(*)::int from public.guardians) + (select count(*)::int from public.student_guardians), 0, 'driver_no_fees_no_guardians: no guardians');
reset role;

-- ---------------------------------------------------------------- accountant, admin
create temp table totals as select (select count(*) from public.invoices) inv, (select count(*) from public.students) stu, (select count(*) from public.guardians) grd, (select count(*) from public.student_health) hl;
grant select on totals to authenticated;
select tests.as_user('00000000-0000-4000-8000-000000000003');
select is((select count(*) from public.invoices), (select inv from totals), 'accountant_all_ledger_no_health: all invoices');
select is((select count(*)::int from public.student_health), 0, 'accountant_all_ledger_no_health: no health notes');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001');
select ok((select count(*) from public.students) = (select stu from totals) and (select count(*) from public.guardians) = (select grd from totals)
  and (select count(*) from public.invoices) = (select inv from totals) and (select count(*) from public.student_health) = (select hl from totals) and (select hl from totals) > 0, 'admin_all');
reset role;

-- ---------------------------------------------------------------- revocation is immediate (role read from app_users per request)
update public.app_users set status = 'revoked' where user_id = '00000000-0000-4000-8000-000000000002';
select tests.as_user('00000000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.students) + (select count(*)::int from public.programs), 0, 'revoked_user_sees_nothing');
select is(public.my_snapshot()->>'status', 'revoked', 'revoked_user_sees_nothing: snapshot says revoked');
reset role;

-- ---------------------------------------------------------------- definer functions, views, audit, ledger uniqueness, rev guard, cron
select is((select array_agg(n.nspname || '.' || p.proname order by 1) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where p.prosecdef and n.nspname in ('public', 'app')), array['app.link_new_auth_user', 'public.end_sessions'], 'no_security_definer_except_auth_trigger');
select is((select array_agg(c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'v' and not coalesce(c.reloptions @> array['security_invoker=true'], false)), null, 'no_views_without_security_invoker');
set local role service_role;
select throws_ok($$update public.audit_log set doc = doc || '{"summary":"x"}'::jsonb$$, '42501', null, 'audit_log_append_only: no update (service role)');
select throws_ok($$delete from public.audit_log$$, '42501', null, 'audit_log_append_only: no delete (service role)');
reset role;
select throws_ok($$insert into public.payments (id, doc) select 'pay-dup', doc || '{"id":"pay-dup"}'::jsonb from public.payments limit 1$$, '23505', null, 'receipt_number_unique');
select is(public.persist('pgtap-slice', 0, '{}'::jsonb), 1::bigint, 'persist accepts the current rev');
select throws_ok($$select public.persist('pgtap-slice', 0, '{}'::jsonb)$$, 'PT409', 'CONFLICT', 'persist_rejects_stale_rev');
select is((select count(*)::int from cron.job where jobname = 'cron-daily' and schedule = '30 2 * * *'), 1, 'cron_job_registered');

-- ================================================================ audit fixes (migration 0003)
-- #1 a staff email gets its role only once the mailbox is confirmed; a password set before that is void
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'teacher-pb@example.com',
        extensions.crypt('chosen-by-someone-else', extensions.gen_salt('bf')), now(), now());
select is((select count(*)::int from public.app_users where user_id = '00000000-0000-4000-8000-0000000000b1'), 0, 'auth_unconfirmed_staff_email_gets_no_role');
update auth.users set email_confirmed_at = now() where id = '00000000-0000-4000-8000-0000000000b1';
select is((select role from public.app_users where user_id = '00000000-0000-4000-8000-0000000000b1'), 'teacher', 'auth_confirming_the_mailbox_links_the_staff_role');
select ok((select encrypted_password <> extensions.crypt('chosen-by-someone-else', encrypted_password) from auth.users where id = '00000000-0000-4000-8000-0000000000b1'),
  'auth_a_password_set_before_confirmation_no_longer_works');
update auth.users set email_confirmed_at = now() + interval '1 minute' where id = '00000000-0000-4000-8000-0000000000b1';
select is((select count(*)::int from public.app_users where user_id = '00000000-0000-4000-8000-0000000000b1'), 1, 'auth_links_at_most_once');
select is((select array_agg(n.nspname || '.' || p.proname order by 1) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where p.prosecdef and n.nspname in ('public', 'app')), array['app.link_new_auth_user', 'public.end_sessions'], 'still_no_other_security_definer_function');

-- #6 a linked parent without app_account consent sees the children's names (consent screen) and nothing else
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-0000000000c3', 'authenticated', 'authenticated', 'grd03-test@example.com', '', now(), now());
insert into public.app_users (user_id, role, guardian_id, status) values ('00000000-0000-4000-8000-0000000000c3', 'parent', 'grd-03', 'active');
select tests.as_user('00000000-0000-4000-8000-0000000000c3');
select is((select array_agg(student_id order by student_id) from public.student_display), array['stu-05', 'stu-06'], 'consent_screen_still_lists_the_children');
select is((select count(*)::int from public.students), 0, 'n2_no_student_documents_before_consent');
select ok((select bool_and((e->>'consentPending')::boolean and not e ? 'dob' and not e ? 'admissionNo' and e->'healthNotes' = 'null'::jsonb)
  from jsonb_array_elements(public.my_snapshot()->'students') e) and jsonb_array_length(public.my_snapshot()->'students') = 2, 'n2_snapshot_pending_children_are_display_only');
select is((select count(*)::int from public.invoices) + (select count(*)::int from public.payments) + (select count(*)::int from public.threads)
  + (select count(*)::int from public.student_health) + (select count(*)::int from public.attendance) + (select count(*)::int from public.diary_entries),
  0, 'no_child_data_before_app_account_consent');
reset role;
insert into public.consents (id, doc) values ('cns-test-g3', jsonb_build_object('id', 'cns-test-g3', 'guardianId', 'grd-03', 'studentId', 'stu-05', 'purpose', 'app_account', 'version', app.consent_version(), 'withdrawnAt', null));
select tests.as_user('00000000-0000-4000-8000-0000000000c3');
select is((select array_agg(distinct student_id) from public.invoices), array['stu-05'], 'consent_opens_only_the_consented_child');
select is((select array_agg(id) from public.students), array['stu-05'], 'n2_consent_opens_the_full_record_of_that_child_only');
select is((select array_agg(e->>'id') from jsonb_array_elements(public.my_snapshot()->'students') e where e ? 'consentPending'), array['stu-06'], 'n2_unconsented_sibling_stays_display_only');
reset role;

-- #3 a child's boarding/drop-off events are not in trips.doc; a parent sees only their own child's
select tests.as_user('00000000-0000-4000-8000-000000000006');
select ok((select count(*) from public.trips) > 0 and (select bool_and(not doc ? 'childEvents') from public.trips), 'trip_docs_carry_no_child_events');
select is((select array_agg(distinct student_id) from public.trip_child_events), array['stu-03'], 'parent_sees_only_own_child_trip_events');
select is((select count(*)::int from jsonb_array_elements(public.my_snapshot()->'trips') t, jsonb_array_elements(t->'childEvents') e where e->>'studentId' <> 'stu-03'), 0,
  'snapshot_trip_events_are_own_child_only');
reset role;
create temp table all_child_events as select count(*) n from public.trip_child_events te join public.trips t on t.id = te.trip_id where t.route_id = 'route-1';
grant select on all_child_events to authenticated;
select tests.as_user('00000000-0000-4000-8000-000000000004');
select is((select count(*) from public.trip_child_events), (select n from all_child_events), 'driver_sees_every_child_event_of_own_route');
reset role;

-- #29 notices: a parent gets only their own child in a targeted audience; a teacher no sibling outside their program
select tests.as_user('00000000-0000-4000-8000-0000000000aa');
select ok((select count(*) from public.notices where doc->'audience'->>'scope' = 'students') = 1
  and not exists (select 1 from public.notices where coalesce((doc->'audience') ? 'studentIds', false)), 'notice_docs_carry_no_student_lists');
select is((select array_agg(student_id) from public.notice_students), array['stu-09'], 'parent_sees_only_own_child_in_a_notice_audience');
select is((select jsonb_agg(x) from jsonb_array_elements(public.my_snapshot()->'notices') n, jsonb_array_elements_text(n->'audience'->'studentIds') x), '["stu-09"]'::jsonb,
  'snapshot_notice_audience_is_own_child_only');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.notice_receipt_students where student_id = 'stu-02'), 0, 'teacher_sees_no_sibling_outside_own_program_in_receipts');
select is((select count(*)::int from public.calendar_events where doc->'programIds' = '["prog-toddler"]'::jsonb), 0, 'teacher_sees_no_other_programs_calendar_events');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004');
select is((select count(*)::int from public.calendar_events where jsonb_array_length(doc->'programIds') > 0), 0, 'driver_sees_school_wide_calendar_events_only');
reset role;

-- #13 a change is checked against (and moves) every slice revision it is guarded by
select throws_ok($$select public.persist('pgtap-a', 0, '{"guards":{"pgtap-b":5}}'::jsonb)$$, 'PT409', 'CONFLICT', 'persist_rejects_a_stale_guard_revision');
select is(public.persist('pgtap-a', 0, '{"guards":{"pgtap-b":0}}'::jsonb), 1::bigint, 'persist_accepts_current_guards');
select is((select rev from app.revs where slice = 'pgtap-b'), 1::bigint, 'persist_moves_the_guarded_slice_too');

-- #20 a request id is committed once
select lives_ok($$select public.persist('pgtap-r', 0, '{"request":{"id":"req-pgtap-0001","userId":"00000000-0000-4000-8000-000000000001","name":"x","result":{"ok":1},"argsDigest":"d1"}}'::jsonb)$$, 'request_id_stored');
select throws_ok($$select public.persist('pgtap-r', 1, '{"request":{"id":"req-pgtap-0001","userId":"00000000-0000-4000-8000-000000000001","name":"x","result":{"ok":2}}}'::jsonb)$$, '23505', null, 'request_id_committed_once');
select is((select (public.load_slice('{}'::text[], '{"requestId":"req-pgtap-0001"}'::jsonb))->'db'->'priorRequest'->'result'), '{"ok":1}'::jsonb, 'load_slice_returns_the_prior_request');
select is((select (public.load_slice('{}'::text[], '{"requestId":"req-pgtap-0001"}'::jsonb))->'db'->'priorRequest'->>'argsDigest'), 'd1', 'n8_prior_request_carries_its_args_digest');

-- #28 reminders are claimed once; a failed one is claimed again by the next run
create temp table rem_inv as select id from public.invoices limit 1;
create temp table claim1 as select * from public.claim_reminders((select jsonb_build_array(jsonb_build_object('invoiceId', id, 'kind', '+14', 'sentOn', '2026-10-02', 'text', 't')) from rem_inv));
select is((select count(*)::int from claim1 where claim_token is not null), 1, 'reminder_claimed');
select is((select count(*)::int from public.claim_reminders((select jsonb_build_array(jsonb_build_object('invoiceId', id, 'kind', '+14', 'sentOn', '2026-10-02', 'text', 't')) from rem_inv))), 0, 'reminder_not_claimed_twice');
select is(public.finish_reminders((select jsonb_build_array(jsonb_build_object('invoiceId', invoice_id, 'kind', kind, 'status', 'sent', 'claimToken', gen_random_uuid())) from claim1)), 0, 'n10_another_claims_finish_changes_nothing');
select is(public.finish_reminders((select jsonb_build_array(jsonb_build_object('invoiceId', invoice_id, 'kind', kind, 'status', 'failed', 'pushSent', 0, 'error', 'x', 'claimToken', claim_token)) from claim1)), 1, 'reminder_marked_failed');
select is((select count(*)::int from public.claim_reminders((select jsonb_build_array(jsonb_build_object('invoiceId', id, 'kind', '+14', 'sentOn', '2026-10-03', 'text', 't')) from rem_inv))), 1, 'failed_reminder_claimed_again');

-- N3 persist refuses a caller whose link was revoked or whose role changed (checked inside the transaction)
select throws_ok($$select public.persist('pgtap-n3', 0, '{"caller":{"userId":"00000000-0000-4000-8000-000000000002","role":"teacher","staffId":"stf-teacher-pa","guardianId":null}}'::jsonb)$$,
  'PT403', 'NOT_ALLOWED', 'n3_persist_refuses_a_revoked_caller');
select throws_ok($$select public.persist('pgtap-n3', 0, '{"caller":{"userId":"00000000-0000-4000-8000-000000000004","role":"admin","staffId":"stf-driver-1","guardianId":null}}'::jsonb)$$,
  'PT403', 'NOT_ALLOWED', 'n3_persist_refuses_a_changed_role');
select is(public.persist('pgtap-n3', 0, '{"caller":{"userId":"00000000-0000-4000-8000-000000000004","role":"driver","staffId":"stf-driver-1","guardianId":null}}'::jsonb), 1::bigint, 'n3_persist_accepts_a_current_caller');

-- #42 order slots are counted atomically per user
select is(array[public.take_order_slot('00000000-0000-4000-8000-0000000000d1', 2), public.take_order_slot('00000000-0000-4000-8000-0000000000d1', 2),
  public.take_order_slot('00000000-0000-4000-8000-0000000000d1', 2)], array[true, true, false], 'order_slots_limited');

-- #38 stale trips are ended within 15 minutes
select is((select count(*)::int from cron.job where jobname = 'cron-trips' and schedule = '*/15 * * * *'), 1, 'cron_trips_job_registered');
-- R4 (migration 0007): the 15-minute job also retries photo clean-up (failed deletions, files put back with an old grant)
select ok((select command from cron.job where jobname = 'cron-trips') ~ '"steps":\s*\["trips",\s*"photosCleanup"', 'r4_cron_trips_also_runs_photos_cleanup (0016 adds noticesDue after it)');

-- ================================================================ phase 3 (migration 0005)
-- fixtures (fake): grd-02 = parent-bus (stu-03 Toddler, stu-04 Primary A); teacher-pa teaches Primary A only
create temp table p3 as select (select id from public.presentations order by id limit 1) pres;
grant select on p3 to authenticated;
insert into public.observations (id, doc) values
  ('obs-t-shared', jsonb_build_object('id', 'obs-t-shared', 'studentId', 'stu-04', 'programId', 'prog-primary-a', 'date', app.ist_today()::text, 'area', 'math', 'presentationId', null, 'text', 'fake shared', 'createdBy', 'stf-teacher-pa', 'createdAt', '2026-10-01T05:00:00.000Z', 'sharedAt', '2026-10-01T06:00:00.000Z', 'sharedBy', 'stf-teacher-pa')),
  ('obs-t-hidden', jsonb_build_object('id', 'obs-t-hidden', 'studentId', 'stu-04', 'programId', 'prog-primary-a', 'date', app.ist_today()::text, 'area', 'math', 'presentationId', null, 'text', 'fake unshared', 'createdBy', 'stf-teacher-pa', 'createdAt', '2026-10-01T05:00:00.000Z', 'sharedAt', null, 'sharedBy', null)),
  ('obs-t-toddler', jsonb_build_object('id', 'obs-t-toddler', 'studentId', 'stu-03', 'programId', 'prog-toddler', 'date', app.ist_today()::text, 'area', 'sensorial', 'presentationId', null, 'text', 'fake toddler', 'createdBy', 'stf-principal', 'createdAt', '2026-10-01T05:00:00.000Z', 'sharedAt', null, 'sharedBy', null));
insert into public.photos (id, doc) select x.id, jsonb_build_object('id', x.id, 'observationId', x.obs, 'studentId', x.sid, 'path', x.sid || '/' || x.id || '.jpg', 'status', x.status)
  from (values ('pho-t-ok', 'obs-t-shared', 'stu-04', 'ready'), ('pho-t-pending', 'obs-t-shared', 'stu-04', 'pending'),
               ('pho-t-unshared', 'obs-t-hidden', 'stu-04', 'ready'), ('pho-t-toddler', 'obs-t-toddler', 'stu-03', 'ready')) x(id, obs, sid, status);
insert into public.progress_events (id, doc) select 'prg-t-' || x.sid, jsonb_build_object('id', 'prg-t-' || x.sid, 'studentId', x.sid, 'presentationId', (select pres from p3), 'seq', 1, 'status', 'introduced', 'date', '2026-09-01')
  from (values ('stu-03'), ('stu-04')) x(sid) where not exists (select 1 from public.progress_events e where e.student_id = x.sid and e.presentation_id = (select pres from p3) and e.seq = 1);
insert into public.reports (id, doc) values
  ('rep-t-pub', jsonb_build_object('id', 'rep-t-pub', 'studentId', 'stu-04', 'academicYearId', 'AY-T', 'termName', 'Term 1', 'status', 'published', 'progress', '[]'::jsonb, 'observations', '[]'::jsonb)),
  ('rep-t-draft', jsonb_build_object('id', 'rep-t-draft', 'studentId', 'stu-04', 'academicYearId', 'AY-T', 'termName', 'Term 2', 'status', 'draft', 'progress', '[]'::jsonb, 'observations', '[]'::jsonb));
insert into storage.objects (bucket_id, name) values ('child-photos', 'stu-04/pho-t-ok.jpg');

select is(app.consent_version(), 'v6', 'p3_consent_version_is_v6 (v3 since migration 0011, v4 since 0013, v5 since 0015, v6 since 0017: pick-up changes)');
select tests.as_user('00000000-0000-4000-8000-000000000006');
select ok((select count(*) from public.observations) > 0 and (select bool_and(shared_at is not null and student_id in ('stu-03', 'stu-04')) from public.observations),
  'p3_parent_sees_only_shared_observations_of_own_children');
select is((select count(*)::int from public.observations where id in ('obs-t-hidden', 'obs-t-toddler')), 0, 'p3_parent_sees_no_unshared_observation');
select is((select count(*)::int from public.progress_events), 0, 'p3_parent_sees_no_progress_events');
select is((select array_agg(id order by id) from public.reports where id like 'rep-t-%'), array['rep-t-pub'], 'p3_parent_sees_published_reports_only');
select ok((select bool_and(status = 'published') from public.reports), 'p3_parent_reports_all_published');
select is((select array_agg(id order by id) from public.photos where id like 'pho-t-%'), array['pho-t-ok'], 'p3_parent_photos_only_ready_and_shared');
select is((select count(*)::int from public.presentations), 0, 'p3_parent_sees_no_curriculum');
select is((select jsonb_array_length(public.my_snapshot()->'progressEvents')), 0, 'p3_snapshot_parent_has_no_progress_events');
select ok((select bool_and(e->>'sharedAt' is not null) from jsonb_array_elements(public.my_snapshot()->'observations') e)
  and jsonb_array_length(public.my_snapshot()->'observations') > 0, 'p3_snapshot_parent_observations_all_shared');
select is((public.my_snapshot()->>'schemaVersion')::int, 11, 'p3_snapshot_schema_version (11 since migration 0017)');
select ok((select bool_and(guardian_id = 'grd-02') from public.consents), 'p3_parent_reads_own_consents_only');
select is((select count(*)::int from storage.objects), 0, 'p3_parent_reads_no_storage_objects');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000005'); -- grd-01: another family
select is((select count(*)::int from public.observations where student_id in ('stu-03', 'stu-04')) + (select count(*)::int from public.photos where id like 'pho-t-%')
  + (select count(*)::int from public.reports where id like 'rep-t-%'), 0, 'p3_other_family_sees_none_of_these');
reset role;

update public.app_users set status = 'active' where user_id = '00000000-0000-4000-8000-000000000002'; -- revoked by the revocation test above
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher, Primary A
select is((select count(*)::int from public.observations o join public.students s on s.id = o.student_id where s.program_id <> 'prog-primary-a'), 0, 'p3_teacher_no_other_program_observations');
select ok((select count(*) from public.observations where id = 'obs-t-hidden') = 1, 'p3_teacher_sees_unshared_of_own_program');
select is((select count(*)::int from public.progress_events where student_id = 'stu-03') + (select count(*)::int from public.photos where student_id = 'stu-03')
  + (select count(*)::int from public.observations where student_id = 'stu-03'), 0, 'p3_teacher_no_toddler_events_photos_observations');
select is((select array_agg(id order by id) from public.photos where id like 'pho-t-%'), array['pho-t-ok', 'pho-t-pending', 'pho-t-unshared'], 'p3_teacher_sees_every_photo_of_own_program');
select is((select count(*)::int from public.consents), 0, 'c2_teacher_reads_no_consent_rows');
select is(jsonb_array_length(public.my_snapshot()->'consents'), 0, 'c2_teacher_snapshot_carries_no_consents');
select is((select count(*)::int from public.photo_consent_flags), 0, 'c2_teacher_reads_no_photo_consent_flags');
select ok((select count(*) from public.presentations) > 0, 'p3_teacher_reads_curriculum');
select ok((select count(*) from public.reports where id like 'rep-t-%') = 2, 'p3_teacher_sees_draft_and_published_reports_of_own_program');
select is((select count(*)::int from storage.objects), 0, 'p3_teacher_reads_no_storage_objects');
reset role;

select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is((select count(*)::int from public.presentations) + (select count(*)::int from public.observations) + (select count(*)::int from public.photos)
  + (select count(*)::int from public.progress_events) + (select count(*)::int from public.reports) + (select count(*)::int from public.consents), 0, 'p3_accountant_sees_no_learning_records');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver
select is((select count(*)::int from public.presentations) + (select count(*)::int from public.observations) + (select count(*)::int from public.photos)
  + (select count(*)::int from public.progress_events) + (select count(*)::int from public.reports) + (select count(*)::int from public.consents), 0, 'p3_driver_sees_no_learning_records');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select ok((select count(*) from public.observations where id like 'obs-t-%') = 3 and (select count(*) from public.photos where id like 'pho-t-%') = 4, 'p3_admin_sees_all');
select is((select count(*)::int from storage.objects), 0, 'p3_even_the_principal_reads_no_storage_objects');
reset role;
set local role anon;
select is((select count(*)::int from storage.objects), 0, 'p3_anon_reads_no_storage_objects');
reset role;

select is((select public from storage.buckets where id = 'child-photos'), false, 'p3_photo_bucket_is_private');
select is((select array[file_size_limit::text, array_to_string(allowed_mime_types, ',')] from storage.buckets where id = 'child-photos'), array['409600', 'image/jpeg'], 'p3_photo_bucket_limits');
select is((select count(*)::int from pg_policies where schemaname = 'storage'), 0, 'p3_no_storage_policies_at_all');
select is((select array_agg(n.nspname || '.' || p.proname order by 1) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where p.prosecdef and n.nspname in ('public', 'app')), array['app.link_new_auth_user', 'public.end_sessions'], 'p3_still_no_other_security_definer_function');
select is((select array_agg(c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'v' and not coalesce(c.reloptions @> array['security_invoker=true'], false)), null, 'p3_views_still_security_invoker');
select throws_ok($$select public.persist('pgtap-p3', 0, '{"deletes":{"payments":["pay-x"]}}'::jsonb)$$, '42501', null, 'p3_persist_refuses_deletes_outside_the_allow_list');
select throws_ok($$select public.persist('pgtap-p3', 0, '{"deletes":{"consents":["cns-x"]}}'::jsonb)$$, '42501', null, 'p3_persist_never_deletes_consents');
select is(public.persist('pgtap-p3', 0, '{"deletes":{"observations":["obs-t-toddler"]}}'::jsonb), 1::bigint, 'p3_persist_accepts_an_observation_delete');
select is((select count(*)::int from public.observations where id = 'obs-t-toddler'), 0, 'p3_observation_deleted');
select is(public.persist('pgtap-p3', 1, '{"upserts":{"presentations":[{"id":"prs-t","key":"math:pgtap-only","area":"math","name":"pgtap only","active":true}]}}'::jsonb), 2::bigint, 'p3_persist_writes_learning_collections');
select is((select key from public.presentations where id = 'prs-t'), 'math:pgtap-only', 'p3_presentation_written');
select throws_ok($$insert into public.progress_events (id, doc) select 'prg-t-dup', doc || '{"id":"prg-t-dup"}'::jsonb from public.progress_events where id = 'prg-t-stu-04'$$, '23505', null, 'p3_progress_events_unique_per_child_presentation_seq');
select throws_ok($$insert into public.reports (id, doc) select 'rep-t-dup', doc || '{"id":"rep-t-dup"}'::jsonb from public.reports where id = 'rep-t-pub'$$, '23505', null, 'p3_one_report_per_child_year_term');
select is((public.load_slice('{observations,photos}'::text[], '{"observationId":"obs-t-shared"}'::jsonb))->'db'->'photos' @> '[{"id":"pho-t-unshared"}]'::jsonb, true, 'p3_load_slice_observation_hint_loads_the_child_s_photos');
select is(jsonb_array_length((public.load_slice('{observations}'::text[], '{}'::jsonb))->'db'->'observations'), 0, 'p3_load_slice_without_a_hint_loads_no_observations');
select is((select array_agg(x.tablename::text order by x.tablename) from pg_publication_tables x where x.pubname = 'supabase_realtime' and x.tablename in ('observations', 'reports')),
  array['observations', 'reports'], 'p3_realtime_publication_includes_observations_and_reports');
select is((select count(*)::int from public.photo_objects()), 1, 'p3_photo_objects_lists_the_bucket_for_the_service');
select tests.as_user('00000000-0000-4000-8000-000000000001');
select throws_ok('select * from public.photo_objects()', '42501', null, 'p3_users_cannot_list_photo_objects');
reset role;

-- C3: a second guardian of stu-04 starts using the app without photo consent → the flag drops, the parent sees no photo
select is((select ok from public.photo_consent_flags where student_id = 'stu-04'), true, 'c3_flag_true_while_every_app_guardian_consents');
insert into public.student_guardians (student_id, guardian_id, ord) values ('stu-04', 'grd-03', 9);
insert into public.consents (id, doc) values ('cns-t-c3', jsonb_build_object('id', 'cns-t-c3', 'guardianId', 'grd-03', 'studentId', 'stu-04', 'purpose', 'app_account', 'version', app.consent_version(), 'withdrawnAt', null));
select is((select ok from public.photo_consent_flags where student_id = 'stu-04'), false, 'c3_flag_false_when_an_app_guardian_has_no_photo_consent');
select tests.as_user('00000000-0000-4000-8000-000000000006');
select is((select count(*)::int from public.photos where student_id = 'stu-04'), 0, 'c3_parent_sees_no_photo_while_consent_does_not_hold');
select is((select array_agg(student_id order by student_id) from public.photo_consent_flags), array['stu-03', 'stu-04'], 'c3_parent_reads_flags_of_own_children_only');
reset role;
insert into public.consents (id, doc) values ('cns-t-c3p', jsonb_build_object('id', 'cns-t-c3p', 'guardianId', 'grd-03', 'studentId', 'stu-04', 'purpose', 'photos', 'version', app.consent_version(), 'withdrawnAt', null));
select tests.as_user('00000000-0000-4000-8000-000000000006');
select is((select array_agg(id order by id) from public.photos where id like 'pho-t-%'), array['pho-t-ok'], 'c3_visible_again_once_every_app_guardian_consents');
reset role;
delete from public.student_guardians where student_id = 'stu-04' and guardian_id = 'grd-03';
update public.consents set doc = doc || '{"withdrawnAt":"2026-10-02T05:00:00.000Z"}'::jsonb where id = 'cns-t-c3p';
select is((select ok from public.photo_consent_flags where student_id = 'stu-04'), true, 'c3_flags_follow_guardian_links_and_withdrawals');

-- ================================================================ administration (migration 0008)
create function tests.as_user_aal(uid text, aal text) returns void language sql as $$
  select set_config('role', 'authenticated', true), set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
$$;
grant execute on function tests.as_user_aal(text, text) to authenticated;
create function tests.as_user_iat(uid text, aal text, iat bigint) returns void language sql as $$
  select set_config('role', 'authenticated', true), set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal, 'iat', iat)::text, true);
$$;
grant execute on function tests.as_user_iat(text, text, bigint) to authenticated;

-- blocked: accepted by the constraint, closes every read at once, the snapshot says so
update public.app_users set status = 'blocked' where user_id = '00000000-0000-4000-8000-000000000004';
select is((select status from public.app_users where user_id = '00000000-0000-4000-8000-000000000004'), 'blocked', 'adm_blocked_status_accepted');
select tests.as_user('00000000-0000-4000-8000-000000000004');
select is((select count(*)::int from public.students) + (select count(*)::int from public.trip_positions), 0, 'adm_blocked_user_reads_nothing');
select is(public.my_snapshot()->>'status', 'blocked', 'adm_snapshot_says_blocked');
reset role;
update public.app_users set status = 'active' where user_id = '00000000-0000-4000-8000-000000000004';
select throws_ok($$update public.app_users set status = 'suspended' where user_id = '00000000-0000-4000-8000-000000000004'$$, '23514', null, 'adm_unknown_status_refused');

-- the authenticator mirror follows auth.mfa_factors: unverified → nothing; verified → enrolled; deleted → gone
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
values ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-000000000001', 'pgtap', 'totp', 'unverified', now(), now(), 'JBSWY3DPEHPK3PXP');
select is((select count(*)::int from public.two_step_enrolled where user_id = '00000000-0000-4000-8000-000000000001'), 0, 'adm_unverified_factor_is_not_enrolment');
update auth.mfa_factors set status = 'verified' where id = '00000000-0000-4000-8000-0000000000f1';
select is((select count(*)::int from public.two_step_enrolled where user_id = '00000000-0000-4000-8000-000000000001'), 1, 'adm_verified_factor_enrols');

-- an enrolled principal: aal1 reaches nothing (snapshot two_step_required), aal2 everything; a teacher is never asked
select tests.as_user_aal('00000000-0000-4000-8000-000000000001', 'aal1');
select is((select count(*)::int from public.students) + (select count(*)::int from public.audit_log) + (select count(*)::int from public.invoices), 0, 'adm_enrolled_principal_aal1_sees_nothing');
select is(public.my_snapshot()->>'status', 'two_step_required', 'adm_enrolled_principal_aal1_snapshot_two_step_required');
select is(public.my_snapshot()->'twoStep', '{"enrolled": true, "required": false}'::jsonb, 'adm_two_step_required_snapshot_says_enrolled');
select is((select count(*)::int from public.two_step_enrolled), 1, 'adm_user_reads_own_enrolment');
reset role;
select tests.as_user_aal('00000000-0000-4000-8000-000000000001', 'aal2');
select is((select count(*) from public.students), (select stu from totals), 'adm_enrolled_principal_aal2_sees_all');
select is(public.my_snapshot()->>'status', 'active', 'adm_aal2_snapshot_active');
select is((public.my_snapshot()->>'schemaVersion')::int, 11, 'adm_snapshot_schema_version (11 since migration 0017)');
reset role;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
values ('00000000-0000-4000-8000-0000000000f2', '00000000-0000-4000-8000-000000000002', 'pgtap', 'totp', 'verified', now(), now(), 'JBSWY3DPEHPK3PXP');
select tests.as_user_aal('00000000-0000-4000-8000-000000000002', 'aal1');
select ok((select count(*) from public.students) > 0, 'adm_enrolled_teacher_at_aal1_unaffected');
select is((select count(*)::int from public.two_step_enrolled where user_id <> '00000000-0000-4000-8000-000000000002'), 0, 'adm_enrolment_rows_of_others_unreadable');
reset role;
delete from auth.mfa_factors where id in ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.two_step_enrolled where user_id in ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002')), 0, 'adm_deleted_factor_unenrols');
-- C3: losing the last authenticator writes a session cutoff (old aal1 tokens, refused while enrolled, stay refused)
select is((select count(*)::int from public.session_cutoffs where user_id in ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002')), 2, 'adm_last_factor_removed_writes_a_cutoff');
select tests.as_user_iat('00000000-0000-4000-8000-000000000001', 'aal1', extract(epoch from now())::bigint - 60);
select is((select count(*)::int from public.students), 0, 'adm_token_from_before_the_cutoff_reads_nothing');
select is(public.my_snapshot()->>'status', 'session_ended', 'adm_snapshot_of_a_cut_token_says_session_ended');
select is((select count(*)::int from public.session_cutoffs), 1, 'adm_user_reads_own_cutoff_only');
select throws_ok($$delete from public.session_cutoffs$$, '42501', null, 'adm_users_cannot_remove_cutoffs');
reset role;
select tests.as_user_iat('00000000-0000-4000-8000-000000000001', 'aal1', extract(epoch from now())::bigint + 5);
select is((select count(*) from public.students), (select stu from totals), 'adm_token_issued_after_the_cutoff_reads_again');
reset role;
delete from public.session_cutoffs where user_id in ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002');

-- the policy row: required = true closes an unenrolled accountant at aal1; aal2 opens; teachers never asked
update public.app_policy set value = '{"required": true}' where key = 'two_step';
select tests.as_user_aal('00000000-0000-4000-8000-000000000003', 'aal1');
select is((select count(*)::int from public.invoices), 0, 'adm_policy_required_closes_unenrolled_accountant_at_aal1');
select is(public.my_snapshot()->'twoStep'->>'required', 'true', 'adm_policy_required_snapshot_says_required');
reset role;
select tests.as_user_aal('00000000-0000-4000-8000-000000000003', 'aal2');
select is((select count(*) from public.invoices), (select inv from totals), 'adm_policy_required_accountant_aal2_sees_ledger');
reset role;
select tests.as_user_aal('00000000-0000-4000-8000-000000000002', 'aal1');
select ok((select count(*) from public.students) > 0, 'adm_policy_never_asks_teachers');
select is((select value->>'required' from public.app_policy where key = 'two_step'), 'true', 'adm_policy_readable_by_signed_in_users');
select throws_ok($$update public.app_policy set value = '{"required": false}' where key = 'two_step'$$, '42501', null, 'adm_policy_not_writable_by_users');
reset role;
update public.app_policy set value = '{"required": false}' where key = 'two_step';

-- sign-in events: written when last_sign_in_at moves (the auth server's update); principal only
update auth.users set last_sign_in_at = now() where id = '00000000-0000-4000-8000-000000000006';
select is((select count(*)::int from public.sign_in_events where user_id = '00000000-0000-4000-8000-000000000006'), 1, 'adm_sign_in_event_recorded');
update auth.users set email = email where id = '00000000-0000-4000-8000-000000000006';
select is((select count(*)::int from public.sign_in_events where user_id = '00000000-0000-4000-8000-000000000006'), 1, 'adm_other_user_updates_record_nothing');
select ok(has_table_privilege('supabase_auth_admin', 'public.sign_in_events', 'INSERT') and has_sequence_privilege('supabase_auth_admin', 'public.sign_in_events_id_seq', 'USAGE')
  and has_table_privilege('supabase_auth_admin', 'public.two_step_enrolled', 'INSERT') and has_table_privilege('supabase_auth_admin', 'public.two_step_enrolled', 'DELETE')
  and has_schema_privilege('supabase_auth_admin', 'app', 'USAGE'), 'adm_auth_server_role_has_the_trigger_grants');
select tests.as_user('00000000-0000-4000-8000-000000000003');
select is((select count(*)::int from public.sign_in_events), 0, 'adm_accountant_reads_no_sign_in_events');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000006');
select is((select count(*)::int from public.sign_in_events), 0, 'adm_parent_reads_no_sign_in_events');
select ok(not (public.my_snapshot() ? 'signInEvents'), 'adm_snapshot_carries_no_sign_in_events');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001');
select ok((select count(*) from public.sign_in_events) > 0, 'adm_principal_reads_sign_in_events');
reset role;

-- end_sessions: the user's sessions and refresh tokens go; nobody signed in can call it
insert into auth.sessions (id, user_id, created_at, updated_at, aal) values
  ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-000000000005', now(), now(), 'aal1'),
  ('00000000-0000-4000-8000-0000000000e2', '00000000-0000-4000-8000-000000000005', now(), now(), 'aal1'),
  ('00000000-0000-4000-8000-0000000000e3', '00000000-0000-4000-8000-000000000006', now(), now(), 'aal1');
insert into auth.refresh_tokens (instance_id, token, user_id, revoked, created_at, updated_at, session_id)
values ('00000000-0000-0000-0000-000000000000', 'pgtap-refresh-1', '00000000-0000-4000-8000-000000000005', false, now(), now(), '00000000-0000-4000-8000-0000000000e1');
select is(public.end_sessions('00000000-0000-4000-8000-000000000005'), 2, 'adm_end_sessions_counts_the_sessions');
select is((select count(*)::int from auth.sessions where user_id = '00000000-0000-4000-8000-000000000005') + (select count(*)::int from auth.refresh_tokens where token = 'pgtap-refresh-1'), 0,
  'adm_end_sessions_removes_sessions_and_refresh_tokens');
select is((select count(*)::int from auth.sessions where id = '00000000-0000-4000-8000-0000000000e3'), 1, 'adm_end_sessions_leaves_other_users');
-- C4: the old access token (issued before end_sessions) reads nothing through PostgREST or the snapshot; a new one does
select ok((select cut_at from public.session_cutoffs where user_id = '00000000-0000-4000-8000-000000000005') is not null, 'adm_end_sessions_writes_a_cutoff');
select tests.as_user_iat('00000000-0000-4000-8000-000000000005', 'aal1', extract(epoch from now())::bigint - 60);
select is((select count(*)::int from public.students) + (select count(*)::int from public.invoices), 0, 'adm_signed_out_everywhere_old_token_reads_nothing');
select is(public.my_snapshot()->>'status', 'session_ended', 'adm_signed_out_everywhere_old_token_snapshot_session_ended');
reset role;
select tests.as_user_iat('00000000-0000-4000-8000-000000000005', 'aal1', extract(epoch from now())::bigint + 5);
select ok((select count(*) from public.students) > 0, 'adm_signed_out_everywhere_new_sign_in_reads');
reset role;
select ok(not exists (select 1 from public.session_cutoffs where user_id = '00000000-0000-4000-8000-000000000006'), 'adm_cutoff_only_for_that_user');
set local role anon;
select throws_ok($$select public.end_sessions('00000000-0000-4000-8000-000000000006')$$, '42501', null, 'adm_anon_cannot_end_sessions');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001');
select throws_ok($$select public.end_sessions('00000000-0000-4000-8000-000000000006')$$, '42501', null, 'adm_authenticated_cannot_end_sessions');
reset role;
select is((select array_agg(n.nspname || '.' || p.proname order by 1) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where p.prosecdef and n.nspname in ('public', 'app')), array['app.link_new_auth_user', 'public.end_sessions'], 'adm_definer_list_is_exactly_two');

-- C9: the account desk's audit rows (entity appUser) are the principal's; the accountant reads the rest of the log
insert into public.audit_log (id, doc) values ('aud-t-acct', jsonb_build_object('id', 'aud-t-acct', 'ts', '2026-10-03T05:00:00.000Z', 'actorRole', 'admin',
  'actorId', 'stf-principal', 'entity', 'appUser', 'entityId', '00000000-0000-4000-8000-000000000006', 'action', 'block', 'summary', 'parent sign-in blocked'));
select tests.as_user('00000000-0000-4000-8000-000000000003');
select is((select count(*)::int from public.audit_log where entity = 'appUser'), 0, 'adm_accountant_reads_no_account_desk_audit');
select ok((select count(*) from public.audit_log where entity <> 'appUser') > 0, 'adm_accountant_still_reads_the_rest_of_the_audit_log');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001');
select ok((select count(*) from public.audit_log where entity = 'appUser') > 0, 'adm_principal_reads_account_desk_audit');
reset role;
-- staff leave decisions and balance corrections in the audit log are the principal's (the accountant reads approved dates only, 0012)
insert into public.audit_log (id, doc) values ('aud-t-hr1', jsonb_build_object('id', 'aud-t-hr1', 'ts', '2026-10-03T05:00:00.000Z', 'actorRole', 'admin',
  'actorId', 'stf-principal', 'entity', 'staffLeave', 'entityId', 'slr-t-1', 'action', 'reject', 'summary', 'leave rejected')),
  ('aud-t-hr2', jsonb_build_object('id', 'aud-t-hr2', 'ts', '2026-10-03T05:00:00.000Z', 'actorRole', 'admin',
  'actorId', 'stf-principal', 'entity', 'leaveAdjustment', 'entityId', 'lad-t-1', 'action', 'create', 'summary', 'opening balance'));
select tests.as_user('00000000-0000-4000-8000-000000000003');
select is((select count(*)::int from public.audit_log where entity in ('staffLeave', 'leaveAdjustment')), 0, 'hr_accountant_reads_no_staff_leave_audit');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001');
select is((select count(*)::int from public.audit_log where id in ('aud-t-hr1', 'aud-t-hr2')), 2, 'hr_principal_reads_staff_leave_audit');
reset role;
select throws_ok($$update public.audit_log set doc = doc where id = 'aud-t-acct'$$, '42501', null, 'adm_audit_log_still_append_only');

-- the data-rights desk: written through persist; a parent reads their own, the principal all, a teacher none
select lives_ok($$select public.persist('pgtap-rights', 0, '{"upserts":{"dataRequests":[
  {"id":"drq-t-1","guardianId":"grd-02","kind":"export","details":"","status":"open","filedAt":"2026-10-03T05:00:00.000Z"},
  {"id":"drq-t-2","guardianId":"grd-01","kind":"correction","details":"fake","status":"open","filedAt":"2026-10-03T05:00:00.000Z"}]}}'::jsonb)$$, 'adm_persist_writes_data_requests');
select throws_ok($$insert into public.data_requests (id, doc) values ('drq-t-3', '{"id":"drq-t-3","guardianId":"grd-02","kind":"export","status":"in_progress"}')$$, '23505', null, 'adm_one_open_request_per_kind');
select throws_ok($$select public.persist('pgtap-rights', 1, '{"deletes":{"dataRequests":["drq-t-1"]}}'::jsonb)$$, '42501', null, 'adm_data_requests_never_deleted');
select tests.as_user('00000000-0000-4000-8000-000000000006');
select is((select array_agg(id order by id) from public.data_requests), array['drq-t-1'], 'adm_parent_reads_own_data_requests');
select is((select jsonb_agg(e->>'id') from jsonb_array_elements(public.my_snapshot()->'dataRequests') e), '["drq-t-1"]'::jsonb, 'adm_snapshot_data_requests_own_only');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.data_requests), 0, 'adm_teacher_reads_no_data_requests');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001');
select is((select count(*)::int from public.data_requests where id like 'drq-t-%'), 2, 'adm_principal_reads_every_data_request');
reset role;
select is((public.load_slice('{dataRequests}'::text[], '{"exportGuardianId":"grd-01"}'::jsonb))->'db'->'dataRequests' @> '[{"id":"drq-t-2"}]'::jsonb
  and jsonb_array_length((public.load_slice('{dataRequests}'::text[], '{"exportGuardianId":"grd-01"}'::jsonb))->'db'->'dataRequests') = 1, true, 'adm_load_slice_data_requests_of_the_export_guardian');
select is((public.load_slice('{}'::text[], '{"callerUserId":"00000000-0000-4000-8000-000000000003"}'::jsonb))->'db'->'callerTwoStep', '{"enrolled": false, "required": false}'::jsonb, 'adm_load_slice_returns_caller_two_step');
select is((public.load_slice('{}'::text[], '{}'::jsonb))->'db'->>'schemaVersion', '11', 'adm_load_slice_schema_version (11 since migration 0017)');

-- ---------------------------------------------------------------- care (0009): absences, pick-up people, pick-ups
-- read like the diary: principal all, teacher own programmes, parent own consented children; accountant and driver nothing
select lives_ok($$select public.persist('pgtap-care', 0, '{"upserts":{
  "leaveRequests":[{"id":"lv-t-1","studentId":"stu-02","guardianId":"grd-01","fromDate":"2026-10-20","toDate":"2026-10-20","reason":"fake","status":"active"},
                   {"id":"lv-t-2","studentId":"stu-04","guardianId":"grd-02","fromDate":"2026-10-21","toDate":"2026-10-21","reason":"","status":"active"}],
  "pickupContacts":[{"id":"pkc-t-1","studentId":"stu-02","name":"Fake Notrealsen","relation":"Aunt","phone":"+91-90000-00398","status":"active"}],
  "pickups":[{"id":"pck-2026-10-02-stu-02","studentId":"stu-02","date":"2026-10-02","kind":"contact","personId":"pkc-t-1","name":null,"note":""}]}}'::jsonb)$$, 'care_persist_writes_the_three_tables');
select throws_ok($$insert into public.pickups (id, doc) values ('pck-x', '{"id":"pck-x","studentId":"stu-02","date":"2026-10-03"}')$$, '23514', null, 'care_pickup_id_names_child_and_day');
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher, Primary A
select is((select count(*)::int from public.leave_requests where student_id = 'stu-02') + (select count(*)::int from public.pickup_contacts where student_id = 'stu-02')
  + (select count(*)::int from public.pickups where student_id = 'stu-02'), 0, 'care_teacher_reads_nothing_of_another_programme');
select ok(exists (select 1 from public.leave_requests where id = 'lv-t-2'), 'care_teacher_reads_own_programme_absences');
reset role;
-- grd-01 (stu-01, stu-02); a fresh token: this user was signed out everywhere above
select tests.as_user_iat('00000000-0000-4000-8000-000000000005', 'aal1', extract(epoch from now())::bigint + 5);
select is((select array_agg(id order by id) from public.leave_requests where id like 'lv-t-%'), array['lv-t-1'], 'care_parent_reads_own_child_absences_only');
select ok(exists (select 1 from public.pickup_contacts where id = 'pkc-t-1') and exists (select 1 from public.pickups where student_id = 'stu-02'), 'care_parent_reads_own_pickup_people_and_log');
select is(public.my_snapshot()->>'schemaVersion', '11', 'care_snapshot_schema_version (11 since migration 0017)');
select ok(public.my_snapshot()->'leaveRequests' @> '[{"id":"lv-t-1"}]'::jsonb and not (public.my_snapshot()->'leaveRequests' @> '[{"id":"lv-t-2"}]'::jsonb), 'care_snapshot_absences_own_only');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is((select count(*)::int from public.leave_requests) + (select count(*)::int from public.pickup_contacts) + (select count(*)::int from public.pickups), 0, 'care_accountant_reads_none');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver
select is((select count(*)::int from public.leave_requests) + (select count(*)::int from public.pickups), 0, 'care_driver_reads_no_absence_reasons_and_no_pickup_log (wave 2: dates via leave_days, pick-up people of the route)');
select throws_ok($$insert into public.leave_requests (id, doc) values ('lv-x', '{"id":"lv-x","studentId":"stu-01","fromDate":"2026-10-20","toDate":"2026-10-20","status":"active"}')$$, '42501', null, 'care_no_client_writes');
reset role;
select is(jsonb_array_length((public.load_slice('{leaveRequests,pickupContacts,pickups}'::text[], '{}'::jsonb))->'db'->'pickupContacts') >= 1, true, 'care_load_slice_returns_the_collections');
select lives_ok($$select public.persist('pgtap-care', 1, '{"deletes":{"pickups":["pck-2026-10-02-stu-02"],"leaveRequests":["lv-t-1"],"pickupContacts":["pkc-t-1"]}}'::jsonb)$$, 'care_retention_may_delete_the_three');
select is((select count(*)::int from public.pickups where id = 'pck-2026-10-02-stu-02') + (select count(*)::int from public.leave_requests where id = 'lv-t-1'), 0, 'care_rows_deleted');

-- ---------------------------------------------------------------- v5 evaluations and signatures (0010)
select lives_ok($$select public.persist('pgtap-v5', 0, '{"upserts":{
  "evaluations":[{"id":"evl-AY2026-27-stu-02","studentId":"stu-02","academicYearId":"AY2026-27","level":"mont2","ratings":{},"status":"draft","revision":1},
                 {"id":"evl-AY2025-26-stu-02","studentId":"stu-02","academicYearId":"AY2025-26","level":"mont1","ratings":{},"status":"published","revision":5}],
  "signatures":[{"id":"sig-t-1","ownerKind":"staff","staffId":"stf-teacher-pa","path":"sig/t-1.png","status":"ready"},
                {"id":"sig-t-2","ownerKind":"director","staffId":null,"path":"sig/t-2.png","status":"ready"}]}}'::jsonb)$$, 'v5_persist_writes_evaluations_and_signatures');
select throws_ok($$insert into public.evaluations (id, doc) values ('evl-x', '{"id":"evl-x","studentId":"stu-02","academicYearId":"AY2026-27","status":"draft"}')$$, '23514', null, 'v5_evaluation_id_names_child_and_year');
select throws_ok($$insert into public.signatures (id, doc) values ('sig-t-3', '{"id":"sig-t-3","ownerKind":"staff","staffId":"stf-teacher-pa","status":"ready"}')$$, '23505', null, 'v5_one_current_signature_per_person');
select lives_ok($$select public.persist('pgtap-v5', 1, '{"upserts":{"signatures":[{"id":"sig-t-3","ownerKind":"staff","staffId":"stf-teacher-pa","path":"sig/t-3.png","status":"ready"},
  {"id":"sig-t-1","ownerKind":"staff","staffId":"stf-teacher-pa","path":"sig/t-1.png","status":"removed"}]}}'::jsonb)$$, 'v5_replacement_in_one_write');
select throws_ok($$select public.persist('pgtap-v5', 2, '{"deletes":{"signatures":["sig-t-1"]}}'::jsonb)$$, '42501', null, 'v5_signatures_never_deleted');
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher, Primary A
select ok(exists (select 1 from public.evaluations where id = 'evl-AY2026-27-stu-04'), 'v5_teacher_reads_own_programme_drafts');
select is((select count(*)::int from public.evaluations where student_id = 'stu-02'), 0, 'v5_teacher_reads_nothing_of_another_programme');
select is((select array_agg(id order by id) from public.signatures), array['sig-t-1', 'sig-t-3'], 'v5_teacher_reads_own_signature_rows_only');
select throws_ok($$insert into public.evaluations (id, doc) values ('evl-AY2026-27-stu-06', '{"id":"evl-AY2026-27-stu-06","studentId":"stu-06","academicYearId":"AY2026-27","status":"draft"}')$$, '42501', null, 'v5_no_client_writes');
reset role;
select tests.as_user_iat('00000000-0000-4000-8000-000000000005', 'aal1', extract(epoch from now())::bigint + 5); -- grd-01 (stu-01, stu-02)
select is((select array_agg(id order by id) from public.evaluations), array['evl-AY2025-26-stu-01', 'evl-AY2025-26-stu-02'], 'v5_parent_reads_published_reports_of_own_children_only');
select ok(public.my_snapshot()->'evaluations' @> '[{"id":"evl-AY2025-26-stu-02"}]'::jsonb and not (public.my_snapshot()->'evaluations' @> '[{"id":"evl-AY2026-27-stu-02"}]'::jsonb), 'v5_snapshot_published_only_for_parents');
select is((select count(*)::int from public.signatures), 0, 'v5_parent_reads_no_signature_rows');
select is(public.my_snapshot()->>'schemaVersion', '11', 'v5_snapshot_schema_version (11 since migration 0017)');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000006'); -- grd-02: another family
select is((select count(*)::int from public.evaluations where student_id in ('stu-01', 'stu-02')), 0, 'v5_another_family_reads_none');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is((select count(*)::int from public.evaluations) + (select count(*)::int from public.signatures), 0, 'v5_accountant_reads_none');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver
select is((select count(*)::int from public.evaluations) + (select count(*)::int from public.signatures), 0, 'v5_driver_reads_none');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select is((select count(*)::int from public.signatures where id like 'sig-t-%'), 3, 'v5_principal_reads_every_signature');
reset role;
select is((select bool_and(x->>'studentId' = 'stu-04') and count(*) > 0 from jsonb_array_elements(public.load_slice('{attendance}'::text[],
  '{"evalAttendance":{"studentId":"stu-04","academicYearId":"AY2026-27"}}'::jsonb)->'db'->'attendance') x), true, 'v5_load_slice_attendance_of_one_child_and_year');
select is((select bool_and(x->>'studentId' in (select id from public.students where program_id = 'prog-primary-a')) and count(*) > 0 from jsonb_array_elements(public.load_slice('{attendance}'::text[],
  '{"evalAttendance":{"programId":"prog-primary-a","academicYearId":"AY2026-27"}}'::jsonb)->'db'->'attendance') x), true, 'v5_load_slice_attendance_of_a_programme');
select is(jsonb_array_length(public.load_slice('{attendance,evaluations}'::text[], '{"evalAttendance":{"none":true}}'::jsonb)->'db'->'attendance'), 0, 'v5_load_slice_no_attendance_for_readers');
select is((select public from storage.buckets where id = 'signatures'), false, 'v5_signatures_bucket_private');
select is((select count(*)::int from pg_policies where schemaname = 'storage' and (qual ilike '%signatures%' or with_check ilike '%signatures%')), 0, 'v5_no_storage_policy_for_signatures');
select is((select array_agg(n.nspname || '.' || p.proname order by 1) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where p.prosecdef and n.nspname in ('public', 'app')), array['app.link_new_auth_user', 'public.end_sessions'], 'v5_definer_list_unchanged');
select lives_ok($$select public.persist('pgtap-v5', 2, '{"deletes":{"evaluations":["evl-AY2025-26-stu-02"]}}'::jsonb)$$, 'v5_retention_may_delete_evaluations');
select is((select count(*)::int from public.evaluations where id = 'evl-AY2025-26-stu-02'), 0, 'v5_evaluation_deleted');
-- every policy evaluates its helpers once per statement (0010): no bare app./auth. call in any USING or WITH CHECK
select is((select count(*)::int from pg_policy pol join pg_class c on c.oid = pol.polrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and (coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || ' ' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), ''))
    ~ '(?<!SELECT )\m(app|auth)\.[a-z_]+\('), 0, 'v5_rls_helpers_once_per_statement');

-- ---------------------------------------------------------------- wave 2 (0011)
select lives_ok($$select public.persist('pgtap-w2', 0, jsonb_build_object('upserts', jsonb_build_object('students', jsonb_build_array(
  (select doc from public.students where id = 'stu-04') || '{"guardianIds":["grd-02"],"healthAlerts":{"allergies":"Fake: egg","medical":""}}'::jsonb))))$$, 'w2_persist_student_with_health_alerts');
select ok((select h.alerts->>'allergies' = 'Fake: egg' from public.student_health h where h.student_id = 'stu-04') and not (select doc ? 'healthAlerts' from public.students where id = 'stu-04'),
  'w2_health_alerts_live_in_student_health_never_in_the_student_doc');
select is((public.load_slice('{students}'::text[], '{}'::jsonb)->'db'->'students') @> '[{"id":"stu-04","healthAlerts":{"allergies":"Fake: egg"}}]'::jsonb, true, 'w2_load_slice_students_carry_health_alerts');
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher, Primary A
select is((select alerts->>'allergies' from public.student_health where student_id = 'stu-04'), 'Fake: egg', 'w2_teacher_reads_own_programme_alerts');
select ok(exists (select 1 from public.trip_child_events) and (select bool_and(s.program_id = 'prog-primary-a') from public.trip_child_events e join public.students s on s.id = e.student_id),
  'w2_teacher_reads_marks_of_own_programme_children_only');
select ok(exists (select 1 from public.trips), 'w2_teacher_reads_the_trips_of_their_children''s_routes');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000006'); -- grd-02
select is(public.my_snapshot()->'students' @> '[{"id":"stu-04","healthAlerts":{"allergies":"Fake: egg"}}]'::jsonb, true, 'w2_parent_snapshot_carries_own_child_alerts');
select is((select count(*)::int from public.leave_days), 0, 'w2_parent_reads_no_leave_days');
reset role;
select lives_ok($$select public.persist('pgtap-w2-care', 0, '{"upserts":{"leaveRequests":[{"id":"lv-w2-1","studentId":"stu-01","guardianId":"grd-01","fromDate":"2099-02-01","toDate":"2099-02-01","reason":"Fake private reason","status":"active"},
  {"id":"lv-w2-2","studentId":"stu-02","guardianId":"grd-01","fromDate":"2099-02-01","toDate":"2099-02-01","reason":"Fake","status":"active"}]}}'::jsonb)$$, 'w2_leave_requests_written');
select is((select array_agg(id order by id) from public.leave_days where id like 'lv-w2-%'), array['lv-w2-1', 'lv-w2-2'], 'w2_leave_days_kept_by_trigger');
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver, route 1 (stu-01 rides it, stu-02 does not)
select is((select array_agg(id order by id) from public.leave_days where id like 'lv-w2-%'), array['lv-w2-1'], 'w2_driver_reads_absence_dates_of_own_route_children');
select ok(public.my_snapshot()->'leaveRequests' @> '[{"id":"lv-w2-1","reason":null}]'::jsonb and position('Fake private reason' in public.my_snapshot()::text) = 0, 'w2_driver_snapshot_absences_without_reasons');
select ok(exists (select 1 from public.pickup_contacts) and (select bool_and(s.route_id = 'route-1') from public.pickup_contacts c join public.students s on s.id = c.student_id),
  'w2_driver_reads_pickup_people_of_own_route_children_only');
reset role;
select is(jsonb_array_length(public.load_slice('{diaryEntries}'::text[], jsonb_build_object('diaryEntryIds', (select jsonb_agg(id) from (select id from public.diary_entries order by id limit 3) x)))->'db'->'diaryEntries'), 3,
  'w2_load_slice_several_diary_entries');
select is((select count(distinct x->>'studentId')::int from jsonb_array_elements(public.load_slice('{observations}'::text[], '{"learningStudentIds":["stu-01","stu-04"]}'::jsonb)->'db'->'observations') x
  where x->>'studentId' in ('stu-01', 'stu-04')), (select count(distinct student_id)::int from public.observations where student_id in ('stu-01', 'stu-04')), 'w2_load_slice_several_learners');
-- closing the teacher's staff record closes their sign-in at once; reopening restores it
select lives_ok($$select public.persist('pgtap-w2-setup', 0, jsonb_build_object('upserts', jsonb_build_object('staff', jsonb_build_array(
  (select doc from public.staff where id = 'stf-teacher-pa') || '{"active":false}'::jsonb))))$$, 'w2_staff_closed');
select tests.as_user('00000000-0000-4000-8000-000000000002');
select ok(app.my_role() is null and (select count(*) from public.students) = 0, 'w2_closed_staff_reads_nothing');
select is(public.my_snapshot()->>'status', 'revoked', 'w2_closed_staff_snapshot_revoked');
reset role;
select lives_ok($$select public.persist('pgtap-w2-setup', 1, jsonb_build_object('upserts', jsonb_build_object('staff', jsonb_build_array(
  (select doc from public.staff where id = 'stf-teacher-pa') - 'active'))))$$, 'w2_staff_reopened');
select tests.as_user('00000000-0000-4000-8000-000000000002');
select is(app.my_role(), 'teacher', 'w2_reopened_staff_reads_again');
reset role;

-- notice attachments (#12 #84): staged rows are the uploader's; parents read the attached files of their notices until withdrawn
select lives_ok($$select public.persist('pgtap-w2-msg', 0, jsonb_build_object('upserts', jsonb_build_object('noticeFiles', jsonb_build_array(
  jsonb_build_object('id', 'nfl-t-1', 'noticeId', null, 'name', 'a.pdf', 'mime', 'application/pdf', 'path', 'ntc/t-1.pdf', 'status', 'staged', 'uploadedBy', 'stf-teacher-pa'),
  jsonb_build_object('id', 'nfl-t-2', 'noticeId', (select n.id from public.notices n where n.doc->'audience'->>'scope' = 'school' order by n.id limit 1), 'name', 'b.pdf',
    'mime', 'application/pdf', 'path', 'ntc/t-2.pdf', 'status', 'attached', 'uploadedBy', 'stf-principal')))))$$, 'w2_persist_writes_notice_files');
select throws_ok($$insert into public.notice_files (id, doc) values ('nfl-x', '{"id":"nfl-x","status":"attached","uploadedBy":"stf-principal"}')$$, '23514', null, 'w2_an_attached_file_names_its_notice');
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher-pa
select is((select array_agg(id order by id) from public.notice_files where id like 'nfl-t-%'), array['nfl-t-1', 'nfl-t-2'], 'w2_teacher_reads_own_staged_and_school_notice_files');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is((select array_agg(id order by id) from public.notice_files where id like 'nfl-t-%'), array['nfl-t-2'], 'w2_accountant_reads_no_staged_file');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000006'); -- grd-02: received every school notice
select is((select array_agg(id order by id) from public.notice_files where id like 'nfl-t-%'), array['nfl-t-2'], 'w2_parent_reads_attached_files_of_own_notices');
select ok(public.my_snapshot()->'noticeFiles' @> '[{"id":"nfl-t-2"}]'::jsonb and not (public.my_snapshot()->'noticeFiles'->0 ? 'path'), 'w2_snapshot_notice_files_without_paths');
reset role;
update public.notices set doc = doc || '{"withdrawnAt":"2026-10-24T05:00:00.000Z"}'::jsonb where id = (select doc->>'noticeId' from public.notice_files where id = 'nfl-t-2');
select tests.as_user('00000000-0000-4000-8000-000000000006');
select is((select count(*)::int from public.notice_files where id = 'nfl-t-2'), 0, 'w2_parent_reads_no_file_of_a_withdrawn_notice');
reset role;
select is((select public from storage.buckets where id = 'notice-files'), false, 'w2_notice_files_bucket_private');
select throws_ok($$select public.persist('pgtap-w2-msg', 1, '{"deletes":{"noticeFiles":["nfl-t-1"]}}'::jsonb)$$, '42501', null, 'w2_notice_files_never_deleted');

-- conversations with the office (#11), UPI claims (#81), meeting slots (#88)
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher-pa
select is((select count(*)::int from public.threads where doc ? 'to'), 0, 'w2_teacher_reads_no_office_conversation');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select ok((select count(*) from public.threads) > 0 and (select bool_and(doc->>'to' = 'accountant') from public.threads), 'w2_accountant_reads_fee_office_conversations_only');
select ok(exists (select 1 from public.messages), 'w2_accountant_reads_their_messages');
reset role;
select lives_ok($$select public.persist('pgtap-w2-ledger', 0, jsonb_build_object('upserts', jsonb_build_object('paymentClaims', jsonb_build_array(
  jsonb_build_object('id', 'upc-t-1', 'studentId', 'stu-04', 'guardianId', 'grd-02', 'invoiceIds', '[]'::jsonb, 'amountPaise', 100, 'reference', 'FAKE00001', 'status', 'pending')))))$$,
  'w2_persist_writes_payment_claims');
select tests.as_user('00000000-0000-4000-8000-000000000006'); -- grd-02
select is((select array_agg(id) from public.payment_claims), array['upc-t-1'], 'w2_parent_reads_own_children_claims_only');
select ok((select count(*) from public.ptm_slots) > 0 and (select count(*) from public.ptm_bookings) = 0, 'w2_parent_reads_slots_of_their_programme_but_not_who_booked');
select ok(public.my_snapshot()->'ptmSlots' @> '[{"booked":true,"booking":null}]'::jsonb, 'w2_parent_snapshot_says_taken_never_by_whom');
reset role;
select tests.as_user_iat('00000000-0000-4000-8000-000000000005', 'aal1', extract(epoch from now())::bigint + 5); -- grd-01: Neel's booking
select is((select count(*)::int from public.ptm_bookings where student_id = 'stu-01'), 1, 'w2_parent_reads_own_booking');
select is((select count(*)::int from public.payment_claims), 0, 'w2_another_family_reads_no_claim');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher-pa
select ok(exists (select 1 from public.ptm_bookings), 'w2_teacher_reads_bookings_of_own_programme');
select is((select count(*)::int from public.payment_claims), 0, 'w2_teacher_reads_no_claim');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver
select is((select count(*)::int from public.ptm_slots) + (select count(*)::int from public.ptm_bookings) + (select count(*)::int from public.payment_claims), 0, 'w2_driver_reads_none_of_these');
reset role;
select throws_ok($$insert into public.ptm_slots (id, doc) values ('ptm-x', '{"id":"ptm-x","programId":"prog-primary-a","date":"2099-01-01","booking":{"studentId":"stu-01"}}')$$, '23514', null, 'w2_a_slot_row_never_holds_its_booking');
select is(jsonb_array_length(public.load_slice('{ptmSlots}'::text[], '{}'::jsonb)->'db'->'ptmSlots') > 0
  and (public.load_slice('{ptmSlots}'::text[], '{}'::jsonb)->'db'->'ptmSlots') @> '[{"booking":{"studentId":"stu-01"}}]'::jsonb, true, 'w2_load_slice_slots_carry_their_bookings');
select lives_ok($$select public.persist('pgtap-w2-care', 1, jsonb_build_object('deletes', jsonb_build_object('ptmSlots', (select jsonb_agg(slot_id) from public.ptm_bookings where student_id = 'stu-01'))))$$, 'w2_retention_may_delete_slots');
select is((select count(*)::int from public.ptm_bookings where student_id = 'stu-01'), 0, 'w2_booking_deleted_with_its_slot');

-- privacy notice v3 (#94), v4 since 0013: consents at the current version count, the photo-consent flags were judged against it
select ok((select ok from public.photo_consent_flags where student_id = 'stu-03') and (select count(*) from public.consents where doc->>'version' = app.consent_version()) > 0, 'w2_photo_flags_follow_the_current_notice');

-- ---------------------------------------------------------------- staff leave (0012, schema v6)
-- Seed: three leave types; requests of stf-teacher-float (approved), stf-teacher-pa and stf-accountant (pending),
-- stf-driver-1 (rejected); one adjustment for stf-teacher-pb.
reset role;
select is((select count(*)::int from public.staff_leave_days), (select count(*)::int from public.staff_leave_requests), 'hr_every_request_has_its_dates_row');
select ok(not exists (select 1 from public.staff_leave_days where doc->>'reason' is not null or doc->>'decisionNote' is not null), 'hr_dates_rows_never_hold_a_reason_or_note');
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select is((select count(*)::int from public.leave_types), 3, 'hr_principal_reads_leave_types');
select is((select count(distinct staff_id)::int from public.staff_leave_requests), 4, 'hr_principal_reads_every_staff_members_requests');
select is((select count(*)::int from public.leave_adjustments), 1, 'hr_principal_reads_adjustments');
select is(jsonb_array_length(public.my_snapshot()->'staffLeaveRequests'), 4, 'hr_principal_snapshot_has_all_requests');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher-pa
select is((select count(*)::int from public.leave_types), 3, 'hr_teacher_reads_leave_types');
select is((select array_agg(distinct staff_id) from public.staff_leave_requests), array['stf-teacher-pa'], 'hr_teacher_reads_only_own_requests');
select is((select count(*)::int from public.leave_adjustments) + (select count(*)::int from public.staff_leave_days), 0, 'hr_teacher_reads_no_colleague_adjustment_or_dates');
select ok(not (public.my_snapshot()->'staffLeaveRequests') @> '[{"staffId":"stf-teacher-float"}]'::jsonb and jsonb_array_length(public.my_snapshot()->'staffLeaveRequests') = 1, 'hr_teacher_snapshot_has_only_own_leave');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver
select is((select array_agg(distinct staff_id) from public.staff_leave_requests), array['stf-driver-1'], 'hr_driver_reads_only_own_requests');
select is((select count(*)::int from public.staff_leave_days), 0, 'hr_driver_reads_no_dates_rows');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is((select array_agg(distinct staff_id) from public.staff_leave_requests), array['stf-accountant'], 'hr_accountant_reads_only_own_requests_in_full');
select is((select array_agg(distinct status) from public.staff_leave_days), array['approved'], 'hr_accountant_reads_approved_dates_only');
select ok((public.my_snapshot()->'staffLeaveRequests') @> '[{"staffId":"stf-teacher-float","status":"approved","reason":null}]'::jsonb, 'hr_accountant_snapshot_has_colleagues_approved_leave_without_reason');
select ok(not exists (select 1 from jsonb_array_elements(public.my_snapshot()->'staffLeaveRequests') x where x->>'staffId' <> 'stf-accountant' and (x->>'status' <> 'approved' or x->>'reason' is not null)), 'hr_accountant_snapshot_has_no_pending_or_rejected_leave_of_others_and_no_reasons');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000006'); -- parent
select is((select count(*)::int from public.leave_types) + (select count(*)::int from public.staff_leave_requests) + (select count(*)::int from public.leave_adjustments) + (select count(*)::int from public.staff_leave_days), 0, 'hr_parent_reads_nothing_of_staff_leave');
select is(public.my_snapshot()->'staffLeaveRequests', '[]'::jsonb, 'hr_parent_snapshot_has_no_staff_leave');
select throws_ok($$insert into public.staff_leave_requests (id, doc) values ('slv-x', '{}')$$, '42501', null, 'hr_signed_in_user_cannot_write_leave');
reset role;
select is((public.load_slice('{leaveTypes,staffLeaveRequests,leaveAdjustments}'::text[], '{}'::jsonb))->'db'->>'schemaVersion', '11', 'hr_load_slice_schema_version (11 since migration 0017)');
select is(jsonb_array_length(public.load_slice('{leaveTypes,staffLeaveRequests,leaveAdjustments}'::text[], '{}'::jsonb)->'db'->'staffLeaveRequests'), 4, 'hr_load_slice_loads_requests_whole');
select throws_ok($$select public.persist('pgtap-hr', 0, jsonb_build_object('deletes', jsonb_build_object('staffLeaveRequests', jsonb_build_array('slv-none'))))$$, null, null, 'hr_persist_refuses_deleting_leave_records');
select throws_ok($$insert into public.staff_leave_requests (id, doc) values ('slv-bad', '{"id":"slv-bad","staffId":"stf-principal","fromDate":"2099-01-01","toDate":"2099-01-01","status":"maybe"}')$$, '23514', null, 'hr_request_status_is_checked');

-- ---------------------------------------------------------------- batch 2 (0013, schema v7): medicines, staff documents, notice v4
-- Seed: three medicines for Primary A children of grd-03, grd-15 and grd-05 (one stopped) with a few doses; eight staff
-- documents (principal 1, teacher-pa 2, teacher-toddler 1, teacher-pb 1, accountant 1, driver-1 2; driver-2 none).
reset role;
select is(app.consent_version(), 'v6', 'b2_consent_version_is_current (v4 in 0013: medicines; v5 since 0015; v6 since 0017)');
select ok((select count(*) from public.consents where doc->>'version' = app.consent_version()) > 0 and (select ok from public.photo_consent_flags where student_id = 'stu-03'), 'b2_photo_flags_follow_the_current_notice');
select is((public.load_slice('{medAuthorisations,medDoses,staffDocuments}'::text[], '{}'::jsonb))->'db'->>'schemaVersion', '11', 'b2_load_slice_schema_version (11 since migration 0017)');
select is(jsonb_array_length(public.load_slice('{medAuthorisations}'::text[], '{}'::jsonb)->'db'->'medAuthorisations'), 3, 'b2_load_slice_loads_medicines_whole');
select lives_ok($$select public.persist('pgtap-med', 0, '{"upserts":{"medAuthorisations":[{"id":"med-t-1","studentId":"stu-04","guardianId":"grd-02","medicine":"Fake syrup","dose":"5 ml","route":"mouth","schedule":{"kind":"times","times":["09:30"]},"fromDate":"2026-10-01","toDate":"2099-01-01","storage":"","declaredAt":"2026-10-01T03:00:00.000Z","status":"active","createdAt":"2026-10-01T03:00:00.000Z","stoppedAt":null,"stoppedBy":null}],
  "medDoses":[{"id":"mdd-t-1","authId":"med-t-1","studentId":"stu-04","date":"2026-10-01","time":"09:35","slot":"09:30","outcome":"given","dose":"5 ml","reason":null,"givenBy":"stf-teacher-pa","witnessId":null,"note":"","recordedAt":"2026-10-01T04:05:00.000Z"}]}}'::jsonb)$$, 'b2_persist_writes_medicines');
select throws_ok($$insert into public.med_authorisations (id, doc) values ('med-bad', '{"id":"med-bad","studentId":"stu-04","status":"paused"}')$$, '23514', null, 'b2_medicine_status_is_checked');
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select is((select count(*)::int from public.med_authorisations), 4, 'b2_principal_reads_every_medicine');
select ok((select count(*) from public.med_doses) > 0, 'b2_principal_reads_doses');
select is(jsonb_array_length(public.my_snapshot()->'medAuthorisations'), 4, 'b2_principal_snapshot_has_every_medicine');
select is(public.my_snapshot()->>'schemaVersion', '11', 'b2_snapshot_schema_version (11 since migration 0017)');
select is((select count(*)::int from public.staff_documents), 8, 'b2_principal_reads_every_staff_document');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher-pa
select is((select count(*)::int from public.med_authorisations), 4, 'b2_teacher_reads_own_programme_medicines');
select ok((select count(*) from public.med_doses where student_id = 'stu-04') = 1, 'b2_teacher_reads_own_programme_doses');
select is((select array_agg(distinct staff_id) from public.staff_documents), array['stf-teacher-pa'], 'b2_teacher_reads_only_own_staff_documents');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000006'); -- parent grd-02 (stu-03, stu-04)
select is((select array_agg(distinct student_id) from public.med_authorisations), array['stu-04'], 'b2_parent_reads_only_own_childs_medicines');
select is((select array_agg(id) from public.med_doses), array['mdd-t-1'], 'b2_parent_reads_only_own_childs_doses');
select is(jsonb_array_length(public.my_snapshot()->'medAuthorisations'), 1, 'b2_parent_snapshot_has_own_medicine_only');
select is((select count(*)::int from public.staff_documents), 0, 'b2_parent_reads_no_staff_document');
select throws_ok($$insert into public.med_doses (id, doc) values ('mdd-x', '{}')$$, '42501', null, 'b2_signed_in_user_cannot_write_a_dose');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is((select count(*)::int from public.med_authorisations) + (select count(*)::int from public.med_doses), 0, 'b2_accountant_reads_no_medicine');
select is((select array_agg(distinct staff_id) from public.staff_documents), array['stf-accountant'], 'b2_accountant_reads_only_own_staff_documents');
select is((select count(*)::int from public.audit_log where entity in ('staffDocument', 'medication')), 0, 'b2_accountant_reads_no_staff_document_or_medicine_audit');
select is((select count(*)::int from public.audit_log where entity in ('appUser', 'staffLeave', 'leaveAdjustment')), 0, 'b2_accountant_audit_keeps_0012_exclusions');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver-1
select is((select count(*)::int from public.med_authorisations) + (select count(*)::int from public.med_doses), 0, 'b2_driver_reads_no_medicine');
select is((select array_agg(distinct staff_id) from public.staff_documents), array['stf-driver-1'], 'b2_driver_reads_only_own_staff_documents');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001');
select ok((select count(*) from public.audit_log where entity = 'staffDocument') > 0 and (select count(*) from public.audit_log where entity = 'medication') > 0, 'b2_principal_reads_staff_document_and_medicine_audit');
reset role;
select throws_ok($$insert into public.staff_documents (id, doc) values ('sdc-bad', '{"id":"sdc-bad","staffId":"stf-driver-2","type":"drivingLicence","refLast4":"KA0120201234","status":"active"}')$$, '23514', null, 'b2_staff_document_never_holds_more_than_4_characters');
select throws_ok($$select public.persist('pgtap-sd', 0, '{"deletes":{"staffDocuments":["sdc-none"]}}'::jsonb)$$, null, null, 'b2_persist_refuses_deleting_staff_documents');
select lives_ok($$select public.persist('pgtap-med', 1, '{"deletes":{"medDoses":["mdd-t-1"],"medAuthorisations":["med-t-1"]}}'::jsonb)$$, 'b2_retention_may_delete_medicines');
select is((select count(*)::int from public.med_authorisations where id = 'med-t-1') + (select count(*)::int from public.med_doses where id = 'mdd-t-1'), 0, 'b2_medicine_and_dose_deleted');

-- ---------------------------------------------------------------- Phase 4 (0014, schema v8): enquiries, inventory, "please send" received
-- Seed: seven enquiries (one declined); eight inventory items (whole school 2, Primary A 3, Primary B 1, Toddler 2) with
-- nine movements (whole school 4, Primary A 2, Primary B 1, Toddler 2); a received "please send" of stu-06 (Primary A).
reset role;
select is((public.load_slice('{enquiries,inventoryItems,inventoryMovements}'::text[], '{}'::jsonb))->'db'->>'schemaVersion', '11', 'p4_load_slice_schema_version (11 since migration 0017)');
select is(jsonb_array_length(public.load_slice('{enquiries}'::text[], '{}'::jsonb)->'db'->'enquiries'), 7, 'p4_load_slice_loads_enquiries_whole');
select lives_ok($$select public.persist('pgtap-p4', 0, '{"upserts":{"enquiries":[{"id":"enq-t-1","enquirerName":"Fake Demoson","relationship":"Mother","phone":"+91-90000-00599","email":"","childFirstName":"Fake","childDob":"2024-01-01","programId":"prog-primary-a","startMonth":"2027-06","source":"phone","notes":"","enquiredOn":"2026-10-01","status":"new","visitDate":null,"visitTime":null,"studentId":null,"activity":[],"createdBy":"stf-principal","createdAt":"2026-10-01T03:00:00.000Z","updatedAt":"2026-10-01T03:00:00.000Z","updatedOn":"2026-10-01","closedOn":null}],
  "inventoryItems":[{"id":"inv-t-1","name":"Fake beads","kind":"material","programId":"prog-primary-b","quantity":2,"unit":"sets","reorderLevel":null,"condition":"good","location":"","note":"","status":"active","createdBy":"stf-principal","createdAt":"2026-10-01T03:00:00.000Z","updatedAt":"2026-10-01T03:00:00.000Z","updatedBy":"stf-principal"}],
  "inventoryMovements":[{"id":"ivm-t-1","itemId":"inv-t-1","kind":"in","reason":"purchase","quantity":1,"condition":null,"before":1,"after":2,"date":"2026-10-01","note":"","by":"stf-principal","byRole":"admin","at":"2026-10-01T03:00:00.000Z"}]}}'::jsonb)$$, 'p4_persist_writes_enquiries_and_inventory');
select throws_ok($$insert into public.enquiries (id, doc) values ('enq-bad', '{"id":"enq-bad","programId":"prog-primary-a","status":"maybe"}')$$, '23514', null, 'p4_enquiry_status_is_checked');
select throws_ok($$insert into public.enquiries (id, doc) values ('enq-bad2', '{"id":"enq-bad2","programId":"prog-primary-a","status":"admitted","studentId":"stu-01","enquirerName":"Fake Demoson","phone":"+91-90000-00598"}')$$, '23514', null, 'p4_admitted_enquiry_keeps_only_the_link');
select throws_ok($$insert into public.inventory_items (id, doc) values ('inv-bad', '{"id":"inv-bad","status":"active","quantity":-1}')$$, '23514', null, 'p4_inventory_quantity_never_below_zero');
select throws_ok($$insert into public.inventory_movements (id, doc) values ('ivm-bad', '{"id":"ivm-bad","itemId":"inv-none"}')$$, '23503', null, 'p4_movement_needs_its_item');
select ok(exists (select 1 from public.diary_entries where doc->>'type' = 'needs' and doc->>'receivedAt' is not null and doc->>'receivedBy' = 'stf-teacher-pa'), 'p4_please_send_received_is_kept_in_the_diary_doc');
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select is((select count(*)::int from public.enquiries), 8, 'p4_principal_reads_every_enquiry');
select is((select count(*)::int from public.inventory_items), 9, 'p4_principal_reads_every_item');
select is((select count(*)::int from public.inventory_movements), 10, 'p4_principal_reads_every_movement');
select is(public.my_snapshot()->>'schemaVersion', '11', 'p4_snapshot_schema_version (11 since migration 0017)');
select is(jsonb_array_length(public.my_snapshot()->'enquiries'), 8, 'p4_principal_snapshot_has_every_enquiry');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is((select count(*)::int from public.enquiries), 8, 'p4_accountant_reads_every_enquiry');
select is((select count(*)::int from public.inventory_items) + (select count(*)::int from public.inventory_movements), 19, 'p4_accountant_reads_the_whole_inventory');
select ok((select count(*) from public.audit_log where entity = 'enquiry') > 0 and (select count(*) from public.audit_log where entity = 'inventory') > 0, 'p4_accountant_reads_enquiry_and_inventory_audit');
select is((select count(*)::int from public.audit_log where entity in ('appUser', 'staffLeave', 'leaveAdjustment', 'staffDocument', 'medication')), 0, 'p4_accountant_audit_keeps_0013_exclusions');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher-pa (Primary A)
select is((select count(*)::int from public.enquiries), 0, 'p4_teacher_reads_no_enquiry');
select is(public.my_snapshot()->'enquiries', '[]'::jsonb, 'p4_teacher_snapshot_has_no_enquiry');
select is((select array_agg(distinct coalesce(program_id, 'school') order by coalesce(program_id, 'school')) from public.inventory_items), array['prog-primary-a', 'school'], 'p4_teacher_reads_own_programme_and_whole_school_items');
select is((select count(*)::int from public.inventory_items), 5, 'p4_teacher_reads_five_items');
select is((select count(*)::int from public.inventory_movements), 6, 'p4_teacher_reads_only_those_items_movements');
select ok((select bool_and(doc->>'receivedAt' is not null) from public.diary_entries where doc->>'type' = 'needs' and student_id = 'stu-06'), 'p4_teacher_reads_the_received_please_send');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000006'); -- parent grd-02
select is((select count(*)::int from public.enquiries) + (select count(*)::int from public.inventory_items) + (select count(*)::int from public.inventory_movements), 0, 'p4_parent_reads_no_enquiry_or_inventory');
select is(public.my_snapshot()->'inventoryItems', '[]'::jsonb, 'p4_parent_snapshot_has_no_inventory');
select throws_ok($$insert into public.enquiries (id, doc) values ('enq-x', '{}')$$, '42501', null, 'p4_signed_in_user_cannot_write_an_enquiry');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver-1
select is((select count(*)::int from public.enquiries) + (select count(*)::int from public.inventory_items) + (select count(*)::int from public.inventory_movements), 0, 'p4_driver_reads_no_enquiry_or_inventory');
select throws_ok($$insert into public.inventory_movements (id, doc) values ('ivm-x', '{}')$$, '42501', null, 'p4_signed_in_user_cannot_write_a_movement');
reset role;
select throws_ok($$select public.persist('pgtap-p4x', 0, '{"deletes":{"inventoryItems":["inv-t-1"]}}'::jsonb)$$, null, null, 'p4_persist_refuses_deleting_inventory');
select lives_ok($$select public.persist('pgtap-p4', 1, '{"deletes":{"enquiries":["enq-t-1"]}}'::jsonb)$$, 'p4_retention_may_delete_enquiries');
select is((select count(*)::int from public.enquiries where id = 'enq-t-1'), 0, 'p4_enquiry_deleted');

-- ---------------------------------------------------------------- Phase 5 (0015, schema v9): incidents, permission slips, menu, staff attendance, cover, notice v5
-- Seed: three incidents (stu-04 bump shared and acknowledged; stu-01 bite shared, not acknowledged; stu-05 no injury, not
-- reviewed); two requests (whole-school permission; Primary A RSVP) with four answers (grd-02: stu-03, stu-04 twice;
-- grd-01: stu-01); three menu weeks; 25 staff attendance rows (every staff member on three days, teacher-pa today too);
-- one cover row (Primary B, stf-teacher-pb covering stf-teacher-float).
reset role;
select is(app.consent_version(), 'v6', 'p5_consent_version_is_current (0015: v5, incidents and permission slips; 0017: v6)');
select ok((select count(*) from public.consents where doc->>'version' = 'v6') > 0 and (select ok from public.photo_consent_flags where student_id = 'stu-03'), 'p5_photo_flags_follow_the_current_notice');
select is((public.load_slice('{incidents,slips,slipReplies,menuWeeks,staffAttendance,coverAssignments}'::text[], '{}'::jsonb))->'db'->>'schemaVersion', '11', 'p5_load_slice_schema_version (11 since migration 0017)');
select is(jsonb_array_length(public.load_slice('{staffAttendance}'::text[], '{}'::jsonb)->'db'->'staffAttendance'), 25, 'p5_load_slice_loads_staff_attendance_whole');
select lives_ok($$select public.persist('pgtap-p5', 0, '{"upserts":{
  "incidents":[{"id":"inc-t-1","kind":"incident","studentId":"stu-04","date":"2026-10-01","time":"10:00","place":"Garden","what":"Fake test incident","injury":"none","firstAid":"","firstAidBy":null,"witnesses":[],"parentPhonedAt":null,"followUp":"","sharedAt":null,"reviewedAt":null,"reviewedBy":null,"ackAt":null,"ackBy":null,"ackComment":"","recordedBy":"stf-teacher-pa","recordedAt":"2026-10-01T04:40:00.000Z"}],
  "slips":[{"id":"slp-t-1","title":"Fake test walk","details":"","eventDate":null,"calendarEventId":null,"programIds":["prog-toddler"],"kind":"permission","replyBy":"2099-01-01","status":"open","createdBy":"stf-teacher-toddler","createdByRole":"teacher","createdAt":"2026-10-01T03:00:00.000Z","closedAt":null}],
  "slipReplies":[{"id":"slr-slp-t-1-stu-03","slipId":"slp-t-1","studentId":"stu-03","guardianId":"grd-02","answer":"yes","attending":null,"note":"","at":"2026-10-01T05:00:00.000Z","changes":0}],
  "coverAssignments":[{"id":"cov-2099-01-05-prog-primary-a","date":"2099-01-05","programId":"prog-primary-a","absentStaffId":"stf-teacher-pa","coverStaffId":"stf-teacher-toddler","note":"","status":"active","by":"stf-principal","at":"2026-10-01T03:00:00.000Z"}]}}'::jsonb)$$, 'p5_persist_writes_the_v9_collections');
select throws_ok($$insert into public.incidents (id, doc) values ('inc-bad', '{"id":"inc-bad","studentId":"stu-04","injury":"broken"}')$$, '23514', null, 'p5_incident_injury_is_checked');
select throws_ok($$insert into public.incidents (id, doc) values ('inc-bad2', '{"id":"inc-bad2","studentId":"stu-04","injury":"none","sharedAt":null,"ackAt":"2026-10-01T05:00:00.000Z"}')$$, '23514', null, 'p5_incident_acknowledged_only_once_shared');
select throws_ok($$insert into public.slip_replies (id, doc) values ('slr-x', '{"id":"slr-x","slipId":"slp-t-1","studentId":"stu-04"}')$$, '23514', null, 'p5_answer_id_names_request_and_child');
select throws_ok($$insert into public.slip_replies (id, doc) values ('slr-slp-none-stu-04', '{"id":"slr-slp-none-stu-04","slipId":"slp-none","studentId":"stu-04"}')$$, '23503', null, 'p5_answer_needs_its_request');
select throws_ok($$insert into public.staff_attendance (id, doc) values ('sat-2099-01-05-stf-driver-2', '{"id":"sat-2099-01-05-stf-driver-2","staffId":"stf-driver-2","date":"2099-01-05","status":"sleeping"}')$$, '23514', null, 'p5_staff_attendance_status_is_checked');
select throws_ok($$insert into public.cover_assignments (id, doc) values ('cov-x', '{"id":"cov-x","date":"2099-01-05","programId":"prog-primary-b","coverStaffId":"stf-teacher-pa"}')$$, '23514', null, 'p5_cover_id_names_day_and_programme');
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select is((select count(*)::int from public.incidents), 4, 'p5_principal_reads_every_incident');
select is((select count(*)::int from public.slips) || '/' || (select count(*)::int from public.slip_replies), '3/5', 'p5_principal_reads_every_request_and_answer');
select is((select count(*)::int from public.staff_attendance), 25, 'p5_principal_reads_all_staff_attendance');
select is((select count(*)::int from public.cover_assignments), 2, 'p5_principal_reads_every_cover');
select is(public.my_snapshot()->>'schemaVersion', '11', 'p5_snapshot_schema_version (11 since migration 0017)');
select is(jsonb_array_length(public.my_snapshot()->'incidents'), 4, 'p5_principal_snapshot_has_every_incident');
select ok((select count(*) from public.audit_log where entity = 'incident') > 0, 'p5_principal_reads_incident_audit');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher-pa (Primary A)
select is((select array_agg(distinct student_id order by student_id) from public.incidents), array['stu-01', 'stu-04'], 'p5_teacher_reads_own_programme_incidents_shared_or_not');
select is((select count(*)::int from public.incidents), 3, 'p5_teacher_reads_three_incidents');
select is((select count(*)::int from public.slips), 2, 'p5_teacher_reads_whole_school_and_own_programme_requests');
select ok(not exists (select 1 from public.slip_replies r join public.students s on s.id = r.student_id where s.program_id <> 'prog-primary-a'), 'p5_teacher_reads_only_own_programme_answers');
select is((select count(*)::int from public.slip_replies), 3, 'p5_teacher_reads_three_answers');
select is((select count(*)::int from public.menu_weeks), 3, 'p5_teacher_reads_the_menu');
select is((select array_agg(distinct staff_id) from public.staff_attendance), array['stf-teacher-pa'], 'p5_teacher_reads_only_own_attendance');
select is((select array_agg(id) from public.cover_assignments), array['cov-2099-01-05-prog-primary-a'], 'p5_teacher_reads_the_cover_of_their_own_absence_only');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is((select count(*)::int from public.incidents) + (select count(*)::int from public.slips) + (select count(*)::int from public.slip_replies) + (select count(*)::int from public.cover_assignments), 0, 'p5_accountant_reads_no_incident_request_answer_or_cover');
select is((select count(*)::int from public.staff_attendance), 0, 'p5_accountant_reads_no_staff_attendance_row (0016: the counts come from staff_attendance_days)');
select is((select count(*)::int from public.menu_weeks), 3, 'p5_accountant_reads_the_menu');
select is((select count(*)::int from public.audit_log where entity = 'incident'), 0, 'p5_accountant_reads_no_incident_audit');
select is((select count(*)::int from public.audit_log where entity in ('appUser', 'staffLeave', 'leaveAdjustment', 'staffDocument', 'medication')), 0, 'p5_accountant_audit_keeps_0013_exclusions');
select ok((select count(*) from public.audit_log where entity = 'slip') > 0, 'p5_accountant_reads_other_new_audit');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver-1
select is((select count(*)::int from public.incidents) + (select count(*)::int from public.slips) + (select count(*)::int from public.slip_replies) + (select count(*)::int from public.menu_weeks) + (select count(*)::int from public.cover_assignments), 0, 'p5_driver_reads_no_incident_request_menu_or_cover');
select is((select array_agg(distinct staff_id) from public.staff_attendance), array['stf-driver-1'], 'p5_driver_reads_only_own_attendance');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000006'); -- parent grd-02 (stu-03 Toddler, stu-04 Primary A)
select is((select array_agg(student_id) from public.incidents), array['stu-04'], 'p5_parent_reads_only_shared_reports_of_own_children');
select is((select count(*)::int from public.slips), 3, 'p5_parent_reads_requests_that_go_to_their_children');
select is((select array_agg(distinct student_id order by student_id) from public.slip_replies), array['stu-03', 'stu-04'], 'p5_parent_reads_own_childrens_answers');
select is((select count(*)::int from public.menu_weeks), 3, 'p5_parent_reads_the_menu');
select is((select count(*)::int from public.staff_attendance) + (select count(*)::int from public.cover_assignments), 0, 'p5_parent_reads_no_staff_attendance_or_cover');
select is(jsonb_array_length(public.my_snapshot()->'incidents'), 1, 'p5_parent_snapshot_has_own_shared_report_only');
select throws_ok($$insert into public.slip_replies (id, doc) values ('slr-x', '{}')$$, '42501', null, 'p5_signed_in_user_cannot_write_an_answer');
reset role;
-- parent grd-01 (stu-01 Primary A, stu-02 Primary B); a fresh token: this user was signed out everywhere above
select tests.as_user_iat('00000000-0000-4000-8000-000000000005', 'aal1', extract(epoch from now())::bigint + 5);
select is((select count(*)::int from public.slips), 2, 'p5_other_parent_reads_no_toddler_request');
select is((select array_agg(student_id) from public.slip_replies), array['stu-01'], 'p5_other_parent_reads_only_own_answer');
reset role;
select throws_ok($$select public.persist('pgtap-p5x', 0, '{"deletes":{"staffAttendance":["sat-none"]}}'::jsonb)$$, null, null, 'p5_persist_refuses_deleting_staff_attendance');
select lives_ok($$select public.persist('pgtap-p5', 1, '{"deletes":{"slipReplies":["slr-slp-t-1-stu-03"],"incidents":["inc-t-1"]}}'::jsonb)$$, 'p5_retention_may_delete_incidents_and_answers');
select is((select count(*)::int from public.incidents where id = 'inc-t-1') + (select count(*)::int from public.slip_replies where id = 'slr-slp-t-1-stu-03'), 0, 'p5_incident_and_answer_deleted');

-- ---------------------------------------------------------------- Phase 6B (0016, schema v10): accountant attendance days, scheduled notices, staff circulars, contact requests
-- Seed: one staff circular from the principal to every other active staff member (7 staff receipts; teacher-pa read and
-- acknowledged it); one school-wide notice the principal scheduled two days ahead (a draft: no receipts); one open
-- contact-details request (grd-05). Added here: a draft to stu-04 written by the Toddler teacher, and an open request of grd-02.
reset role;
select is((select count(*)::int from public.staff_attendance_days), (select count(*)::int from public.staff_attendance), 'p6_attendance_days_mirror_every_attendance_row');
select is((select array_agg(column_name::text order by column_name::text) from information_schema.columns where table_schema = 'public' and table_name = 'staff_attendance_days'),
  array['date', 'doc', 'id', 'staff_id', 'status'], 'p6_attendance_days_carry_no_note_or_correction');
select ok(not exists (select 1 from public.staff_attendance_days, jsonb_object_keys(doc) k where k not in ('id', 'staffId', 'date', 'status')), 'p6_attendance_days_doc_is_date_and_status_only');
select set_config('tests.p6_days', (select string_agg(staff_id || ':' || date || ':' || status, ',' order by id) from public.staff_attendance), true);
select is((select count(*)::int from public.notice_staff_receipts), 7, 'p6_seed_circular_reached_seven_staff');
select is((select count(*)::int from public.notices where doc->>'sendAt' is not null and doc->>'sentAt' is null), 1, 'p6_seed_has_one_draft');
select is((select count(*)::int from public.notice_receipts r join public.notices n on n.id = r.notice_id where n.doc->>'sentAt' is null and n.doc->>'sendAt' is not null), 0, 'p6_a_draft_has_no_family_receipt');
select is((select count(*)::int from public.notice_receipts r join public.notices n on n.id = r.notice_id where n.doc->'audience'->>'scope' = 'staff'), 0, 'p6_a_circular_has_no_family_receipt');
select throws_ok($$insert into public.notice_staff_receipts (id, doc) values ('nsr-x', jsonb_build_object('id', 'nsr-x', 'noticeId', (select id from public.notices limit 1), 'staffId', 'stf-driver-1'))$$, '23514', null, 'p6_staff_receipt_id_names_notice_and_staff');
select throws_ok($$insert into public.contact_requests (id, doc) values ('ctr-t-x', '{"id":"ctr-t-x","guardianId":"grd-02","status":"open","changes":{"email":"x@example.com"}}')$$, '23514', null, 'p6_contact_request_changes_only_phone_alt_phone_address');
select throws_ok($$insert into public.contact_requests (id, doc) values ('ctr-t-y', '{"id":"ctr-t-y","guardianId":"grd-02","status":"pending","changes":{}}')$$, '23514', null, 'p6_contact_request_status_is_checked');
select lives_ok($$select public.persist('pgtap-p6', 0, '{"upserts":{
  "notices":[{"id":"ntc-t-draft","title":"Fake test draft","body":"x","audience":{"scope":"students","studentIds":["stu-04"]},"requiresAck":false,"important":false,"createdBy":"stf-teacher-toddler","createdAt":"2026-10-01T03:00:00.000Z","sendAt":"2099-01-05T03:30:00.000Z","sentAt":null,"cancelledAt":null,"cancelledBy":null}],
  "contactRequests":[{"id":"ctr-t-1","guardianId":"grd-02","changes":{"altPhone":"+91-90000-00399"},"status":"open","filedAt":"2026-10-01T05:00:00.000Z","decidedAt":null,"decidedBy":null,"reason":null}]}}'::jsonb)$$, 'p6_persist_writes_a_draft_and_a_request');
select is((select draft_author from public.notice_students where notice_id = 'ntc-t-draft'), 'stf-teacher-toddler', 'p6_draft_rows_of_notice_students_carry_the_author');
select throws_ok($$insert into public.contact_requests (id, doc) values ('ctr-t-2', '{"id":"ctr-t-2","guardianId":"grd-02","status":"open","changes":{"phone":"+91-90000-00398"}}')$$, '23505', null, 'p6_one_open_request_per_guardian');
select ok((select command from cron.job where jobname = 'cron-trips') like '%"noticesDue"%', 'p6_cron_trips_sends_due_notices');
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select is((select count(*)::int from public.notices where doc->>'sendAt' is not null and doc->>'sentAt' is null), 2, 'p6_principal_reads_every_draft');
select is((select count(*)::int from public.notice_students where notice_id = 'ntc-t-draft'), 1, 'p6_principal_reads_a_drafts_children');
select is((select count(*)::int from public.notice_staff_receipts), 7, 'p6_principal_reads_every_staff_receipt');
select is((select count(*)::int from public.contact_requests), 2, 'p6_principal_reads_every_contact_request');
select is((select count(*)::int from public.staff_attendance_days), 25, 'p6_principal_reads_attendance_days');
select is(jsonb_array_length(public.my_snapshot()->'contactRequests') || '/' || jsonb_array_length(public.my_snapshot()->'noticeStaffReceipts'), '2/7', 'p6_principal_snapshot_has_requests_and_staff_receipts');
select ok(exists (select 1 from jsonb_array_elements(public.my_snapshot()->'staffAttendance') e where e ? 'note'), 'p6_principal_snapshot_keeps_attendance_notes');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher-pa (not the author of either draft)
select is((select count(*)::int from public.notices where doc->>'sendAt' is not null and doc->>'sentAt' is null), 0, 'p6_teacher_reads_no_draft_of_another');
select is((select count(*)::int from public.notice_students where notice_id = 'ntc-t-draft'), 0, 'p6_teacher_reads_no_drafts_children');
select is((select count(*)::int from public.notices where doc->'audience'->>'scope' = 'staff'), 1, 'p6_teacher_reads_the_circular_sent_to_them');
select is((select count(*)::int from public.notice_staff_receipts), 1, 'p6_teacher_reads_only_own_staff_receipt');
select is((select count(*)::int from public.staff_attendance_days) + (select count(*)::int from public.contact_requests), 0, 'p6_teacher_reads_no_attendance_days_or_contact_request');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is((select count(*)::int from public.staff_attendance), 0, 'p6_accountant_reads_no_attendance_row');
select is((select string_agg(staff_id || ':' || date || ':' || status, ',' order by id) from public.staff_attendance_days), current_setting('tests.p6_days'), 'p6_accountant_days_match_the_principals_rows');
select is(jsonb_array_length(public.my_snapshot()->'staffAttendance'), 25, 'p6_accountant_snapshot_has_every_day');
select ok(not exists (select 1 from jsonb_array_elements(public.my_snapshot()->'staffAttendance') e, jsonb_object_keys(e) k where k not in ('id', 'staffId', 'date', 'status')), 'p6_accountant_snapshot_has_no_note_or_correction');
select is((select count(*)::int from public.notices where doc->>'sendAt' is not null and doc->>'sentAt' is null), 0, 'p6_accountant_reads_no_draft');
select is((select count(*)::int from public.notices where doc->'audience'->>'scope' = 'staff') || '/' || (select count(*)::int from public.notice_staff_receipts), '1/1', 'p6_accountant_reads_own_circular_and_receipt');
select is((select count(*)::int from public.contact_requests), 0, 'p6_accountant_reads_no_contact_request');
select is((select count(*)::int from public.audit_log where entity in ('scheduledNotice', 'contactRequest')), 0, 'p6_accountant_reads_no_draft_or_request_audit');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver-1
select is((select count(*)::int from public.notices), 1, 'p6_driver_reads_only_their_circular');
select is((select array_agg(staff_id) from public.notice_staff_receipts), array['stf-driver-1'], 'p6_driver_reads_only_own_staff_receipt');
select is((select count(*)::int from public.staff_attendance_days) + (select count(*)::int from public.contact_requests), 0, 'p6_driver_reads_no_attendance_days_or_contact_request');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000006'); -- parent grd-02 (stu-04 is the draft's child)
select is((select count(*)::int from public.notices where doc->'audience'->>'scope' = 'staff') + (select count(*)::int from public.notice_staff_receipts), 0, 'p6_parent_reads_no_circular_or_staff_receipt');
select is((select count(*)::int from public.notices where doc->>'sendAt' is not null and doc->>'sentAt' is null) + (select count(*)::int from public.notice_students where notice_id = 'ntc-t-draft'), 0, 'p6_parent_reads_no_draft_about_their_child');
select is((select array_agg(id) from public.contact_requests), array['ctr-t-1'], 'p6_parent_reads_only_own_contact_request');
select is(jsonb_array_length(public.my_snapshot()->'contactRequests') || '/' || coalesce(jsonb_array_length(public.my_snapshot()->'noticeStaffReceipts'), 0), '1/0', 'p6_parent_snapshot_has_own_request_and_no_staff_receipt');
select ok(not exists (select 1 from jsonb_array_elements(public.my_snapshot()->'notices') e where e->'audience'->>'scope' = 'staff' or (e ? 'sendAt' and e->>'sentAt' is null)), 'p6_parent_snapshot_has_no_circular_or_draft');
select throws_ok($$insert into public.contact_requests (id, doc) values ('ctr-x', '{}')$$, '42501', null, 'p6_signed_in_user_cannot_write_a_request');
reset role;
select tests.as_user('00000000-0000-4000-8000-0000000000aa'); -- parent on route 2 (grd-05's request is not theirs)
select is((select count(*)::int from public.contact_requests where guardian_id <> coalesce(app.my_guardian_id(), '')), 0, 'p6_other_parent_reads_no_other_familys_request');
reset role;
select throws_ok($$select public.persist('pgtap-p6x', 0, jsonb_build_object('deletes', jsonb_build_object('noticeStaffReceipts', jsonb_build_array((select id from public.notice_staff_receipts limit 1)))))$$, null, null, 'p6_persist_refuses_deleting_staff_receipts');
select lives_ok($$select public.persist('pgtap-p6', 1, '{"deletes":{"contactRequests":["ctr-t-1"]}}'::jsonb)$$, 'p6_retention_may_delete_contact_requests');
select is((select count(*)::int from public.contact_requests where id = 'ctr-t-1'), 0, 'p6_contact_request_deleted');

-- ---------------------------------------------------------------- Phase 7A (0017, schema v11): pick-up changes, lesson planner
-- Seed: two pick-up changes, both Primary A (stu-01 of grd-01 someone-else-collects, stu-04 of grd-02 late); ten lesson-plan
-- items of Primary A (last week and this week, four given). Teacher-pa teaches Primary A.
reset role;
select throws_ok($$insert into public.pickup_changes (id, doc) values ('pkx-t-1', '{"id":"pkx-t-1","studentId":"stu-06","date":"2099-01-05","kind":"pizza","time":"12:00","status":"active"}')$$, '23514', null, 'p7_change_kind_is_checked');
select throws_ok($$insert into public.pickup_changes (id, doc) values ('pkx-t-2', '{"id":"pkx-t-2","studentId":"stu-06","date":"2099-01-05","kind":"collector","contactId":null,"status":"active"}')$$, '23514', null, 'p7_someone_else_collects_names_a_person');
select throws_ok($$insert into public.pickup_changes (id, doc) values ('pkx-t-3', '{"id":"pkx-t-3","studentId":"stu-06","date":"2099-01-05","kind":"late","time":null,"status":"active"}')$$, '23514', null, 'p7_late_pickup_has_a_time');
select throws_ok($$insert into public.pickup_changes (id, doc) select 'pkx-t-4', jsonb_build_object('id', 'pkx-t-4', 'studentId', 'stu-01', 'date', date, 'kind', 'early', 'time', '12:00', 'status', 'active') from public.pickup_changes where student_id = 'stu-01'$$, '23505', null, 'p7_one_active_change_per_child_and_day');
select lives_ok($$insert into public.pickup_changes (id, doc) select 'pkx-t-5', jsonb_build_object('id', 'pkx-t-5', 'studentId', 'stu-01', 'date', date, 'kind', 'early', 'time', '12:00', 'status', 'withdrawn') from public.pickup_changes where student_id = 'stu-01'$$, 'p7_a_withdrawn_change_beside_the_active_one');
select throws_ok($$insert into public.lesson_plans (id, doc) values ('pln-x', '{"id":"pln-x","week":"2099-01-05","programId":"prog-primary-a","studentId":"stu-06","presentationId":"pres-001","status":"planned"}')$$, '23514', null, 'p7_plan_id_names_week_child_and_presentation');
select throws_ok($$insert into public.lesson_plans (id, doc) values ('pln-2099-01-05-stu-06-pres-001', '{"id":"pln-2099-01-05-stu-06-pres-001","week":"2099-01-05","programId":"prog-primary-a","studentId":"stu-06","presentationId":"pres-001","status":"given","progressEventId":null}')$$, '23514', null, 'p7_a_given_item_names_its_progress_record');
select is((select count(*)::int from public.pickup_changes where status = 'active') || '/' || (select count(*)::int from public.lesson_plans) || '/' || (select count(*)::int from public.lesson_plans where status = 'given'), '2/10/4', 'p7_seed_two_changes_ten_plan_items_four_given');
select ok(not exists (select 1 from public.lesson_plans l where l.status = 'given' and not exists (select 1 from public.progress_events e where e.id = l.doc->>'progressEventId')), 'p7_every_given_item_has_its_progress_record');
select is(public.load_slice(array['pickupChanges', 'lessonPlans'])->'db'->>'schemaVersion', '11', 'p7_load_slice_schema_version');
select is(jsonb_array_length(public.load_slice(array['pickupChanges', 'lessonPlans'])->'db'->'lessonPlans'), 10, 'p7_load_slice_loads_the_plans');
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select is((select count(*)::int from public.pickup_changes) || '/' || (select count(*)::int from public.lesson_plans), '3/10', 'p7_principal_reads_every_change_and_plan');
select is(jsonb_array_length(public.my_snapshot()->'pickupChanges') || '/' || jsonb_array_length(public.my_collection('lessonPlans')), '3/10', 'p7_principal_snapshot_has_changes_and_plans'); -- 0019: the plans on first use
select ok((select count(*) from public.audit_log where entity = 'pickupChange') > 0 and (select count(*) from public.audit_log where entity = 'lessonPlan') > 0, 'p7_principal_reads_change_and_plan_audit');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000002'); -- teacher-pa (Primary A)
select is((select array_agg(distinct student_id order by student_id) from public.pickup_changes), array['stu-01', 'stu-04'], 'p7_teacher_reads_own_programme_changes');
select is((select count(*)::int from public.lesson_plans), 10, 'p7_teacher_reads_own_programme_plans');
select is(jsonb_array_length(public.my_snapshot()->'pickupChanges') || '/' || jsonb_array_length(public.my_snapshot()->'lessonPlans'), '3/10', 'p7_teacher_snapshot_has_changes_and_plans');
select throws_ok($$insert into public.lesson_plans (id, doc) values ('pln-x', '{}')$$, '42501', null, 'p7_signed_in_teacher_cannot_write_a_plan');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is((select count(*)::int from public.pickup_changes) + (select count(*)::int from public.lesson_plans), 0, 'p7_accountant_reads_no_change_or_plan');
select is((select count(*)::int from public.audit_log where entity in ('pickupChange', 'lessonPlan')), 0, 'p7_accountant_reads_no_change_or_plan_audit');
select is((select count(*)::int from public.audit_log where entity in ('appUser', 'staffLeave', 'leaveAdjustment', 'staffDocument', 'medication', 'scheduledNotice', 'contactRequest')), 0, 'p7_accountant_audit_keeps_0016_exclusions');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000004'); -- driver-1 (stu-01 rides route 1)
select is((select count(*)::int from public.pickup_changes) + (select count(*)::int from public.lesson_plans), 0, 'p7_driver_reads_no_change_or_plan');
select is(coalesce(jsonb_array_length(public.my_snapshot()->'pickupChanges'), 0) + coalesce(jsonb_array_length(public.my_snapshot()->'lessonPlans'), 0), 0, 'p7_driver_snapshot_has_no_change_or_plan');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000006'); -- parent grd-02 (stu-04 Primary A)
select is((select array_agg(student_id) from public.pickup_changes), array['stu-04'], 'p7_parent_reads_only_own_childs_change');
select is((select count(*)::int from public.lesson_plans), 0, 'p7_parent_reads_no_plan');
select is(coalesce(jsonb_array_length(public.my_snapshot()->'lessonPlans'), 0), 0, 'p7_parent_snapshot_has_no_plan');
select throws_ok($$insert into public.pickup_changes (id, doc) values ('pkx-x', '{}')$$, '42501', null, 'p7_signed_in_parent_cannot_write_a_change');
reset role;
select tests.as_user_iat('00000000-0000-4000-8000-000000000005', 'aal1', extract(epoch from now())::bigint + 5); -- parent grd-01
select is((select array_agg(distinct student_id) from public.pickup_changes), array['stu-01'], 'p7_other_parent_reads_only_own_childs_changes');
reset role;
select tests.as_user('00000000-0000-4000-8000-0000000000aa'); -- parent on route 2
select is((select count(*)::int from public.pickup_changes) + (select count(*)::int from public.lesson_plans), 0, 'p7_unrelated_parent_reads_no_change_or_plan');
reset role;
select set_config('tests.p7_plan', (select min(id) from public.lesson_plans where status = 'planned'), true);
select lives_ok($$select public.persist('pgtap-p7', 0, jsonb_build_object('deletes', jsonb_build_object('pickupChanges', jsonb_build_array('pkx-t-5'), 'lessonPlans', jsonb_build_array(current_setting('tests.p7_plan')))))$$, 'p7_persist_may_delete_changes_and_plans');
select is((select count(*)::int from public.pickup_changes where id = 'pkx-t-5') + (select count(*)::int from public.lesson_plans where id = current_setting('tests.p7_plan')), 0, 'p7_change_and_plan_deleted');
select is(app.consent_version(), 'v6', 'p7_privacy_notice_v6');

-- ---------------------------------------------------------------- Phase 8A (0018): load_slice windows (performance only)
-- Pick-ups load the last 30 days unless attendanceAll; lesson plans weeks from 63 days back, plus every plan of the
-- learningStudentId child, all with learningAll; notice receipts are built by one grouped join (same rows and shape).
reset role;
select has_index('public', 'pickups', 'pickups_date', 'p8_pickups_date_index');
select has_index('public', 'lesson_plans', 'lesson_plans_week', 'p8_lesson_plans_week_index');
select ok(jsonb_array_length(public.load_slice(array['noticeReceipts'])->'db'->'noticeReceipts') > 0, 'p8_load_slice_loads_receipts');
select is(public.load_slice(array['noticeReceipts'])->'db'->'noticeReceipts', app.load_slice_0017(array['noticeReceipts'])->'db'->'noticeReceipts', 'p8_receipts_identical_to_0017');
select set_config('tests.p8_old', (app.ist_today() - 40)::text, true);
select set_config('tests.p8_week', to_char(date_trunc('week', app.ist_today() - 70), 'YYYY-MM-DD'), true);
insert into public.pickups (id, doc) select 'pck-' || d || '-stu-01', jsonb_build_object('id', 'pck-' || d || '-stu-01', 'studentId', 'stu-01', 'date', d, 'kind', 'guardian',
  'personId', 'grd-01', 'name', null, 'note', '', 'time', '15:30', 'history', '[]'::jsonb) from (select current_setting('tests.p8_old') d) x;
insert into public.lesson_plans (id, doc) select 'pln-' || w || '-stu-04-pres-001', jsonb_build_object('id', 'pln-' || w || '-stu-04-pres-001', 'week', w, 'programId', 'prog-primary-a',
  'studentId', 'stu-04', 'presentationId', 'pres-001', 'day', null, 'status', 'planned') from (select current_setting('tests.p8_week') w) x;
select ok(not (public.load_slice(array['pickups'])->'db'->'pickups' @> jsonb_build_array(jsonb_build_object('id', 'pck-' || current_setting('tests.p8_old') || '-stu-01'))),
  'p8_care_skips_a_pickup_older_than_30_days');
select is(public.load_slice(array['pickups'])->'db'->'pickups', (select jsonb_agg(x order by x->>'id') from jsonb_array_elements(app.load_slice_0017(array['pickups'])->'db'->'pickups') x
  where x->>'date' >= (app.ist_today() - 30)::text), 'p8_care_pickups_are_0017_s_last_30_days');
select is(jsonb_array_length(public.load_slice(array['pickups'], '{"attendanceAll":true}')->'db'->'pickups'), (select count(*)::int from public.pickups), 'p8_attendance_all_loads_every_pickup');
select ok(not (public.load_slice(array['lessonPlans'])->'db'->'lessonPlans' @> jsonb_build_array(jsonb_build_object('id', 'pln-' || current_setting('tests.p8_week') || '-stu-04-pres-001'))),
  'p8_learning_skips_a_plan_older_than_63_days');
select ok(public.load_slice(array['lessonPlans'], '{"learningStudentId":"stu-04"}')->'db'->'lessonPlans' @> jsonb_build_array(jsonb_build_object('id', 'pln-' || current_setting('tests.p8_week') || '-stu-04-pres-001')),
  'p8_learning_child_hint_loads_all_their_plans');
select ok(not (public.load_slice(array['lessonPlans'], '{"learningStudentId":"stu-01"}')->'db'->'lessonPlans' @> jsonb_build_array(jsonb_build_object('id', 'pln-' || current_setting('tests.p8_week') || '-stu-04-pres-001'))),
  'p8_another_child_hint_skips_it');
select is(jsonb_array_length(public.load_slice(array['lessonPlans'], '{"learningAll":true}')->'db'->'lessonPlans'), (select count(*)::int from public.lesson_plans), 'p8_learning_all_loads_every_plan');
select is(public.load_slice(array['pickups', 'lessonPlans', 'noticeReceipts'])->'db'->>'schemaVersion', '11', 'p8_schema_version_unchanged');
select is(public.load_slice(array['students', 'pickupContacts', 'notices'])->'db', app.load_slice_0017(array['students', 'pickupContacts', 'notices'])->'db', 'p8_other_collections_pass_through');
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select throws_ok($$select app.load_slice_0017('{students}'::text[], '{}'::jsonb)$$, '42501', null, 'p8_signed_in_user_cannot_call_the_wrapped_load_slice');
reset role;

-- ---------------------------------------------------------------- Phase 9 (0019): the principal's and the accountant's snapshot
-- my_collection(name, from?, to?) returns exactly what 0018's snapshot (app.my_snapshot_0017) holds for the caller, RLS
-- deciding; the principal's and accountant's snapshot leaves the deferred collections out and the dated ones before their
-- window; every other role's snapshot is 0018's byte for byte. Rows older than the windows are added here (rolled back).
reset role;
insert into public.diary_entries (id, doc) select 'dia-p9-old', doc || jsonb_build_object('id', 'dia-p9-old', 'date', (app.ist_today() - 20)::text)
  from public.diary_entries where student_id = 'stu-01' order by id limit 1;
insert into public.attendance (id, doc) values ((app.ist_today() - 20)::text || '|stu-01', jsonb_build_object('date', (app.ist_today() - 20)::text, 'studentId', 'stu-01',
  'status', 'absent', 'markedBy', 'stf-teacher-pa', 'markedAt', (app.ist_today() - 20)::text || 'T04:15:00.000Z'));
insert into public.pickups (id, doc) values ('pck-' || (app.ist_today() - 20)::text || '-stu-01', jsonb_build_object('id', 'pck-' || (app.ist_today() - 20)::text || '-stu-01',
  'studentId', 'stu-01', 'date', (app.ist_today() - 20)::text, 'kind', 'guardian', 'personId', 'grd-01', 'name', null, 'note', '', 'time', '15:30', 'history', '[]'::jsonb));
insert into public.staff_attendance (id, doc) values ('sat-' || (app.ist_today() - 70)::text || '-stf-teacher-pa', jsonb_build_object('id', 'sat-' || (app.ist_today() - 70)::text || '-stf-teacher-pa',
  'staffId', 'stf-teacher-pa', 'date', (app.ist_today() - 70)::text, 'status', 'absent', 'time', null, 'note', 'p9 sample', 'markedBy', 'stf-principal', 'markedByRole', 'admin',
  'markedAt', (app.ist_today() - 70)::text || 'T12:00:00.000Z', 'self', false, 'history', '[]'::jsonb));
select ok(not (select prosecdef from pg_proc where oid = 'public.my_collection(text, text, text)'::regprocedure), 'p9_my_collection_is_security_invoker');
select ok(not has_function_privilege('anon', 'public.my_collection(text, text, text)', 'execute'), 'p9_anon_cannot_execute_my_collection');
set local role anon;
select throws_ok($$select public.my_collection('noticeReceipts')$$, '42501', null, 'p9_anon_call_refused');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select is(public.my_collection('progressEvents'), app.my_snapshot_0017()->'progressEvents', 'p9_principal_progressEvents_equals_0018');
select is(public.my_collection('observations'), app.my_snapshot_0017()->'observations', 'p9_principal_observations_equals_0018');
select is(public.my_collection('photos'), app.my_snapshot_0017()->'photos', 'p9_principal_photos_equals_0018');
select is(public.my_collection('lessonPlans'), app.my_snapshot_0017()->'lessonPlans', 'p9_principal_lessonPlans_equals_0018');
select is(public.my_collection('noticeReceipts'), app.my_snapshot_0017()->'noticeReceipts', 'p9_principal_noticeReceipts_equals_0018');
select is(public.my_collection('diaryEntries'), app.my_snapshot_0017()->'diaryEntries', 'p9_principal_diaryEntries_equals_0018');
select is(public.my_collection('attendance'), app.my_snapshot_0017()->'attendance', 'p9_principal_attendance_equals_0018');
select is(public.my_collection('pickups'), app.my_snapshot_0017()->'pickups', 'p9_principal_pickups_equals_0018');
select is(public.my_collection('staffAttendance'), app.my_snapshot_0017()->'staffAttendance', 'p9_principal_staffAttendance_equals_0018');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is(public.my_collection('progressEvents'), app.my_snapshot_0017()->'progressEvents', 'p9_accountant_progressEvents_equals_0018');
select is(public.my_collection('observations'), app.my_snapshot_0017()->'observations', 'p9_accountant_observations_equals_0018');
select is(public.my_collection('photos'), app.my_snapshot_0017()->'photos', 'p9_accountant_photos_equals_0018');
select is(public.my_collection('lessonPlans'), app.my_snapshot_0017()->'lessonPlans', 'p9_accountant_lessonPlans_equals_0018');
select is(public.my_collection('noticeReceipts'), app.my_snapshot_0017()->'noticeReceipts', 'p9_accountant_noticeReceipts_equals_0018');
select is(public.my_collection('diaryEntries'), app.my_snapshot_0017()->'diaryEntries', 'p9_accountant_diaryEntries_equals_0018');
select is(public.my_collection('attendance'), app.my_snapshot_0017()->'attendance', 'p9_accountant_attendance_equals_0018');
select is(public.my_collection('pickups'), app.my_snapshot_0017()->'pickups', 'p9_accountant_pickups_equals_0018');
select is(public.my_collection('staffAttendance'), app.my_snapshot_0017()->'staffAttendance', 'p9_accountant_staffAttendance_equals_0018');
reset role;
select tests.as_user_iat('00000000-0000-4000-8000-000000000002', 'aal1', extract(epoch from now())::bigint + 5); -- teacher (after any earlier session cut-off)
select is(public.my_collection('progressEvents'), app.my_snapshot_0017()->'progressEvents', 'p9_teacher_progressEvents_equals_0018');
select is(public.my_collection('observations'), app.my_snapshot_0017()->'observations', 'p9_teacher_observations_equals_0018');
select is(public.my_collection('photos'), app.my_snapshot_0017()->'photos', 'p9_teacher_photos_equals_0018');
select is(public.my_collection('lessonPlans'), app.my_snapshot_0017()->'lessonPlans', 'p9_teacher_lessonPlans_equals_0018');
select is(public.my_collection('noticeReceipts'), app.my_snapshot_0017()->'noticeReceipts', 'p9_teacher_noticeReceipts_equals_0018');
select is(public.my_collection('diaryEntries'), app.my_snapshot_0017()->'diaryEntries', 'p9_teacher_diaryEntries_equals_0018');
select is(public.my_collection('attendance'), app.my_snapshot_0017()->'attendance', 'p9_teacher_attendance_equals_0018');
select is(public.my_collection('pickups'), app.my_snapshot_0017()->'pickups', 'p9_teacher_pickups_equals_0018');
select is(public.my_collection('staffAttendance'), app.my_snapshot_0017()->'staffAttendance', 'p9_teacher_staffAttendance_equals_0018');
select is(public.my_snapshot(), app.my_snapshot_0017(), 'p9_teacher_snapshot_identical_to_0018');
reset role;
select tests.as_user_iat('00000000-0000-4000-8000-000000000004', 'aal1', extract(epoch from now())::bigint + 5); -- driver (after any earlier session cut-off)
select is(public.my_collection('progressEvents'), app.my_snapshot_0017()->'progressEvents', 'p9_driver_progressEvents_equals_0018');
select is(public.my_collection('observations'), app.my_snapshot_0017()->'observations', 'p9_driver_observations_equals_0018');
select is(public.my_collection('photos'), app.my_snapshot_0017()->'photos', 'p9_driver_photos_equals_0018');
select is(public.my_collection('lessonPlans'), app.my_snapshot_0017()->'lessonPlans', 'p9_driver_lessonPlans_equals_0018');
select is(public.my_collection('noticeReceipts'), app.my_snapshot_0017()->'noticeReceipts', 'p9_driver_noticeReceipts_equals_0018');
select is(public.my_collection('diaryEntries'), app.my_snapshot_0017()->'diaryEntries', 'p9_driver_diaryEntries_equals_0018');
select is(public.my_collection('attendance'), app.my_snapshot_0017()->'attendance', 'p9_driver_attendance_equals_0018');
select is(public.my_collection('pickups'), app.my_snapshot_0017()->'pickups', 'p9_driver_pickups_equals_0018');
select is(public.my_collection('staffAttendance'), app.my_snapshot_0017()->'staffAttendance', 'p9_driver_staffAttendance_equals_0018');
select is(public.my_snapshot(), app.my_snapshot_0017(), 'p9_driver_snapshot_identical_to_0018');
reset role;
select tests.as_user_iat('00000000-0000-4000-8000-000000000005', 'aal1', extract(epoch from now())::bigint + 5); -- parent_grd01 (after any earlier session cut-off)
select is(public.my_collection('progressEvents'), app.my_snapshot_0017()->'progressEvents', 'p9_parent_grd01_progressEvents_equals_0018');
select is(public.my_collection('observations'), app.my_snapshot_0017()->'observations', 'p9_parent_grd01_observations_equals_0018');
select is(public.my_collection('photos'), app.my_snapshot_0017()->'photos', 'p9_parent_grd01_photos_equals_0018');
select is(public.my_collection('lessonPlans'), app.my_snapshot_0017()->'lessonPlans', 'p9_parent_grd01_lessonPlans_equals_0018');
select is(public.my_collection('noticeReceipts'), app.my_snapshot_0017()->'noticeReceipts', 'p9_parent_grd01_noticeReceipts_equals_0018');
select is(public.my_collection('diaryEntries'), app.my_snapshot_0017()->'diaryEntries', 'p9_parent_grd01_diaryEntries_equals_0018');
select is(public.my_collection('attendance'), app.my_snapshot_0017()->'attendance', 'p9_parent_grd01_attendance_equals_0018');
select is(public.my_collection('pickups'), app.my_snapshot_0017()->'pickups', 'p9_parent_grd01_pickups_equals_0018');
select is(public.my_collection('staffAttendance'), app.my_snapshot_0017()->'staffAttendance', 'p9_parent_grd01_staffAttendance_equals_0018');
select is(public.my_snapshot(), app.my_snapshot_0017(), 'p9_parent_grd01_snapshot_identical_to_0018');
reset role;
select tests.as_user_iat('00000000-0000-4000-8000-000000000006', 'aal1', extract(epoch from now())::bigint + 5); -- parent_grd02 (after any earlier session cut-off)
select is(public.my_collection('progressEvents'), app.my_snapshot_0017()->'progressEvents', 'p9_parent_grd02_progressEvents_equals_0018');
select is(public.my_collection('observations'), app.my_snapshot_0017()->'observations', 'p9_parent_grd02_observations_equals_0018');
select is(public.my_collection('photos'), app.my_snapshot_0017()->'photos', 'p9_parent_grd02_photos_equals_0018');
select is(public.my_collection('lessonPlans'), app.my_snapshot_0017()->'lessonPlans', 'p9_parent_grd02_lessonPlans_equals_0018');
select is(public.my_collection('noticeReceipts'), app.my_snapshot_0017()->'noticeReceipts', 'p9_parent_grd02_noticeReceipts_equals_0018');
select is(public.my_collection('diaryEntries'), app.my_snapshot_0017()->'diaryEntries', 'p9_parent_grd02_diaryEntries_equals_0018');
select is(public.my_collection('attendance'), app.my_snapshot_0017()->'attendance', 'p9_parent_grd02_attendance_equals_0018');
select is(public.my_collection('pickups'), app.my_snapshot_0017()->'pickups', 'p9_parent_grd02_pickups_equals_0018');
select is(public.my_collection('staffAttendance'), app.my_snapshot_0017()->'staffAttendance', 'p9_parent_grd02_staffAttendance_equals_0018');
select is(public.my_snapshot(), app.my_snapshot_0017(), 'p9_parent_grd02_snapshot_identical_to_0018');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000001'); -- principal
select is(public.my_snapshot()->'deferred', '["progressEvents", "observations", "photos", "lessonPlans", "noticeReceipts"]'::jsonb, 'p9_principal_deferred_list');
select is(public.my_snapshot()->'windows', jsonb_build_object('diaryEntries', (app.ist_today() - 7)::text, 'attendance', (app.ist_today() - 7)::text, 'pickups', (app.ist_today() - 7)::text,
  'staffAttendance', to_char(date_trunc('month', app.ist_today()) - interval '1 month', 'YYYY-MM-DD')), 'p9_principal_windows');
select ok((select bool_and(public.my_snapshot()->k = '[]'::jsonb) from unnest(array['progressEvents', 'observations', 'photos', 'lessonPlans', 'noticeReceipts']) k)
  and jsonb_array_length(app.my_snapshot_0017()->'noticeReceipts') > 0 and jsonb_array_length(app.my_snapshot_0017()->'progressEvents') > 0, 'p9_principal_deferred_sent_empty');
select is(public.my_snapshot()->'diaryEntries', (select coalesce(jsonb_agg(e order by n), '[]') from jsonb_array_elements(app.my_snapshot_0017()->'diaryEntries') with ordinality x(e, n)
  where e->>'date' >= (app.ist_today() - 7)::text), 'p9_principal_diary_window');
select is(public.my_snapshot()->'attendance', (select coalesce(jsonb_agg(e order by n), '[]') from jsonb_array_elements(app.my_snapshot_0017()->'attendance') with ordinality x(e, n)
  where e->>'date' >= (app.ist_today() - 7)::text), 'p9_principal_attendance_window');
select is(public.my_snapshot()->'pickups', (select coalesce(jsonb_agg(e order by n), '[]') from jsonb_array_elements(app.my_snapshot_0017()->'pickups') with ordinality x(e, n)
  where e->>'date' >= (app.ist_today() - 7)::text), 'p9_principal_pickups_window');
select is(public.my_snapshot()->'staffAttendance', (select coalesce(jsonb_agg(e order by n), '[]') from jsonb_array_elements(app.my_snapshot_0017()->'staffAttendance') with ordinality x(e, n)
  where e->>'date' >= to_char(date_trunc('month', app.ist_today()) - interval '1 month', 'YYYY-MM-DD')), 'p9_principal_staff_attendance_window');
select ok(not (public.my_snapshot()->'diaryEntries' @> '[{"id":"dia-p9-old"}]') and app.my_snapshot_0017()->'diaryEntries' @> '[{"id":"dia-p9-old"}]', 'p9_principal_snapshot_leaves_out_an_old_diary_entry');
select is(public.my_snapshot() - array['progressEvents', 'observations', 'photos', 'lessonPlans', 'noticeReceipts', 'diaryEntries', 'attendance', 'pickups', 'staffAttendance', 'deferred', 'windows', 'summary'],
  app.my_snapshot_0017() - array['progressEvents', 'observations', 'photos', 'lessonPlans', 'noticeReceipts', 'diaryEntries', 'attendance', 'pickups', 'staffAttendance'], 'p9_principal_everything_else_identical');
-- the home figure: receipts of notices asking for an acknowledgement, without one (src/ui/screens/home.js before 0019)
select is(public.my_snapshot()->'summary'->'noticeAck', (select jsonb_build_object('notices', count(distinct x->>'noticeId'), 'receipts', count(*))
  from jsonb_array_elements(app.my_snapshot_0017()->'noticeReceipts') x
  where coalesce(x->>'ackAt', '') = '' and x->>'noticeId' in (select n->>'id' from jsonb_array_elements(app.my_snapshot_0017()->'notices') n where n->'requiresAck' = 'true'::jsonb)),
  'p9_principal_notice_ack_summary_as_the_home_computed_it');
select ok((public.my_snapshot()->'summary'->'noticeAck'->>'receipts')::int > 0, 'p9_seed_has_notices_awaiting_acknowledgement');
-- ranges: the dated collections limited to the dates asked for, still within 0018's own window
select is(public.my_collection('diaryEntries', (app.ist_today() - 20)::text, (app.ist_today() - 20)::text), (select coalesce(jsonb_agg(e order by n), '[]')
  from jsonb_array_elements(app.my_snapshot_0017()->'diaryEntries') with ordinality x(e, n) where e->>'date' = (app.ist_today() - 20)::text), 'p9_range_one_day');
select ok(public.my_collection('diaryEntries', (app.ist_today() - 20)::text, (app.ist_today() - 20)::text) @> '[{"id":"dia-p9-old"}]', 'p9_range_brings_the_old_entry');
select is(public.my_collection('attendance', (app.ist_today() - 20)::text), (select coalesce(jsonb_agg(e order by n), '[]')
  from jsonb_array_elements(app.my_snapshot_0017()->'attendance') with ordinality x(e, n) where e->>'date' >= (app.ist_today() - 20)::text), 'p9_range_from_only');
select is(public.my_collection('staffAttendance', null, (app.ist_today() - 40)::text), (select coalesce(jsonb_agg(e order by n), '[]')
  from jsonb_array_elements(app.my_snapshot_0017()->'staffAttendance') with ordinality x(e, n) where e->>'date' <= (app.ist_today() - 40)::text), 'p9_range_to_only');
select ok(public.my_collection('staffAttendance', null, (app.ist_today() - 40)::text) @> jsonb_build_array(jsonb_build_object('note', 'p9 sample')), 'p9_old_staff_attendance_with_its_note_for_the_principal');
select is(jsonb_array_length(public.my_collection('pickups', (app.ist_today() - 20)::text, (app.ist_today() - 20)::text)), 1, 'p9_pickups_range');
select throws_ok($$select public.my_collection('students')$$, '22023', null, 'p9_unknown_collection_refused');
select throws_ok($$select public.my_collection('auditLog')$$, '22023', null, 'p9_only_the_listed_collections');
select throws_ok($$select public.my_collection('noticeReceipts', '2026-01-01')$$, '22023', null, 'p9_no_range_on_an_undated_collection');
select throws_ok($$select public.my_collection('diaryEntries', 'yesterday')$$, '22023', null, 'p9_range_must_be_dates');
reset role;
select tests.as_user('00000000-0000-4000-8000-000000000003'); -- accountant
select is(public.my_snapshot()->'deferred', '["progressEvents", "observations", "photos", "lessonPlans", "noticeReceipts"]'::jsonb, 'p9_accountant_deferred_list');
select is(public.my_snapshot() - array['progressEvents', 'observations', 'photos', 'lessonPlans', 'noticeReceipts', 'diaryEntries', 'attendance', 'pickups', 'staffAttendance', 'deferred', 'windows', 'summary'],
  app.my_snapshot_0017() - array['progressEvents', 'observations', 'photos', 'lessonPlans', 'noticeReceipts', 'diaryEntries', 'attendance', 'pickups', 'staffAttendance'], 'p9_accountant_everything_else_identical');
select is(public.my_snapshot()->'staffAttendance', (select coalesce(jsonb_agg(e order by n), '[]') from jsonb_array_elements(app.my_snapshot_0017()->'staffAttendance') with ordinality x(e, n)
  where e->>'date' >= to_char(date_trunc('month', app.ist_today()) - interval '1 month', 'YYYY-MM-DD')), 'p9_accountant_staff_attendance_window');
select ok(not (public.my_collection('staffAttendance') @> jsonb_build_array(jsonb_build_object('note', 'p9 sample')))
  and public.my_collection('staffAttendance') @> jsonb_build_array(jsonb_build_object('date', (app.ist_today() - 70)::text, 'status', 'absent')), 'p9_accountant_old_days_without_notes');
select is(jsonb_array_length(public.my_collection('noticeReceipts')), (select count(*)::int from public.notice_receipts), 'p9_accountant_reads_every_receipt_as_before');
reset role;
-- a sign-in the snapshot refuses gets nothing from my_collection either (blocked here; two-step, closed staff and
-- session cut-offs go through the same app.my_link)
update public.app_users set status = 'blocked' where user_id = '00000000-0000-4000-8000-000000000006';
select tests.as_user('00000000-0000-4000-8000-000000000006');
select throws_ok($$select public.my_collection('noticeReceipts')$$, '42501', null, 'p9_blocked_sign_in_gets_nothing');
reset role;
update public.app_users set status = 'active' where user_id = '00000000-0000-4000-8000-000000000006';

-- ---------------------------------------------------------------- Phase 10 (migration 0020): bus GPS every minute
-- cron-gps posts {"steps":["gps"]} to cron-daily every minute exactly like cron-trips (Vault address and secret); the other
-- jobs are unchanged. The bus logins are function secrets: nothing about them is in the database.
select is((select count(*)::int from cron.job where jobname = 'cron-gps' and schedule = '* * * * *'), 1, 'p10_cron_gps_every_minute');
select ok((select command from cron.job where jobname = 'cron-gps') ~ $re$'\{"steps":\["gps"\]\}'::jsonb$re$, 'p10_cron_gps_asks_for_the_gps_step_only');
select ok((select command from cron.job where jobname = 'cron-gps') like '%/cron-daily%' and (select command from cron.job where jobname = 'cron-gps') like '%name = ''cron_secret''%'
  and (select command from cron.job where jobname = 'cron-gps') like '%name = ''functions_url''%', 'p10_cron_gps_uses_the_vault_address_and_secret');
select ok((select command from cron.job where jobname = 'cron-trips') not like '%gps%' and (select command from cron.job where jobname = 'cron-daily') not like '%gps%', 'p10_other_jobs_unchanged');

select * from finish();
rollback;
