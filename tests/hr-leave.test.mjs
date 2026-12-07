// Staff leave (schema v6, slice hr): leave types, balances and adjustments, apply, sanction, cancel, who sees what.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSeed } from '../src/seed/seed-data.js';
import { COMMANDS, SLICES, execute, personaFor } from '../src/domain/commands.js';
import { countLeaveDays, leaveBalances, staffAwayOn, approvalRule } from '../src/domain/hr.js';
import { migrate, memoryBackend } from '../src/store/storage.js';
import { SCHEMA_VERSION, COLLECTIONS, V6_COLLECTIONS } from '../src/store/schema.js';
import { validateDb } from '../src/domain/validate.js';
import { createApi } from '../src/api/index.js';

const NOW = new Date(Date.UTC(2026, 9, 2, 5, 0, 0)); // Friday 02-Oct-2026
const TODAY = '2026-10-02';
const AY = 'AY2026-27';
// the demo seed has sample requests and one adjustment; these tests keep the three sample types and start from no rows
const seed = () => Object.assign(buildSeed(NOW), { staffLeaveRequests: [], leaveAdjustments: [] });
const ctxOf = (p, today = TODAY) => ({ actor: { role: p.role, id: p.staffId || p.guardianId }, now: `${today}T05:00:00.000Z`, today });
const run = (db, link, name, args, today) => { const p = personaFor(db, link); return execute(name, db, args, ctxOf(p, today), p); };
const ADMIN = { role: 'admin', staffId: 'stf-principal' };
const TEACHER_PA = { role: 'teacher', staffId: 'stf-teacher-pa' };
const TEACHER_PB = { role: 'teacher', staffId: 'stf-teacher-pb' };
const ACCOUNTANT = { role: 'accountant', staffId: 'stf-accountant' };
const DRIVER = { role: 'driver', staffId: 'stf-driver-1' };
const PARENT = { role: 'parent', guardianId: 'grd-01' };
const type = (db, code) => db.leaveTypes.find(t => t.code === code);
const holiday = (db, date) => db.calendarEvents.push({ id: `cal-test-${date}`, academicYearId: AY, type: 'holiday', title: 'Test holiday', startDate: date, endDate: date, programIds: [], description: '' });
const apply = (db, who, code, fromDate, toDate, extra = {}, today) => run(db, who, 'hr.applyLeave', [{ typeId: type(db, code).id, fromDate, toDate, reason: 'Family matter', ...extra }], today);
const bal = (db, staffId, code) => leaveBalances(db, staffId, AY).find(b => b.code === code);

test('schema v6: migrate v5 → v6 adds the three staff-leave collections empty and changes nothing else; the seed is valid', () => {
  assert.equal(SCHEMA_VERSION, 10);
  for (const c of V6_COLLECTIONS) assert.ok(COLLECTIONS.includes(c));
  const v5 = buildSeed(NOW);
  for (const c of V6_COLLECTIONS) delete v5[c];
  v5.schemaVersion = 5;
  const before = JSON.stringify({ ...v5, schemaVersion: SCHEMA_VERSION });
  const rest = migrate(structuredClone(v5));
  for (const c of V6_COLLECTIONS) { assert.deepEqual(rest[c], [], c); delete rest[c]; }
  assert.equal(JSON.stringify(rest), before);
  assert.deepEqual(validateDb(buildSeed(NOW)).filter(v => v.severity !== 'warning'), []);
  assert.deepEqual(SLICES.hr.writes, V6_COLLECTIONS);
});

test('the demo seed: three sample leave types, and requests waiting, approved and rejected for fake staff', () => {
  const db = buildSeed(NOW);
  assert.deepEqual(db.leaveTypes.map(t => [t.code, t.daysPerYear]).sort(), [['CL', 12], ['LWP', null], ['SL', 6]]);
  assert.ok(db.leaveTypes.every(t => t.name.endsWith('(sample)')));
  assert.deepEqual([...new Set(db.staffLeaveRequests.map(r => r.status))].sort(), ['approved', 'pending', 'rejected']);
  assert.deepEqual(staffAwayOn(db, TODAY).map(r => r.staffId), ['stf-teacher-float'], 'someone is away today');
  assert.equal(db.leaveAdjustments.length, 1);
});

