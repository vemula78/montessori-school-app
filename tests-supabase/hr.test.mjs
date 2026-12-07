// Staff leave through the real command function (local stack, fake data): a teacher applies, the principal sanctions,
// and each role's snapshot holds only what migration 0012 lets it read.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { signIn, command, rpcAs, psql } from './helpers.mjs';
import { SCHEMA_VERSION } from '../src/store/schema.js';

let admin, tpa, acct, driver, parentBus;
const ok = (r, what = '') => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data)}`); return r.data.result; };
const refused = (r, what = '') => { assert.equal(r.status, 403, `${what} ${JSON.stringify(r.data)}`); assert.equal(r.data.error.code, 'NOT_ALLOWED', what); };
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const snapshot = async who => (await rpcAs(who.token, 'my_snapshot')).data;

before(async () => {
  [admin, tpa, acct, driver, parentBus] = await Promise.all(['principal@example.com', 'teacher-pa@example.com', 'accountant@example.com', 'driver1@example.com', 'parent-bus@example.com'].map(signIn));
});

test('a teacher applies for leave; only the teacher and the principal read it; the principal approves; the accountant then reads its dates without the reason', async () => {
  const snap = await snapshot(tpa);
  assert.equal(snap.schemaVersion, SCHEMA_VERSION);
  const lwp = snap.leaveTypes.find(t => t.code === 'LWP');
  assert.ok(lwp, 'the seeded type with no limit');
  const from = plusDays(istToday(), 40), to = plusDays(from, 6); // a week: clear of the seed's requests, and it has working days
  refused(await command(parentBus.token, 'hr.applyLeave', { typeId: lwp.id, fromDate: from, toDate: to, reason: 'Fake' }), 'a parent');
  const r = ok(await command(tpa.token, 'hr.applyLeave', { typeId: lwp.id, fromDate: from, toDate: to, reason: 'Fake: visiting family' }), 'apply');
  assert.deepEqual([r.staffId, r.status], ['stf-teacher-pa', 'pending']);
  assert.ok(r.days >= 3 && r.days <= 5, `working days only: ${r.days}`);
  assert.equal(psql(`select status from staff_leave_requests where id = '${r.id}'`), 'pending');
  assert.equal(psql(`select doc->>'reason' is null from staff_leave_days where id = '${r.id}'`), 't', 'the dates row holds no reason');

  assert.ok((await snapshot(tpa)).staffLeaveRequests.some(x => x.id === r.id), 'the applicant');
  assert.ok((await snapshot(admin)).staffLeaveRequests.some(x => x.id === r.id && x.reason === 'Fake: visiting family'), 'the principal, with the reason');
  for (const who of [acct, driver]) assert.ok(!(await snapshot(who)).staffLeaveRequests.some(x => x.id === r.id), 'not a colleague while it is pending');
  assert.deepEqual((await snapshot(parentBus)).staffLeaveRequests, [], 'a parent reads no staff leave');
  assert.deepEqual((await snapshot(parentBus)).leaveTypes, []);

  refused(await command(tpa.token, 'hr.decideLeave', r.id, { decision: 'approve' }), 'a teacher cannot sanction');
  refused(await command(acct.token, 'hr.saveLeaveType', { name: 'Fake type', code: 'FK', daysPerYear: 1 }), 'the accountant sets no types');
  const d = ok(await command(admin.token, 'hr.decideLeave', r.id, { decision: 'approve', note: 'Fake: approved' }), 'approve');
  assert.deepEqual([d.status, d.decidedBy, d.selfApproved], ['approved', 'stf-principal', false]);

  const seen = (await snapshot(acct)).staffLeaveRequests.find(x => x.id === r.id);
  assert.ok(seen, "approved leave is in the accountant's snapshot");
  assert.deepEqual([seen.status, seen.reason, seen.decisionNote, seen.days], ['approved', null, null, r.days]);
  assert.ok(!(await snapshot(driver)).staffLeaveRequests.some(x => x.id === r.id), 'still not the driver');

  const overlap = await command(tpa.token, 'hr.applyLeave', { typeId: lwp.id, fromDate: from, toDate: from, reason: 'Fake' });
  assert.equal(overlap.data.error.code, 'VALIDATION', 'overlap with approved leave');
  assert.equal(ok(await command(tpa.token, 'hr.cancelLeave', r.id, {}), 'cancel before it starts').status, 'cancelled');
  assert.ok(!(await snapshot(acct)).staffLeaveRequests.some(x => x.id === r.id), 'a cancelled leave leaves the payroll view');
  assert.equal(psql(`select count(*) from audit_log where doc->>'entity' = 'staffLeave' and doc->>'entityId' = '${r.id}'`), '2', 'approve and cancel are audited');
});
