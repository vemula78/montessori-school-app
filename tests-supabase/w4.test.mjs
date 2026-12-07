// Phase 4 through the real command function (local stack, fake data): admissions enquiries recorded by the office and
// admitted through people.addStudent; inventory items, movements and the teacher's scope; the "please send" received
// step; and each role's snapshot holds only what migration 0014 lets it read.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { signIn, command, rpcAs, psql, fn, local } from './helpers.mjs';
import { SCHEMA_VERSION } from '../src/store/schema.js';

let admin, tpa, acct, driver, parentBus;
const ok = (r, what = '') => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data)}`); return r.data.result; };
const refused = (r, what = '') => { assert.equal(r.status, 403, `${what} ${JSON.stringify(r.data)}`); assert.equal(r.data.error.code, 'NOT_ALLOWED', what); };
const invalid = (r, what = '') => { assert.notEqual(r.status, 200, what); assert.equal(r.data.error.code, 'VALIDATION', `${what} ${JSON.stringify(r.data)}`); };
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const cron = steps => fn('cron-daily', { steps }, null, { 'X-Cron-Secret': local().env.CRON_SECRET });
const snapshot = async who => (await rpcAs(who.token, 'my_snapshot')).data;
const enquiry = (over = {}) => ({ enquirerName: 'Fake Notrealsen', relationship: 'Mother', phone: '+91-90000-00598', email: '', childFirstName: 'Fake',
  childDob: plusDays(istToday(), -900), programId: 'prog-primary-a', startMonth: '2027-06', source: 'phone', notes: 'Fake note', ...over });

before(async () => {
  [admin, tpa, acct, driver, parentBus] = await Promise.all(['principal@example.com', 'teacher-pa@example.com', 'accountant@example.com', 'driver1@example.com', 'parent-bus@example.com'].map(signIn));
});

test('admissions: the office records and moves an enquiry; teachers, drivers and parents are refused and read none; admit goes through people.addStudent and leaves only the link', async () => {
  assert.equal((await snapshot(admin)).schemaVersion, SCHEMA_VERSION);
  for (const who of [tpa, driver, parentBus]) refused(await command(who.token, 'admissions.save', enquiry()), 'not the office');
  invalid(await command(acct.token, 'admissions.save', enquiry({ phone: '123' })), 'a bad phone');
  const e = ok(await command(acct.token, 'admissions.save', enquiry()), 'the accountant records');
  assert.deepEqual([e.status, e.programId], ['new', 'prog-primary-a']);
  assert.equal(ok(await command(acct.token, 'admissions.addActivity', e.id, { kind: 'call', text: 'Fake call' }), 'log').status, 'contacted');
  invalid(await command(admin.token, 'admissions.setStatus', e.id, { status: 'admitted' }), 'only through Admit');
  ok(await command(admin.token, 'admissions.setStatus', e.id, { status: 'visitBooked', visitDate: istToday(), visitTime: '11:00' }), 'visit');
  assert.equal(psql(`select status from enquiries where id = '${e.id}'`), 'visitBooked');

  assert.ok((await snapshot(acct)).enquiries.some(x => x.id === e.id), 'the accountant reads it');
  for (const who of [tpa, driver, parentBus]) assert.deepEqual((await snapshot(who)).enquiries, [], 'nothing for the rest');

  refused(await command(acct.token, 'admissions.markAdmitted', e.id, 'stu-01'), 'the accountant does not admit');
  const added = ok(await command(admin.token, 'people.addStudent', { admissionNo: 'ADM-W4-SB-1', firstName: 'Fake', lastName: 'Notrealsen', dob: plusDays(istToday(), -900), program: 'prog-primary-a',
    guardian1Name: 'Fake Notrealsen', guardian1Relation: 'Mother', guardian1Phone: '+91-90000-00598' }), 'the existing admission command');
  const linked = ok(await command(admin.token, 'admissions.markAdmitted', e.id, added.student.id), 'link');
  assert.deepEqual([linked.status, linked.studentId, linked.enquirerName, linked.phone], ['admitted', added.student.id, '', '']);
  assert.equal(psql(`select doc->>'phone' from enquiries where id = '${e.id}'`), '');
  assert.equal(psql(`select count(*) from audit_log where doc->>'entity' = 'enquiry' and doc->>'summary' like '%Notrealsen%'`), '0', 'no name in the audit');
});

test('inventory: the principal adds items; the teacher records for Primary A and whole-school items only; quantity never below 0; parents and drivers read nothing', async () => {
  refused(await command(tpa.token, 'inventory.saveItem', { name: 'Fake jugs', kind: 'material', programId: 'prog-primary-a', quantity: 2, unit: 'jugs' }), 'a teacher');
  const pa = ok(await command(admin.token, 'inventory.saveItem', { name: 'Fake jugs', kind: 'material', programId: 'prog-primary-a', quantity: 2, unit: 'jugs' }), 'add');
  const pb = ok(await command(admin.token, 'inventory.saveItem', { name: 'Fake rods', kind: 'material', programId: 'prog-primary-b', quantity: 1, unit: 'set' }), 'add pb');
  const school = ok(await command(admin.token, 'inventory.saveItem', { name: 'Fake glue', kind: 'consumable', programId: null, quantity: 5, unit: 'tubes', reorderLevel: 2 }), 'add school');
  const m = ok(await command(tpa.token, 'inventory.record', { itemId: school.id, kind: 'out', reason: 'used', quantity: 3 }), 'teacher, whole school');
  assert.deepEqual([m.before, m.after], [5, 2]);
  invalid(await command(tpa.token, 'inventory.record', { itemId: school.id, kind: 'out', reason: 'used', quantity: 3 }), 'below 0');
  ok(await command(tpa.token, 'inventory.record', { itemId: pa.id, kind: 'check', condition: 'damaged' }), 'teacher, own programme');
  refused(await command(tpa.token, 'inventory.record', { itemId: pb.id, kind: 'check', condition: 'worn' }), 'another programme');
  for (const who of [acct, driver, parentBus]) refused(await command(who.token, 'inventory.record', { itemId: school.id, kind: 'in', reason: 'purchase', quantity: 1 }), 'no recording');
  assert.equal(psql(`select doc->>'quantity' from inventory_items where id = '${school.id}'`), '2');
  const t = await snapshot(tpa);
  assert.ok(t.inventoryItems.some(x => x.id === pa.id) && t.inventoryItems.some(x => x.id === school.id) && !t.inventoryItems.some(x => x.id === pb.id));
  assert.ok(t.inventoryMovements.every(x => t.inventoryItems.some(i => i.id === x.itemId)), 'only those items\' movements');
  assert.ok((await snapshot(acct)).inventoryItems.some(x => x.id === pb.id), 'the accountant reads all');
  for (const who of [driver, parentBus]) {
    const s = await snapshot(who);
    assert.deepEqual([s.inventoryItems, s.inventoryMovements], [[], []]);
  }
});

test('"please send" received: the class teacher marks it once; the parent reads receivedAt; other roles are refused', async () => {
  const kid = 'stu-04'; // grd-02's child in Primary A
  const entry = ok(await command(tpa.token, 'diary.add', { studentId: kid, date: istToday(), type: 'needs', data: { items: ['wipes'], note: '' } }), 'ask');
  for (const who of [acct, driver, parentBus]) refused(await command(who.token, 'diary.markReceived', entry.id), 'not staff of the child');
  const r = ok(await command(tpa.token, 'diary.markReceived', entry.id), 'received');
  assert.equal(r.receivedBy, 'stf-teacher-pa');
  invalid(await command(admin.token, 'diary.markReceived', entry.id), 'once');
  const mine = (await snapshot(parentBus)).diaryEntries.find(x => x.id === entry.id);
  assert.ok(mine && mine.receivedAt, 'the family sees it arrived');
});

test('retention: cron-daily deletes an enquiry 30 days after it was closed (declined) and reports enquiriesDue; an open one stays', async () => {
  const closed = ok(await command(acct.token, 'admissions.save', enquiry({ phone: '+91-90000-00597' })), 'record');
  ok(await command(acct.token, 'admissions.setStatus', closed.id, { status: 'declined' }), 'decline');
  const open = ok(await command(acct.token, 'admissions.save', enquiry({ phone: '+91-90000-00596' })), 'record open');
  psql(`update enquiries set doc = jsonb_set(doc, '{closedOn}', to_jsonb('${plusDays(istToday(), -31)}'::text)) where id = '${closed.id}'`);
  const r = await cron(['retention']);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.report.retention.enquiriesDue >= 1, JSON.stringify(r.data.report.retention));
  assert.equal(psql(`select count(*) from enquiries where id = '${closed.id}'`), '0', 'the closed enquiry is gone');
  assert.equal(psql(`select count(*) from enquiries where id = '${open.id}'`), '1', 'the open one stays');
});
