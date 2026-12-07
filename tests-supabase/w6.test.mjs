// Phase 6B through the real command function and cron-trips' step (local stack, fake data): a scheduled notice is a
// draft only its author and the principal read, and cron's noticesDue sends it exactly once; a staff circular never
// reaches a parent; a parent's contact-details request is approved through people.updateGuardian; the accountant's
// staff attendance carries no note (migration 0016).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { signIn, command, rpcAs, restAs, psql, fn, local } from './helpers.mjs';
import { SCHEMA_VERSION } from '../src/store/schema.js';

let admin, tpa, acct, driver, parentBus, parentSib;
const ok = (r, what = '') => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data)}`); return r.data.result; };
const refused = (r, what = '') => { assert.equal(r.status, 403, `${what} ${JSON.stringify(r.data)}`); assert.equal(r.data.error.code, 'NOT_ALLOWED', what); };
const invalid = (r, what = '') => { assert.notEqual(r.status, 200, what); assert.equal(r.data.error.code, 'VALIDATION', `${what} ${JSON.stringify(r.data)}`); };
const notOk = (r, what = '') => assert.notEqual(r.status, 200, `${what} ${JSON.stringify(r.data)}`);
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const snapshot = async who => (await rpcAs(who.token, 'my_snapshot')).data;
const cron = steps => fn('cron-daily', { steps }, null, { 'X-Cron-Secret': local().env.CRON_SECRET });
/** The IST wall time of the quarter hour at least 30 minutes from now, as the compose form sends it. */
function laterSlot() {
  const q = 15 * 60000;
  const t = new Date(Math.ceil((Date.now() + 30 * 60000) / q) * q + 330 * 60000).toISOString();
  return t.slice(0, 16);
}

before(async () => {
  [admin, tpa, acct, driver, parentBus, parentSib] = await Promise.all(['principal@example.com', 'teacher-pa@example.com', 'accountant@example.com', 'driver1@example.com',
    'parent-bus@example.com', 'parent-siblings@example.com'].map(signIn));
});

test('scheduled notice: a draft only the author and the principal read; cron-trips\' noticesDue sends it once; a rerun sends nothing', async () => {
  assert.equal((await snapshot(admin)).schemaVersion, SCHEMA_VERSION);
  const draft = { title: 'Fake test: scheduled kit day', body: 'Bring a water bottle (test).', audience: { scope: 'program', programIds: ['prog-primary-a'] }, sendAt: laterSlot() };
  invalid(await command(tpa.token, 'notices.send', { ...draft, urgent: true }), 'urgent is never scheduled');
  refused(await command(tpa.token, 'notices.send', { ...draft, audience: { scope: 'school' } }), 'a teacher schedules for their programme only');
  const n = ok(await command(tpa.token, 'notices.send', draft), 'schedule');
  assert.equal(n.sentAt, null);
  assert.equal(psql(`select count(*) from notice_receipts where notice_id = '${n.id}'`), '0', 'no receipts while a draft');
  for (const who of [acct, driver, parentBus, parentSib]) assert.ok(!(await snapshot(who)).notices.some(x => x.id === n.id), 'hidden from others');
  for (const who of [admin, tpa]) assert.ok((await snapshot(who)).notices.some(x => x.id === n.id), 'the author and the principal');
  refused(await command(parentBus.token, 'notices.sendDue'), 'the system sends');
  // the time comes (the clock cannot be moved: the draft's time is moved back instead)
  psql(`update notices set doc = jsonb_set(doc, '{sendAt}', to_jsonb('2020-01-01T02:30:00.000Z'::text)) where id = '${n.id}'`);
  const r1 = await cron(['noticesDue']);
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  assert.ok(r1.data.report.noticesDue.noticeIds.includes(n.id), JSON.stringify(r1.data.report.noticesDue));
  const receipts = psql(`select count(*) from notice_receipts where notice_id = '${n.id}'`);
  assert.ok(Number(receipts) > 0, 'receipts at send time');
  assert.notEqual(psql(`select doc->>'sentAt' from notices where id = '${n.id}'`), '', 'sentAt stamped');
  const r2 = await cron(['noticesDue']);
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  assert.ok(!r2.data.report.noticesDue.noticeIds.includes(n.id), 'never twice');
  assert.equal(psql(`select count(*) from notice_receipts where notice_id = '${n.id}'`), receipts, 'the same receipts');
  assert.ok((await snapshot(parentBus)).notices.some(x => x.id === n.id), 'the family reads it once sent');
  assert.equal(psql(`select count(*) from audit_log where doc->>'entityId' = '${n.id}' and doc->>'action' = 'send'`), '1', 'one send in the audit');
});

test('staff circular: the principal only; teachers it was sent to read and acknowledge; never a parent; not the accountant when not addressed', async () => {
  const circ = { title: 'Fake test: staff meeting', body: 'Staff room at 16:00 (test).', audience: { scope: 'staff', roles: ['teacher'] }, requiresAck: true };
  for (const who of [tpa, acct, parentBus]) refused(await command(who.token, 'notices.send', circ), 'the principal sends circulars');
  const n = ok(await command(admin.token, 'notices.send', circ), 'send');
  assert.equal(psql(`select count(*) from notice_receipts where notice_id = '${n.id}'`), '0', 'no family receipt');
  assert.ok(Number(psql(`select count(*) from notice_staff_receipts where notice_id = '${n.id}'`)) >= 1);
  for (const who of [parentBus, parentSib]) {
    const s = await snapshot(who);
    assert.ok(!s.notices.some(x => x.id === n.id), 'not in a parent\'s snapshot');
    assert.ok(!(s.noticeStaffReceipts || []).length, 'no staff receipt for a parent');
    notOk(await command(who.token, 'notices.markRead', n.id), 'a parent cannot mark it read');
  }
  assert.ok(!(await snapshot(acct)).notices.some(x => x.id === n.id), 'teachers only');
  const t = await snapshot(tpa);
  assert.ok(t.notices.some(x => x.id === n.id) && t.noticeStaffReceipts.every(r => r.staffId === 'stf-teacher-pa'), 'the teacher reads it and only their receipt');
  const a = ok(await command(tpa.token, 'notices.acknowledge', n.id), 'acknowledge');
  assert.ok(a.ackAt && a.readAt);
  assert.equal(psql(`select count(*) from notice_staff_receipts where notice_id = '${n.id}' and doc->>'ackAt' is not null`), '1');
});

test('contact details: a parent asks for their own phone / alternate phone / address; the principal approves (people.updateGuardian) or declines with a reason', async () => {
  invalid(await command(parentBus.token, 'contacts.request', { email: 'x@example.com' }), 'never the email');
  const r = ok(await command(parentBus.token, 'contacts.request', { altPhone: '+91-90000-00876' }), 'request');
  assert.deepEqual([r.guardianId, r.status], ['grd-02', 'open']);
  invalid(await command(parentBus.token, 'contacts.request', { phone: '+91-90000-00877' }), 'one open at a time');
  for (const who of [tpa, acct, driver, parentBus]) refused(await command(who.token, 'contacts.approve', r.id), 'the principal decides');
  assert.ok(!(await snapshot(parentSib)).contactRequests.some(x => x.id === r.id), 'another family reads nothing of it');
  for (const who of [tpa, acct, driver]) assert.deepEqual((await snapshot(who)).contactRequests || [], [], 'staff other than the principal read none');
  const a = ok(await command(admin.token, 'contacts.approve', r.id), 'approve');
  assert.equal(a.status, 'approved');
  assert.equal((await snapshot(admin)).guardians.find(g => g.id === 'grd-02').altPhone, '+91-90000-00876', 'the change is applied');
  assert.equal(psql(`select count(*) from audit_log where doc->>'entity' = 'guardian' and doc->>'entityId' = 'grd-02' and doc->>'action' = 'correct' and doc->>'summary' like '%altPhone%'`) !== '0', true, 'audited as a correction');
  assert.equal(psql(`select count(*) from audit_log where doc->>'summary' like '%00876%'`), '0', 'no value in the audit');
  const d = ok(await command(parentBus.token, 'contacts.request', { address: '7 Fake Test Road, Demo Nagar' }), 'second request');
  invalid(await command(admin.token, 'contacts.decline', d.id, ''), 'a reason');
  ok(await command(admin.token, 'contacts.decline', d.id, 'Fake: please call the office'), 'decline');
  const mine = (await snapshot(parentBus)).contactRequests.filter(x => [r.id, d.id].includes(x.id)).map(x => x.status).sort();
  assert.deepEqual(mine, ['approved', 'declined']);
});

test('the accountant: staff attendance days without notes, the same days as the principal; no staff_attendance row', async () => {
  const day = istToday();
  ok(await command(admin.token, 'staffAttendance.mark', { staffId: 'stf-driver-2', date: day, status: 'halfDay', note: 'Fake w6: left at noon' }), 'mark with a note');
  const s = await snapshot(acct);
  const p = await snapshot(admin);
  assert.equal(s.staffAttendance.length, p.staffAttendance.length, 'every day');
  assert.ok(s.staffAttendance.every(x => Object.keys(x).sort().join() === 'date,id,staffId,status'), 'date and status only');
  assert.ok(!JSON.stringify(s).includes('Fake w6'), 'the note is nowhere in the accountant\'s snapshot');
  assert.ok(JSON.stringify(p.staffAttendance).includes('Fake w6'), 'the principal reads it');
  const rows = await restAs(acct.token, 'staff_attendance?select=id');
  assert.deepEqual(rows.data, [], 'no row of the table itself');
  const mark = s.staffAttendance.find(x => x.staffId === 'stf-driver-2' && x.date === day);
  assert.equal(mark?.status, 'halfDay');
});
