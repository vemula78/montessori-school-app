// Phase 9 over HTTP (local stack, fake data; migration 0019): the principal's sign-in snapshot leaves out the deferred
// collections and sends the dated registers from their window on; rpc my_collection then brings each one, exactly as RLS
// lets the caller read it; other roles' snapshots are unchanged; a write is seen by the next my_collection.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { signIn, command, rpcAs, http, local, psql } from './helpers.mjs';

const DEFERRED = ['progressEvents', 'observations', 'photos', 'lessonPlans', 'noticeReceipts'];
const DATED = ['diaryEntries', 'attendance', 'pickups', 'staffAttendance'];
let admin, acct, tpa, parentBus;
const snapshot = async who => (await rpcAs(who.token, 'my_snapshot')).data;
const collection = async (who, name, from, to) => {
  const r = await rpcAs(who.token, 'my_collection', { p_name: name, ...(from ? { p_from: from } : {}), ...(to ? { p_to: to } : {}) });
  assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.data)}`);
  return r.data;
};
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

before(async () => {
  [admin, acct, tpa, parentBus] = await Promise.all(['principal@example.com', 'accountant@example.com', 'teacher-pa@example.com', 'parent-bus@example.com'].map(signIn));
});

test('the principal gets the small snapshot, then each deferred collection through my_collection', async () => {
  const s = await snapshot(admin);
  assert.equal(s.status, 'active');
  assert.deepEqual(s.deferred, DEFERRED);
  const week = addDays(istToday(), -7);
  assert.deepEqual(Object.keys(s.windows).sort(), [...DATED].sort());
  for (const k of ['diaryEntries', 'attendance', 'pickups']) assert.equal(s.windows[k], week, k);
  for (const k of DEFERRED) assert.deepEqual(s[k], [], `${k} is left out`);
  for (const k of DATED) assert.ok(s[k].every(r => r.date >= s.windows[k]), `${k} from its window on`);
  assert.equal(typeof s.summary.noticeAck.receipts, 'number');
  for (const k of DEFERRED) {
    const rows = await collection(admin, k);
    assert.ok(Array.isArray(rows), k);
    if (k !== 'photos') assert.ok(rows.length > 0, `${k}: the seed has rows`);
  }
  assert.equal((await collection(admin, 'noticeReceipts')).length, Number(psql('select count(*) from notice_receipts')), 'every receipt, as before');
  // a dated collection, whole or for a range
  const all = await collection(admin, 'attendance');
  const day = all.map(r => r.date).sort()[0];
  const one = await collection(admin, 'attendance', day, day);
  assert.ok(one.length > 0 && one.every(r => r.date === day));
  assert.deepEqual(one, all.filter(r => r.date === day));
});

test('the accountant: receipts deferred, staff attendance date and status only', async () => {
  const s = await snapshot(acct);
  assert.deepEqual(s.deferred, DEFERRED);
  assert.deepEqual(s.noticeReceipts, []);
  assert.ok((await collection(acct, 'noticeReceipts')).length > 0);
  const sa = await collection(acct, 'staffAttendance');
  assert.ok(sa.length > 0 && sa.every(r => Object.keys(r).sort().join() === 'date,id,staffId,status'), 'never a note');
  assert.deepEqual(await collection(acct, 'progressEvents'), [], 'RLS: nothing of the learning record');
});

test('teacher and parent snapshots are unchanged: nothing deferred, and my_collection gives only what RLS gives them', async () => {
  const t = await snapshot(tpa);
  assert.equal(t.deferred, undefined);
  assert.equal(t.windows, undefined);
  assert.ok(t.progressEvents.length > 0 && t.noticeReceipts.length > 0);
  assert.deepEqual(await collection(tpa, 'progressEvents'), t.progressEvents);
  const p = await snapshot(parentBus);
  assert.equal(p.deferred, undefined);
  const mine = await collection(parentBus, 'noticeReceipts');
  assert.ok(mine.length > 0 && mine.every(r => r.guardianId === 'grd-02'), 'own receipts only');
  assert.deepEqual(mine, p.noticeReceipts);
  assert.deepEqual(await collection(parentBus, 'lessonPlans'), [], 'never the planner');
});

test('refusals: no sign-in, an unknown name, a range on an undated collection', async () => {
  const anon = await http('POST', `${local().url}/rest/v1/rpc/my_collection`, { body: { p_name: 'noticeReceipts' }, headers: { apikey: local().anon } });
  assert.notEqual(anon.status, 200, 'anon');
  assert.notEqual((await rpcAs(admin.token, 'my_collection', { p_name: 'students' })).status, 200);
  assert.notEqual((await rpcAs(admin.token, 'my_collection', { p_name: 'observations', p_from: '2026-01-01' })).status, 200);
});

test('a write is in the next my_collection (the app refetches what it had loaded after each write)', async () => {
  const kid = 'stu-01';
  const r = await command(tpa.token, 'observations.add', { studentId: kid, date: istToday(), area: 'math', text: 'Fake Phase 9 observation.' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const id = r.data.result.id || r.data.result.observation?.id;
  assert.deepEqual((await snapshot(admin)).observations, [], 'still left out of the snapshot');
  assert.ok((await collection(admin, 'observations')).some(o => o.id === id), 'the principal reads it on first use');
});