test('days are working days: weekly offs and school-wide holidays are not leave; a holiday of one programme only still counts', () => {
  const db = seed();
  holiday(db, '2026-10-07'); // Wednesday
  assert.equal(countLeaveDays(db, '2026-10-02', '2026-10-12'), 6, 'Fri 2, Mon 5, Tue 6, Thu 8, Fri 9, Mon 12');
  assert.equal(countLeaveDays(db, '2026-10-03', '2026-10-04'), 0, 'a weekend');
  assert.equal(countLeaveDays(db, '2026-10-13', '2026-10-13'), 1, 'the Toddler training day closes one programme, not the school');
  const r = apply(db, TEACHER_PA, 'CL', '2026-10-02', '2026-10-12');
  assert.equal(r.days, 6);
  assert.equal(r.status, 'pending');
  assert.equal(r.academicYearId, AY);
  assert.throws(() => apply(db, TEACHER_PB, 'CL', '2026-10-03', '2026-10-04'), { code: 'VALIDATION', message: /no working day/ });
  assert.throws(() => apply(db, TEACHER_PB, 'CL', '2026-10-07', '2026-10-07'), { code: 'VALIDATION', message: /no working day/ }, 'a holiday');
});

test('apply: dates are checked (order, one academic year, not more than 30 days back, at most 92 days), a reason is required, a retired type is refused', () => {
  const db = seed();
  assert.throws(() => apply(db, TEACHER_PA, 'CL', '2026-10-06', '2026-10-05'), { code: 'VALIDATION', message: /before the first/ });
  assert.throws(() => apply(db, TEACHER_PA, 'LWP', '2027-05-28', '2027-06-02'), { code: 'VALIDATION', message: /one academic year/ });
  assert.throws(() => apply(db, TEACHER_PA, 'CL', '2026-08-31', '2026-08-31'), { code: 'VALIDATION', message: /30 days/ });
  assert.equal(apply(db, TEACHER_PA, 'SL', '2026-09-28', '2026-09-28').days, 1, 'a sick day last week can still be applied for');
  assert.throws(() => apply(db, TEACHER_PA, 'LWP', '2026-11-02', '2027-03-01'), { code: 'VALIDATION', message: /at most 92 days/ });
  assert.throws(() => apply(db, TEACHER_PA, 'CL', '2026-10-05', '2026-10-05', { reason: ' ' }), { code: 'VALIDATION', message: /Reason is required/ });
  run(db, ADMIN, 'hr.saveLeaveType', [{ ...type(db, 'CL'), active: false }]);
  assert.throws(() => apply(db, TEACHER_PA, 'CL', '2026-10-05', '2026-10-05'), { code: 'VALIDATION', message: /no longer in use/ });
});

test('half day: 0.5 for a single day of a type that allows it; refused over two days or for a type that does not', () => {
  const db = seed();
  const r = apply(db, TEACHER_PA, 'SL', '2026-10-05', '2026-10-05', { halfDay: true });
  assert.equal(r.days, 0.5);
  assert.equal(bal(db, 'stf-teacher-pa', 'SL').pending, 0.5);
  assert.throws(() => apply(db, TEACHER_PA, 'SL', '2026-10-06', '2026-10-07', { halfDay: true }), { code: 'VALIDATION', message: /single day/ });
  assert.throws(() => apply(db, TEACHER_PA, 'LWP', '2026-10-08', '2026-10-08', { halfDay: true }), { code: 'VALIDATION', message: /cannot be taken as a half day/ });
});

test('overlap: refused against the same person\'s pending or approved leave; free again after a rejection or a cancellation; colleagues do not clash', () => {
  const db = seed();
  const a = apply(db, TEACHER_PA, 'CL', '2026-10-05', '2026-10-07');
  assert.throws(() => apply(db, TEACHER_PA, 'SL', '2026-10-07', '2026-10-08'), { code: 'VALIDATION', message: /already have a request waiting/ });
  run(db, ADMIN, 'hr.decideLeave', [a.id, { decision: 'approve' }]);
  assert.throws(() => apply(db, TEACHER_PA, 'SL', '2026-10-05', '2026-10-05'), { code: 'VALIDATION', message: /already have approved leave/ });
  assert.equal(apply(db, TEACHER_PB, 'CL', '2026-10-05', '2026-10-07').status, 'pending', 'a colleague on the same days');
  run(db, TEACHER_PA, 'hr.cancelLeave', [a.id, {}]);
  const b = apply(db, TEACHER_PA, 'SL', '2026-10-05', '2026-10-05');
  run(db, ADMIN, 'hr.decideLeave', [b.id, { decision: 'reject', note: 'Please pick another day' }]);
  assert.equal(apply(db, TEACHER_PA, 'SL', '2026-10-05', '2026-10-05').status, 'pending');
});

