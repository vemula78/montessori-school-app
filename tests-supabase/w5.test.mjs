// Phase 5 through the real command function (local stack, fake data): incident reports (shared at once when there is an
// injury, otherwise after the principal's review; the parent acknowledges), permission slips and answers, the weekly
// menu, staff attendance with self check-in and cover; and each role's snapshot holds only what migration 0015 lets it read.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { signIn, command, rpcAs, psql } from './helpers.mjs';
import { SCHEMA_VERSION } from '../src/store/schema.js';

let admin, tpa, acct, driver, parentBus, parentSib;
const ok = (r, what = '') => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data)}`); return r.data.result; };
const refused = (r, what = '') => { assert.equal(r.status, 403, `${what} ${JSON.stringify(r.data)}`); assert.equal(r.data.error.code, 'NOT_ALLOWED', what); };
const invalid = (r, what = '') => { assert.notEqual(r.status, 200, what); assert.equal(r.data.error.code, 'VALIDATION', `${what} ${JSON.stringify(r.data)}`); };
const notOk = (r, what = '') => assert.notEqual(r.status, 200, `${what} ${JSON.stringify(r.data)}`);
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const mondayOf = iso => { const d = new Date(`${iso}T00:00:00Z`); return plusDays(iso, -((d.getUTCDay() + 6) % 7)); };
const snapshot = async who => (await rpcAs(who.token, 'my_snapshot')).data;
const incident = (over = {}) => ({ kind: 'accident', studentId: 'stu-04', date: istToday(), time: '00:05', where: 'Garden', what: 'Fake test: slipped on the path',
  injury: 'graze', firstAid: 'Cleaned and plaster', firstAidBy: 'stf-teacher-pa', witnessIds: [], parentPhoned: false, ...over });

before(async () => {
  [admin, tpa, acct, driver, parentBus, parentSib] = await Promise.all(['principal@example.com', 'teacher-pa@example.com', 'accountant@example.com', 'driver1@example.com',
    'parent-bus@example.com', 'parent-siblings@example.com'].map(signIn));
});

test('incidents: a teacher records for their own programme; an injury is shared at once, otherwise after review; only that child\'s parent reads and acknowledges; the accountant and drivers nothing', async () => {
  assert.equal((await snapshot(admin)).schemaVersion, SCHEMA_VERSION);
  for (const who of [acct, driver, parentBus]) refused(await command(who.token, 'incidents.record', incident()), 'not a teacher or the principal');
  notOk(await command(tpa.token, 'incidents.record', incident({ studentId: 'stu-03' })), 'a toddler, not Primary A');
  invalid(await command(tpa.token, 'incidents.record', incident({ date: plusDays(istToday(), 1) })), 'the future');
  const hurt = ok(await command(tpa.token, 'incidents.record', incident()), 'an injury');
  assert.ok(hurt.sharedAt, 'shared at once');
  const quiet = ok(await command(tpa.token, 'incidents.record', incident({ kind: 'incident', injury: 'none', firstAid: '', firstAidBy: null, what: 'Fake test: upset at drop-off' })), 'no injury');
  assert.equal(quiet.sharedAt, null);
  let mine = (await snapshot(parentBus)).incidents.map(x => x.id);
  assert.ok(mine.includes(hurt.id) && !mine.includes(quiet.id), 'the parent reads the shared report only');
  assert.ok(!(await snapshot(parentSib)).incidents.some(x => x.id === hurt.id), 'another family reads nothing of it');
  for (const who of [acct, driver]) assert.deepEqual((await snapshot(who)).incidents, [], 'nothing');
  refused(await command(tpa.token, 'incidents.review', quiet.id, { followUp: '' }), 'the principal reviews');
  notOk(await command(parentBus.token, 'incidents.acknowledge', quiet.id, { comment: '' }), 'not shared yet');
  assert.ok(ok(await command(admin.token, 'incidents.review', quiet.id, { followUp: 'Fake: settled after ten minutes' }), 'review').sharedAt);
  mine = (await snapshot(parentBus)).incidents.map(x => x.id);
  assert.ok(mine.includes(quiet.id), 'shared once reviewed');
  notOk(await command(parentSib.token, 'incidents.acknowledge', hurt.id, { comment: '' }), 'not their child');
  const ack = ok(await command(parentBus.token, 'incidents.acknowledge', hurt.id, { comment: 'Fake: thank you' }), 'acknowledge');
  assert.ok(ack.ackAt);
  assert.equal(psql(`select count(*) from audit_log where doc->>'entity' = 'incident' and doc->>'summary' like '%slipped%'`), '0', 'no narrative in the audit');
  assert.ok((await snapshot(acct)).auditLog.every(x => x.entity !== 'incident'), 'the accountant reads no incident audit');
});

test('permission slips: a teacher asks their own programme only; a parent answers per child and may change it; staff read the answers of their children; others nothing', async () => {
  const replyBy = plusDays(istToday(), 3);
  refused(await command(tpa.token, 'slips.create', { title: 'Fake test walk', kind: 'permission', programIds: [], replyBy }), 'not the whole school');
  for (const who of [acct, driver, parentBus]) refused(await command(who.token, 'slips.create', { title: 'Fake test walk', kind: 'permission', programIds: [], replyBy }), 'not staff who ask');
  const sl = ok(await command(tpa.token, 'slips.create', { title: 'Fake test walk', kind: 'permission', programIds: ['prog-primary-a'], replyBy }), 'Primary A');
  notOk(await command(parentBus.token, 'slips.reply', { slipId: sl.id, studentId: 'stu-03', answer: 'yes' }), 'the toddler is not asked');
  notOk(await command(parentSib.token, 'slips.reply', { slipId: sl.id, studentId: 'stu-04', answer: 'yes' }), 'not their child');
  ok(await command(parentBus.token, 'slips.reply', { slipId: sl.id, studentId: 'stu-04', answer: 'yes' }), 'yes');
  const b = ok(await command(parentBus.token, 'slips.reply', { slipId: sl.id, studentId: 'stu-04', answer: 'no' }), 'changed');
  assert.deepEqual([b.answer, b.changes], ['no', 1]);
  assert.equal(psql(`select count(*) from slip_replies where slip_id = '${sl.id}'`), '1', 'one answer per child');
  assert.ok((await snapshot(tpa)).slipReplies.some(x => x.slipId === sl.id), 'the teacher reads it');
  assert.ok(!(await snapshot(parentSib)).slipReplies.some(x => x.slipId === sl.id), 'another family does not');
  for (const who of [acct, driver]) { const s = await snapshot(who); assert.deepEqual([s.slips, s.slipReplies], [[], []]); }
  refused(await command(admin.token, 'slips.reply', { slipId: sl.id, studentId: 'stu-04', answer: 'yes' }), 'parents answer');
  ok(await command(tpa.token, 'slips.close', sl.id), 'the asker closes');
  invalid(await command(parentBus.token, 'slips.reply', { slipId: sl.id, studentId: 'stu-04', answer: 'yes' }), 'closed');
});

test('menu: the principal sets a week; teachers, the accountant and parents read it; drivers do not; nobody else writes', async () => {
  const mon = plusDays(mondayOf(istToday()), 21);
  const days = { [mon]: { lunch: { name: 'Fake test khichdi', allergens: ['milk'] } } };
  for (const who of [tpa, acct, driver, parentBus]) refused(await command(who.token, 'menu.saveWeek', { weekStart: mon, programId: null, days }), 'the principal sets it');
  invalid(await command(admin.token, 'menu.saveWeek', { weekStart: plusDays(mon, 1), programId: null, days }), 'a Monday');
  const w = ok(await command(admin.token, 'menu.saveWeek', { weekStart: mon, programId: null, days }), 'save');
  assert.equal(psql(`select week_start from menu_weeks where id = '${w.id}'`), mon);
  for (const who of [tpa, acct, parentBus]) assert.ok((await snapshot(who)).menuWeeks.some(x => x.id === w.id), 'reads');
  assert.deepEqual((await snapshot(driver)).menuWeeks, [], 'not drivers');
});

test('staff attendance and cover: the principal marks and corrects; staff check themselves in; the accountant reads every row, a teacher only their own; cover is read by the teachers named in it', async () => {
  const day = psql(`select min(date) from staff_attendance`); // a working day of the seed
  for (const who of [tpa, acct, driver, parentBus]) refused(await command(who.token, 'staffAttendance.mark', { staffId: 'stf-driver-2', date: day, status: 'present' }), 'the principal marks');
  invalid(await command(admin.token, 'staffAttendance.mark', { staffId: 'stf-driver-2', date: day, status: 'late' }), 'late needs the time');
  const m = ok(await command(admin.token, 'staffAttendance.mark', { staffId: 'stf-driver-2', date: day, status: 'halfDay', note: 'Fake: left at noon' }), 'correct');
  assert.equal(m.history.length, 1, 'the earlier mark is kept');
  refused(await command(parentBus.token, 'staffAttendance.checkIn', {}), 'staff only');
  const c = await command(driver.token, 'staffAttendance.checkIn', {});
  if (c.status === 200) assert.equal(c.data.result.self, true); else invalid(c, 'today is not a working day');
  const t = await snapshot(tpa);
  assert.deepEqual([...new Set(t.staffAttendance.map(x => x.staffId))], ['stf-teacher-pa'], 'a teacher reads their own');
  assert.ok((await snapshot(acct)).staffAttendance.some(x => x.staffId === 'stf-driver-2'), 'the accountant reads every row');
  assert.deepEqual((await snapshot(parentBus)).staffAttendance, [], 'parents nothing');

  const date = plusDays(istToday(), 30);
  refused(await command(tpa.token, 'cover.assign', { date, programId: 'prog-toddler', coverStaffId: 'stf-teacher-pa' }), 'the principal assigns');
  invalid(await command(admin.token, 'cover.assign', { date, programId: 'prog-toddler', coverStaffId: 'stf-accountant' }), 'a teacher covers');
  const cov = ok(await command(admin.token, 'cover.assign', { date, programId: 'prog-toddler', coverStaffId: 'stf-teacher-pa', absentStaffId: 'stf-teacher-toddler', note: 'Fake test' }), 'assign');
  assert.equal(cov.id, `cov-${date}-prog-toddler`);
  assert.ok((await snapshot(tpa)).coverAssignments.some(x => x.id === cov.id), 'the covering teacher reads it');
  assert.ok(!(await snapshot(tpa)).students.some(x => x.programId === 'prog-toddler'), 'covering gives no toddler register');
  for (const who of [acct, driver, parentBus]) assert.ok(!(await snapshot(who)).coverAssignments.some(x => x.id === cov.id), 'others do not');
  assert.equal(ok(await command(admin.token, 'cover.cancel', cov.id), 'cancel').status, 'cancelled');
});
