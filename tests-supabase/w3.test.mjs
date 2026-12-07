// Batch 2 through the real command function (local stack, fake data): a parent authorises a medicine and the teacher
// records a dose; staff documents keep at most 4 characters of a reference; the call list of an urgent notice; and each
// role's snapshot holds only what migration 0013 lets it read.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { signIn, command, rpcAs, psql } from './helpers.mjs';
import { SCHEMA_VERSION } from '../src/store/schema.js';

let admin, tpa, acct, driver, parentBus;
const ok = (r, what = '') => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data)}`); return r.data.result; };
const refused = (r, what = '') => { assert.equal(r.status, 403, `${what} ${JSON.stringify(r.data)}`); assert.equal(r.data.error.code, 'NOT_ALLOWED', what); };
const invalid = (r, what = '') => { assert.notEqual(r.status, 200, what); assert.equal(r.data.error.code, 'VALIDATION', `${what} ${JSON.stringify(r.data)}`); };
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const snapshot = async who => (await rpcAs(who.token, 'my_snapshot')).data;

before(async () => {
  [admin, tpa, acct, driver, parentBus] = await Promise.all(['principal@example.com', 'teacher-pa@example.com', 'accountant@example.com', 'driver1@example.com', 'parent-bus@example.com'].map(signIn));
});

test('medication: the parent authorises for their own child, the teacher records a dose, staff never authorise; the accountant and the driver read nothing', async () => {
  const snap = await snapshot(parentBus);
  assert.equal(snap.schemaVersion, SCHEMA_VERSION);
  const today = istToday();
  const args = { studentId: 'stu-04', medicine: 'Fake syrup (sample)', dose: '5 ml', route: 'mouth', times: ['09:30', '13:00'], fromDate: today, toDate: plusDays(today, 3), storage: 'Fake shelf', declared: true };
  refused(await command(tpa.token, 'medication.authorise', args), 'a teacher');
  refused(await command(parentBus.token, 'medication.authorise', { ...args, studentId: 'stu-06' }), "another family's child");
  invalid(await command(parentBus.token, 'medication.authorise', { ...args, declared: false }), 'no declaration');
  const a = ok(await command(parentBus.token, 'medication.authorise', args), 'authorise');
  assert.deepEqual([a.studentId, a.guardianId, a.status], ['stu-04', 'grd-02', 'active']);
  assert.equal(psql(`select status from med_authorisations where id = '${a.id}'`), 'active');

  refused(await command(acct.token, 'medication.recordDose', { authId: a.id, outcome: 'given', slot: '09:30' }), 'the accountant');
  refused(await command(driver.token, 'medication.recordDose', { authId: a.id, outcome: 'given', slot: '09:30' }), 'a driver');
  refused(await command(parentBus.token, 'medication.recordDose', { authId: a.id, outcome: 'given', slot: '09:30' }), 'a parent');
  const d = ok(await command(tpa.token, 'medication.recordDose', { authId: a.id, outcome: 'given', slot: '09:30', witnessId: 'stf-principal', note: 'Fake note' }), 'record');
  assert.deepEqual([d.date, d.givenBy, d.dose, d.slot], [today, 'stf-teacher-pa', '5 ml', '09:30']);
  invalid(await command(admin.token, 'medication.recordDose', { authId: a.id, outcome: 'given', slot: '09:30' }), 'the same slot twice');

  const mine = await snapshot(parentBus);
  assert.ok(mine.medAuthorisations.some(x => x.id === a.id) && mine.medDoses.some(x => x.id === d.id), 'the family reads its own log');
  assert.ok(mine.medAuthorisations.every(x => ['stu-03', 'stu-04'].includes(x.studentId)));
  assert.ok((await snapshot(tpa)).medDoses.some(x => x.id === d.id), 'the class teacher');
  for (const who of [acct, driver]) {
    const s = await snapshot(who);
    assert.deepEqual([s.medAuthorisations, s.medDoses], [[], []]);
  }
  refused(await command(tpa.token, 'medication.stop', a.id), 'staff never stop a medicine');
  assert.equal(ok(await command(parentBus.token, 'medication.stop', a.id), 'stop').status, 'stopped');
  invalid(await command(tpa.token, 'medication.recordDose', { authId: a.id, outcome: 'given', slot: '13:00' }), 'after it was stopped');
  assert.equal(psql(`select count(*) from audit_log where doc->>'entity' = 'medication' and doc->>'summary' like '%${a.id}%'`), '1', 'the dose is audited by id');
});

test('staff documents: the principal keeps them; a longer reference is refused by the server; every other staff member reads only their own', async () => {
  invalid(await command(admin.token, 'staffDocs.save', { staffId: 'stf-driver-2', type: 'drivingLicence', refLast4: 'KA-0120-1234', expiresOn: plusDays(istToday(), 400) }), 'more than 4 characters');
  refused(await command(tpa.token, 'staffDocs.save', { staffId: 'stf-teacher-pa', type: 'firstAid' }), 'a teacher');
  const doc = ok(await command(admin.token, 'staffDocs.save', { staffId: 'stf-driver-2', type: 'drivingLicence', refLast4: '1234', expiresOn: plusDays(istToday(), 400) }), 'save');
  assert.equal(psql(`select doc->>'refLast4' from staff_documents where id = '${doc.id}'`), '1234');
  assert.ok((await snapshot(admin)).staffDocuments.some(x => x.id === doc.id));
  for (const [who, id] of [[tpa, 'stf-teacher-pa'], [acct, 'stf-accountant'], [driver, 'stf-driver-1']]) {
    const rows = (await snapshot(who)).staffDocuments;
    assert.ok(rows.length > 0 && rows.every(x => x.staffId === id), id);
  }
  assert.deepEqual((await snapshot(parentBus)).staffDocuments, []);
  assert.equal(ok(await command(admin.token, 'staffDocs.remove', doc.id), 'remove').status, 'removed');
});

test('urgent notice: pushed as urgent, the call list refuses a mark before 30 minutes; the seeded one (sent two hours earlier) takes a call mark from the class teacher', async () => {
  const n = ok(await command(admin.token, 'notices.send', { title: 'Fake urgent notice', body: 'Fake text.', audience: { scope: 'program', programIds: ['prog-primary-a'] }, urgent: true }), 'send');
  assert.deepEqual([n.urgent, n.important], [true, true]);
  invalid(await command(admin.token, 'notices.markCalled', n.id, 'grd-02'), 'before 30 minutes');
  const seeded = psql("select id from notices where doc->>'urgent' = 'true' and doc->>'title' like 'Water supply%'");
  assert.ok(seeded, 'the seeded urgent notice');
  const g = psql(`select doc->>'guardianId' from notice_receipts where doc->>'noticeId' = '${seeded}' and doc->>'readAt' is null and doc->>'calledAt' is null and doc->>'guardianId' <> 'grd-01' order by id limit 1`);
  assert.ok(g, 'a family that has not read it and was not called');
  refused(await command(acct.token, 'notices.markCalled', seeded, g), 'the accountant');
  const r = ok(await command(tpa.token, 'notices.markCalled', seeded, g), 'the class teacher marks a call');
  assert.equal(r.calledBy, 'stf-teacher-pa');
  assert.equal(psql(`select doc->>'calledBy' from notice_receipts where doc->>'noticeId' = '${seeded}' and doc->>'guardianId' = '${g}'`), 'stf-teacher-pa');
  ok(await command(tpa.token, 'notices.unmarkCalled', seeded, g), 'undo');
  assert.equal(psql(`select doc->>'calledAt' from notice_receipts where doc->>'noticeId' = '${seeded}' and doc->>'guardianId' = '${g}'`), '');
});