test('balance: allowance + adjustments − approved − pending; a request above it is refused; a type with no limit is never refused', () => {
  const db = seed();
  assert.deepEqual((({ allowance, adjustments, approved, pending, available }) => ({ allowance, adjustments, approved, pending, available }))(bal(db, 'stf-teacher-pa', 'SL')),
    { allowance: 6, adjustments: 0, approved: 0, pending: 0, available: 6 });
  const a = apply(db, TEACHER_PA, 'SL', '2026-10-05', '2026-10-09'); // 5 days
  assert.throws(() => apply(db, TEACHER_PA, 'SL', '2026-10-12', '2026-10-13'), { code: 'VALIDATION', message: /needs 2 days.*1 are left.*5 more are waiting/ }, 'pending leave counts');
  apply(db, TEACHER_PA, 'SL', '2026-10-12', '2026-10-12');
  run(db, ADMIN, 'hr.decideLeave', [a.id, { decision: 'approve' }]);
  assert.deepEqual([bal(db, 'stf-teacher-pa', 'SL').approved, bal(db, 'stf-teacher-pa', 'SL').pending, bal(db, 'stf-teacher-pa', 'SL').available], [5, 1, 0]);
  assert.throws(() => apply(db, TEACHER_PA, 'SL', '2026-10-14', '2026-10-14'), { code: 'VALIDATION' });
  const long = apply(db, TEACHER_PA, 'LWP', '2026-11-02', '2026-12-18');
  assert.ok(long.days > 30);
  assert.deepEqual([bal(db, 'stf-teacher-pa', 'LWP').unlimited, bal(db, 'stf-teacher-pa', 'LWP').available], [true, null]);
  assert.equal(bal(db, 'stf-teacher-pb', 'SL').available, 6, "a colleague's balance is untouched");
  assert.equal(leaveBalances(db, 'stf-teacher-pa', 'AY2025-26').find(b => b.code === 'SL').available, 6, 'another year starts from the allowance: nothing is carried forward');
});

test('opening balance / adjustment: the principal adds or takes days with a reason; audited; never below zero; not for a type with no limit', () => {
  const db = seed();
  const audits = db.auditLog.length;
  const a = run(db, ADMIN, 'hr.adjustBalance', [{ staffId: 'stf-teacher-pa', typeId: type(db, 'SL').id, academicYearId: AY, days: 2.5, reason: 'Carried from the paper register' }]);
  assert.equal(a.createdBy, 'stf-principal');
  assert.equal(bal(db, 'stf-teacher-pa', 'SL').available, 8.5);
  assert.equal(apply(db, TEACHER_PA, 'SL', '2026-10-05', '2026-10-14').days, 8);
  const row = db.auditLog.at(-1);
  assert.equal(db.auditLog.length, audits + 1);
  assert.deepEqual([row.entity, row.entityId, row.actorId], ['leaveAdjustment', a.id, 'stf-principal']);
  assert.ok(!row.summary.includes('paper register'), 'the reason is not copied into the audit summary');
  const args = { staffId: 'stf-teacher-pa', typeId: type(db, 'SL').id, academicYearId: AY, reason: 'Correction' };
  assert.throws(() => run(db, ADMIN, 'hr.adjustBalance', [{ ...args, days: -1 }]), { code: 'VALIDATION', message: /below zero/ });
  assert.throws(() => run(db, ADMIN, 'hr.adjustBalance', [{ ...args, days: 0.3 }]), { code: 'VALIDATION' });
  assert.throws(() => run(db, ADMIN, 'hr.adjustBalance', [{ ...args, days: 1, reason: '' }]), { code: 'VALIDATION', message: /Reason is required/ });
  assert.throws(() => run(db, ADMIN, 'hr.adjustBalance', [{ ...args, typeId: type(db, 'LWP').id, days: 1 }]), { code: 'VALIDATION', message: /no limit/ });
  for (const who of [TEACHER_PA, ACCOUNTANT, DRIVER]) assert.throws(() => run(db, who, 'hr.adjustBalance', [{ ...args, days: 1 }]), { code: 'NOT_ALLOWED' });
});

