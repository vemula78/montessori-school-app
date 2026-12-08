// Phase 7A through the real command function (local stack, fake data; migration 0017): a parent's pick-up change for one
// day reaches the child's teacher (who marks it Seen) and never the driver or the accountant; the person collecting must
// already be on the child's pick-up list; parents never see the lesson planner and cannot write to it; Given records
// progress through the existing progress.record command exactly once.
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
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const snapshot = async who => (await rpcAs(who.token, 'my_snapshot')).data;

before(async () => {
  [admin, tpa, acct, driver, parentBus, parentSib] = await Promise.all(['principal@example.com', 'teacher-pa@example.com', 'accountant@example.com', 'driver1@example.com',
    'parent-bus@example.com', 'parent-siblings@example.com'].map(signIn));
});

test('pick-up change: the collector must be on the child\'s list; the teacher reads it and marks it Seen; never the driver or the accountant', async () => {
  assert.equal((await snapshot(admin)).schemaVersion, SCHEMA_VERSION);
  const ira = psql(`select id from pickup_contacts where student_id = 'stu-04' and status = 'active' order by id limit 1`);
  const neels = psql(`select id from pickup_contacts where student_id = 'stu-01' and status = 'active' order by id limit 1`);
  assert.ok(ira && neels, 'the seed has a pick-up person for each child');
  // a school day from two days ahead with no active change for stu-04 yet (the seed has one on the next school day)
  let day = null, r = null;
  for (let i = 2; i < 20 && !day; i++) {
    const d = addDays(istToday(), i);
    if (psql(`select count(*) from pickup_changes where student_id = 'stu-04' and date = '${d}' and status = 'active'`) !== '0') continue;
    invalid(await command(parentBus.token, 'pickup.requestChange', { studentId: 'stu-04', date: d, kind: 'collector', contactId: neels }), 'another child\'s person');
    invalid(await command(parentBus.token, 'pickup.requestChange', { studentId: 'stu-04', date: d, kind: 'collector', contactId: 'grd-02' }), 'never a free id');
    invalid(await command(parentBus.token, 'pickup.requestChange', { studentId: 'stu-04', date: d, kind: 'collector', name: 'A new uncle' }), 'never a new person');
    r = await command(parentBus.token, 'pickup.requestChange', { studentId: 'stu-04', date: d, kind: 'collector', contactId: ira, note: 'Fake test: aunt collects' });
    if (r.status === 200) day = d; else assert.equal(r.data.error.code, 'VALIDATION', JSON.stringify(r.data)); // a weekly off or holiday
  }
  const c = ok(r, 'request');
  assert.deepEqual([c.studentId, c.date, c.kind, c.contactId, c.status], ['stu-04', day, 'collector', ira, 'active']);
  refused(await command(parentSib.token, 'pickup.requestChange', { studentId: 'stu-04', date: day, kind: 'late', time: '16:00' }), 'another family\'s child');
  invalid(await command(parentBus.token, 'pickup.requestChange', { studentId: 'stu-04', date: day, kind: 'late', time: '16:00' }), 'one per child and day');

  for (const who of [admin, tpa]) assert.ok((await snapshot(who)).pickupChanges.some(x => x.id === c.id), 'the principal and the child\'s teacher');
  for (const who of [driver, acct, parentSib]) assert.ok(!((await snapshot(who)).pickupChanges || []).some(x => x.id === c.id), 'never the driver, the accountant or another family');
  for (const who of [driver, acct, parentBus]) refused(await command(who.token, 'pickup.markChangeSeen', c.id), 'only staff of the child mark it seen');
  const seen = ok(await command(tpa.token, 'pickup.markChangeSeen', c.id), 'seen');
  assert.equal(seen.seenBy, 'stf-teacher-pa');
  assert.ok((await snapshot(parentBus)).pickupChanges.find(x => x.id === c.id).seenAt, 'the family sees it was seen');
  const w = ok(await command(parentBus.token, 'pickup.withdrawChange', c.id), 'withdraw before the day');
  assert.equal(w.status, 'withdrawn');
  assert.equal(psql(`select count(*) from audit_log where doc->>'entityId' = '${c.id}'`), '3', 'request, seen, withdraw audited');
  assert.equal(psql(`select count(*) from audit_log where doc->>'entityId' = '${c.id}' and doc::text like '%aunt collects%'`), '0', 'never the note in the audit');
});

test('lesson planner: parents never see a plan or write one; Given records progress through progress.record exactly once', async () => {
  for (const who of [parentBus, parentSib, driver, acct]) assert.equal(((await snapshot(who)).lessonPlans || []).length, 0, 'no plan in the snapshot');
  const t = await snapshot(tpa);
  assert.ok(t.lessonPlans.length > 0, 'the teacher reads the class plan');
  const week = psql(`select max(week) from lesson_plans where week <= '${istToday()}'`);
  const item = t.lessonPlans.find(x => x.week === week && x.status === 'planned');
  assert.ok(item, 'a planned item this week');
  for (const who of [parentBus, parentSib]) {
    refused(await command(who.token, 'planner.add', { programId: 'prog-primary-a', week, items: [{ studentId: 'stu-04', presentationId: item.presentationId }] }), 'a parent never plans');
    notOk(await command(who.token, 'planner.give', { itemId: item.id, studentId: item.studentId }), 'a parent never gives');
  }
  refused(await command(driver.token, 'planner.give', { itemId: item.id, studentId: item.studentId }), 'nor a driver');
  invalid(await command(tpa.token, 'planner.give', { itemId: item.id, studentId: item.studentId === 'stu-01' ? 'stu-04' : 'stu-01' }), 'the child must match');

  const events = () => psql(`select count(*) from progress_events where doc->>'studentId' = '${item.studentId}' and doc->>'presentationId' = '${item.presentationId}'`);
  const before = Number(events());
  const date = istToday() > addDays(week, 5) ? addDays(week, 5) : istToday();
  const g = ok(await command(tpa.token, 'planner.give', { itemId: item.id, studentId: item.studentId, date }), 'given');
  assert.equal(g.item.status, 'given');
  assert.equal(g.item.progressEventId, g.event.id);
  assert.equal(Number(events()), before + 1, 'one progress record');
  assert.equal(psql(`select doc->>'status' from progress_events where id = '${g.event.id}'`), g.event.status);
  notOk(await command(tpa.token, 'planner.give', { itemId: item.id, studentId: item.studentId, date }), 'never twice');
  assert.equal(Number(events()), before + 1, 'still one progress record');
  assert.equal(psql(`select doc->>'progressEventId' from lesson_plans where id = '${item.id}'`), g.event.id);
  notOk(await command(tpa.token, 'planner.remove', item.id), 'a given item stays on the plan');
});