test('leave types: the principal adds and edits; code and name are unique; days in half-day steps or no limit', () => {
  const db = seed();
  const t = run(db, ADMIN, 'hr.saveLeaveType', [{ name: 'Maternity leave (sample)', code: 'ml', daysPerYear: 182, halfDayAllowed: false }]);
  assert.deepEqual([t.code, t.daysPerYear, t.active], ['ML', 182, true]);
  assert.equal(run(db, ADMIN, 'hr.saveLeaveType', [{ ...t, daysPerYear: null }]).daysPerYear, null);
  assert.equal(db.leaveTypes.length, 4);
  assert.throws(() => run(db, ADMIN, 'hr.saveLeaveType', [{ name: 'Another', code: 'CL', daysPerYear: 1 }]), { code: 'VALIDATION', message: /short code already exists/ });
  assert.throws(() => run(db, ADMIN, 'hr.saveLeaveType', [{ name: 'Half', code: 'HF', daysPerYear: 1.25 }]), { code: 'VALIDATION' });
  assert.throws(() => run(db, ADMIN, 'hr.saveLeaveType', [{ name: 'Bad', code: 'B4D', daysPerYear: 1 }]), { code: 'VALIDATION' });
  for (const who of [TEACHER_PA, ACCOUNTANT, DRIVER, PARENT]) assert.throws(() => run(db, who, 'hr.saveLeaveType', [{ name: 'X type', code: 'XX', daysPerYear: 1 }]), { code: 'NOT_ALLOWED' });
});

test('sanction: only a principal decides; a rejection needs a note; a decision is stamped and audited; nothing is decided twice', () => {
  const db = seed();
  const a = apply(db, TEACHER_PA, 'CL', '2026-10-05', '2026-10-06');
  for (const who of [TEACHER_PA, TEACHER_PB, ACCOUNTANT, DRIVER, PARENT]) assert.throws(() => run(db, who, 'hr.decideLeave', [a.id, { decision: 'approve' }]), { code: 'NOT_ALLOWED' });
  assert.throws(() => run(db, ADMIN, 'hr.decideLeave', [a.id, { decision: 'reject', note: '' }]), { code: 'VALIDATION', message: /note is required/ });
  assert.throws(() => run(db, ADMIN, 'hr.decideLeave', [a.id, { decision: 'maybe' }]), { code: 'VALIDATION' });
  const r = run(db, ADMIN, 'hr.decideLeave', [a.id, { decision: 'approve', note: 'Enjoy' }]);
  assert.deepEqual([r.status, r.decidedBy, r.decisionNote, r.selfApproved], ['approved', 'stf-principal', 'Enjoy', false]);
  assert.deepEqual([db.auditLog.at(-1).entity, db.auditLog.at(-1).action], ['staffLeave', 'approve']);
  assert.ok(!db.auditLog.at(-1).summary.includes('Family matter'));
  assert.throws(() => run(db, ADMIN, 'hr.decideLeave', [a.id, { decision: 'reject', note: 'Changed my mind' }]), { code: 'VALIDATION', message: /already approved/ });
  assert.throws(() => run(db, ADMIN, 'hr.decideLeave', ['slv-none', { decision: 'approve' }]), { code: 'NOT_FOUND' });
});

test('approval re-checks the balance: a request the balance no longer covers is refused until the balance is adjusted', () => {
  const db = seed();
  const sl = type(db, 'SL').id;
  run(db, ADMIN, 'hr.adjustBalance', [{ staffId: 'stf-teacher-pa', typeId: sl, academicYearId: AY, days: 2, reason: 'Opening balance' }]);
  const a = apply(db, TEACHER_PA, 'SL', '2026-10-05', '2026-10-14'); // 8 of 8
  db.leaveAdjustments.length = 0; // the opening balance was entered by mistake and removed
  assert.throws(() => run(db, ADMIN, 'hr.decideLeave', [a.id, { decision: 'approve' }]), { code: 'VALIDATION', message: /no longer covers.*2 days short/ });
  assert.equal(run(db, ADMIN, 'hr.decideLeave', [a.id, { decision: 'reject', note: 'Balance was wrong; apply again' }]).status, 'rejected');
});

test("a principal's own leave: with another principal it needs the other one; the only principal may approve it, marked self-approved", () => {
  const db = seed();
  const own = apply(db, ADMIN, 'CL', '2026-10-05', '2026-10-05');
  assert.deepEqual(approvalRule(db, own, 'stf-principal'), { allowed: true, self: true, reason: null });
  const solo = structuredClone(db);
  const r = run(solo, ADMIN, 'hr.decideLeave', [own.id, { decision: 'approve' }]);
  assert.deepEqual([r.status, r.selfApproved, r.decidedBy], ['approved', true, 'stf-principal']);
  assert.match(solo.auditLog.at(-1).summary, /self-approved/);

  db.staff.push({ ...db.staff.find(s => s.id === 'stf-principal'), id: 'stf-principal-2', firstName: 'Second', email: 'principal2@example.com' });
  const SECOND = { role: 'admin', staffId: 'stf-principal-2' };
  assert.equal(approvalRule(db, own, 'stf-principal').allowed, false);
  assert.throws(() => run(db, ADMIN, 'hr.decideLeave', [own.id, { decision: 'approve' }]), { code: 'NOT_ALLOWED', message: /other principal/ });
  const r2 = run(db, SECOND, 'hr.decideLeave', [own.id, { decision: 'approve' }]);
  assert.deepEqual([r2.status, r2.selfApproved, r2.decidedBy], ['approved', false, 'stf-principal-2']);
  // a principal taken off the staff no longer counts as "the other principal"
  const own2 = apply(db, ADMIN, 'CL', '2026-10-06', '2026-10-06');
  db.staff.find(s => s.id === 'stf-principal-2').active = false;
  assert.equal(run(db, ADMIN, 'hr.decideLeave', [own2.id, { decision: 'approve' }]).selfApproved, true);
});

test('cancel: the applicant cancels a pending request, or approved leave before it starts; after that only the principal, with a reason', () => {
  const db = seed();
  const p1 = apply(db, TEACHER_PA, 'CL', '2026-10-05', '2026-10-05');
  assert.throws(() => run(db, TEACHER_PB, 'hr.cancelLeave', [p1.id, {}]), { code: 'NOT_FOUND' }, "a colleague's leave does not exist for a teacher");
  assert.throws(() => run(db, ADMIN, 'hr.cancelLeave', [p1.id, { reason: 'No' }]), { code: 'NOT_ALLOWED' }, 'a pending request is decided, not cancelled, by the principal');
  assert.equal(run(db, TEACHER_PA, 'hr.cancelLeave', [p1.id, {}]).status, 'cancelled');
  assert.throws(() => run(db, TEACHER_PA, 'hr.cancelLeave', [p1.id, {}]), { code: 'VALIDATION', message: /already cancelled/ });

  const a = apply(db, TEACHER_PA, 'CL', '2026-10-06', '2026-10-07');
  run(db, ADMIN, 'hr.decideLeave', [a.id, { decision: 'approve' }]);
  assert.equal(bal(db, 'stf-teacher-pa', 'CL').available, 10);
  assert.throws(() => run(db, TEACHER_PA, 'hr.cancelLeave', [a.id, {}], '2026-10-06'), { code: 'VALIDATION', message: /has started/ });
  assert.throws(() => run(db, ADMIN, 'hr.cancelLeave', [a.id, { reason: '' }], '2026-10-06'), { code: 'VALIDATION', message: /Reason is required/ });
  const c = run(db, ADMIN, 'hr.cancelLeave', [a.id, { reason: 'Came to work both days' }], '2026-10-08');
  assert.deepEqual([c.status, c.cancelledBy, c.cancelReason], ['cancelled', 'stf-principal', 'Came to work both days']);
  assert.equal(bal(db, 'stf-teacher-pa', 'CL').available, 12, 'the days come back');

  const b = apply(db, TEACHER_PA, 'CL', '2026-10-12', '2026-10-12');
  run(db, ADMIN, 'hr.decideLeave', [b.id, { decision: 'approve' }]);
  assert.equal(run(db, TEACHER_PA, 'hr.cancelLeave', [b.id, {}], '2026-10-09').status, 'cancelled', 'approved leave, before its first day');
});

test('who applies: every staff role for themselves only; a parent never; a closed staff record has no persona', () => {
  const db = seed();
  for (const who of [ADMIN, TEACHER_PA, ACCOUNTANT, DRIVER]) assert.equal(apply(db, who, 'CL', '2026-10-05', '2026-10-05').staffId, who.staffId);
  assert.throws(() => apply(db, PARENT, 'CL', '2026-10-06', '2026-10-06'), { code: 'NOT_ALLOWED' });
  // the applicant is always the signed-in person: a staffId in the arguments is ignored
  const r = run(db, TEACHER_PB, 'hr.applyLeave', [{ staffId: 'stf-teacher-pa', typeId: type(db, 'CL').id, fromDate: '2026-10-06', toDate: '2026-10-06', reason: 'Family matter' }]);
  assert.equal(r.staffId, 'stf-teacher-pb');
  for (const n of ['hr.saveLeaveType', 'hr.adjustBalance', 'hr.applyLeave', 'hr.decideLeave', 'hr.cancelLeave']) assert.equal(COMMANDS[n].slice, 'hr');
});

test('visibility (demo api, as RLS): staff see only their own leave; the principal all; the accountant approved dates without reasons; a parent nothing', async () => {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => NOW });
  await api.ready();
  api.session.set('persona-stf-teacher-pa');
  const mine = await api.hr.myRequests();
  assert.ok(mine.length > 0 && mine.every(r => r.staffId === 'stf-teacher-pa'));
  assert.equal((await api.hr.types()).length, 3);
  await assert.rejects(api.hr.requests(), { code: 'NOT_ALLOWED' });
  await assert.rejects(api.hr.balances(), { code: 'NOT_ALLOWED' });
  await assert.rejects(api.hr.awayToday(), { code: 'NOT_ALLOWED' });
  await assert.rejects(api.hr.approvedLeave(), { code: 'NOT_ALLOWED' });
  api.session.set('persona-stf-driver-1');
  assert.ok((await api.hr.myRequests()).every(r => r.staffId === 'stf-driver-1'));
  await assert.rejects(api.hr.approvedLeave(), { code: 'NOT_ALLOWED' });
  api.session.set('persona-stf-accountant');
  const approved = await api.hr.approvedLeave();
  assert.deepEqual(approved.map(r => r.staffId), ['stf-teacher-float']);
  assert.deepEqual(Object.keys(approved[0]).sort(), ['days', 'fromDate', 'halfDay', 'id', 'staffId', 'staffName', 'toDate', 'typeCode', 'typeName'], 'no reason, no notes');
  await assert.rejects(api.hr.requests(), { code: 'NOT_ALLOWED' });
  api.session.set('persona-stf-principal');
  assert.equal(new Set((await api.hr.requests()).map(r => r.staffId)).size, 4);
  assert.equal(await api.hr.pendingCount(), 2);
  assert.deepEqual((await api.hr.awayToday()).map(r => r.staffId), ['stf-teacher-float']);
  assert.equal((await api.hr.balances()).staff.length, api.getDb().staff.filter(s => s.active !== false).length);
  api.session.set('persona-grd-01');
  for (const f of ['types', 'myRequests', 'myBalances', 'requests', 'approvedLeave']) await assert.rejects(api.hr[f](), { code: 'NOT_ALLOWED' }, f);
  await assert.rejects(api.hr.apply({}), { code: 'NOT_ALLOWED' });
});

test('audit log: the accountant does not read staff-leave decisions, cancellations or balance corrections (they would show a rejected or cancelled leave); the principal does', async () => {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => NOW });
  await api.ready();
  const HR_ENTITIES = ['staffLeave', 'leaveAdjustment'];
  api.session.set('persona-stf-principal');
  assert.ok((await api.audit.list({ entity: 'staffLeave' })).length > 0, 'the sample data has staff-leave audit rows (filtered: the log pages at 100 rows)');
  api.session.set('persona-stf-accountant');
  const rows = await api.audit.list({});
  assert.ok(rows.length > 0, 'the accountant still reads the rest of the log');
  assert.ok(!rows.some(r => HR_ENTITIES.includes(r.entity)));
  for (const entity of HR_ENTITIES) assert.deepEqual(await api.audit.list({ entity }), [], entity);
});
