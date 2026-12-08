// Phase 6A: the real app's offline register queue. Only attendance.mark is queued (in the page's IndexedDB; here a
// memory store), as {requestId, name, args, queuedAt, by}. The remote command path is driven with a stub `call` that
// answers OFFLINE until the network "comes back" (no network). Plus the register screen drawn without a DOM against the
// demo api with a stubbed api.sync: queued rows show the waiting label and every value is escaped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSeed } from '../src/seed/seed-data.js';
import { createRemoteApi } from '../src/api/remote.js';
import { createApi, createSurface, ApiError, toApiError, op } from '../src/api/index.js';
import { memoryBackend } from '../src/store/storage.js';
import { memoryQueueStore, QUEUED_COMMANDS } from '../src/api/offline-queue.js';
import { href } from '../src/ui/router.js';

const NOW = new Date(2026, 9, 2, 10, 0, 0);
{
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const TODAY = '2026-10-02';
const EVIL = '"><img src=x onerror=alert(1)><script>alert(2)</script>';
const TEACHER = { userId: 'u-t', role: 'teacher', staffId: 'stf-teacher-pa', guardianId: null };
const snapshotOf = me => ({ status: 'active', me, revs: {}, remindersSent: [], ...buildSeed(NOW), auditLog: [] });

// window/document stubs: remote.js registers its `online` and `visibilitychange` handlers on them
const handlers = { online: [], visibilitychange: [] };
globalThis.window = { addEventListener(t, f) { (handlers[t] ||= []).push(f); } };
globalThis.document = { visibilityState: 'visible', addEventListener(t, f) { (handlers[t] ||= []).push(f); }, createElement: () => fake(), body: { appendChild() {} }, head: { appendChild() {} }, getElementById: () => null };
globalThis.location ??= { hash: '', reload() {} };
const fire = async (type) => { for (const f of handlers[type] || []) f(); await new Promise(r => setTimeout(r, 20)); };

function fakeSb(userId = 'u-t') {
  return {
    signOuts: 0,
    auth: {
      getSession: async () => ({ data: { session: { user: { id: userId, email: 't@example.com' }, access_token: 't' } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async function () { this.signedOut = true; return {}; },
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal1' } }) },
    },
    rpc: async () => ({ data: snapshotOf(TEACHER), error: null }),
    from() { const b = { select: () => b, eq: () => b, order: () => b, then: (res, rej) => Promise.resolve({ data: [], error: null }).then(res, rej) }; return b; },
    channel() { const ch = { on() { return ch; }, subscribe() { return ch; } }; return ch; },
    removeChannel() {},
  };
}
/** net.down: every call answers OFFLINE; net.refuse[name]: a coded refusal for that command. */
async function make({ store = memoryQueueStore(), userId = 'u-t' } = {}) {
  const net = { down: false, refuse: {} };
  const calls = [];
  const call = async (fnName, body) => {
    calls.push({ fnName, body: structuredClone(body) });
    if (net.down) throw new ApiError('OFFLINE', 'Cannot reach the school server');
    const r = net.refuse[body.name];
    if (r) throw new ApiError(r.code, r.message);
    return { result: { input: (body.args[1] || []).length, created: 1, changed: 0, unchanged: 0 } };
  };
  const api = await createRemoteApi({ supabaseUrl: 'http://127.0.0.1:9/', supabaseAnonKey: 'x' }, { createSurface, ApiError, toApiError, op, sb: fakeSb(userId), call, queueStore: store });
  await api.ready();
  return { api, calls, net, store };
}
const marks = calls => calls.filter(c => c.body.name === 'attendance.mark');

test('only attendance.mark is a queued command', () => {
  assert.deepEqual(QUEUED_COMMANDS, ['attendance.mark']);
});

test('a mark that cannot be sent is kept on the phone and sent once on recovery, with the SAME request id', async () => {
  const { api, calls, net } = await make();
  net.down = true;
  const r = await api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'present' }]);
  assert.equal(r.queued, true);
  assert.equal(marks(calls).length, 2, 'tried, retried once, then queued');
  const id = calls[0].body.requestId;
  assert.equal(calls[1].body.requestId, id);
  const p = await api.sync.pending();
  assert.equal(p.length, 1);
  assert.deepEqual({ id: p[0].id, date: p[0].date, marks: p[0].marks }, { id, date: TODAY, marks: [{ studentId: 'stu-01', status: 'present' }] });
  // still offline: Send now keeps it waiting
  assert.deepEqual(await api.sync.sendNow(), { sent: 0, refused: 0, waiting: 1, droppedOtherUser: 0 });
  net.down = false;
  const before = marks(calls).length;
  assert.deepEqual(await api.sync.sendNow(), { sent: 1, refused: 0, waiting: 0, droppedOtherUser: 0 });
  const sent = marks(calls).slice(before);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.requestId, id);
  assert.deepEqual(sent[0].body.args, calls[0].body.args, 'the same body: the server replays a committed request id only for the same args');
  assert.deepEqual(await api.sync.pending(), []);
  await api.sync.sendNow();
  assert.equal(marks(calls).length, before + 1, 'sent once');
});

test('the online event and the tab becoming visible send the queue', async () => {
  for (const ev of ['online', 'visibilitychange']) {
    const { api, calls, net } = await make();
    net.down = true;
    await api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'late' }]);
    net.down = false;
    await fire(ev);
    assert.deepEqual(await api.sync.pending(), [], ev);
    assert.equal(marks(calls).length, 3, ev);
  }
});

test('two marks keep their order; a new mark behind waiting ones goes after them and returns its own result once sent', async () => {
  const { api, calls, net } = await make();
  net.down = true;
  await api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'absent' }]);
  const r2 = await api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'present' }]);
  assert.equal(r2.queued, true);
  const ids = (await api.sync.pending()).map(x => x.id);
  assert.equal(ids.length, 2);
  net.down = false;
  const before = marks(calls).length;
  // the network is back, but two marks still wait: the third may not overtake them
  const r3 = await api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'late' }]);
  assert.ok(!r3.queued, 'sent with the queue');
  assert.equal(r3.input, 1);
  const sent = marks(calls).slice(before).map(c => c.body);
  assert.deepEqual(sent.slice(0, 2).map(b => b.requestId), ids);
  assert.deepEqual(sent.map(b => b.args[1][0].status), ['absent', 'present', 'late']);
  assert.deepEqual(await api.sync.pending(), []);
});

test('a refusal goes to "could not send" with its reason, is never retried automatically, and can be discarded', async () => {
  const { api, calls, net } = await make();
  net.down = true;
  await api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'present' }]);
  net.down = false;
  net.refuse['attendance.mark'] = { code: 'NOT_WORKING_DAY', message: 'Holiday' };
  assert.deepEqual(await api.sync.sendNow(), { sent: 0, refused: 1, waiting: 0, droppedOtherUser: 0 });
  const f = await api.sync.failed();
  assert.equal(f.length, 1);
  assert.equal(f[0].code, 'NOT_WORKING_DAY');
  assert.equal(f[0].reason, 'Holiday');
  assert.deepEqual(await api.sync.pending(), []);
  const n = marks(calls).length;
  await api.sync.sendNow();
  await fire('online');
  await fire('visibilitychange');
  assert.equal(marks(calls).length, n, 'not retried');
  assert.equal(await api.sync.discard(f[0].id), true);
  assert.deepEqual(await api.sync.failed(), []);
});

test('a refusal of a mark sent behind the queue is reported to the teacher at once, not parked', async () => {
  const { api, net } = await make();
  net.down = true;
  await api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'present' }]);
  net.down = false;
  net.refuse['attendance.mark'] = { code: 'VALIDATION', message: 'No' };
  await assert.rejects(api.attendance.mark(TODAY, [{ studentId: 'stu-02', status: 'present' }]), { code: 'VALIDATION' });
  const f = await api.sync.failed();
  assert.deepEqual(f.map(x => x.marks[0].studentId), ['stu-01'], 'the earlier queued mark is parked; the one on screen is not');
});

test('sign-out deletes the queue (waiting and could-not-send) and reports how many marks were lost', async () => {
  const { api, net, store } = await make();
  net.down = true;
  await api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'present' }, { studentId: 'stu-02', status: 'absent' }]);
  await api.attendance.mark(TODAY, [{ studentId: 'stu-03', status: 'present' }]);
  assert.equal(await api.sync.unsent(), 3);
  const r = await api.auth.signOut();
  assert.deepEqual(r, { discardedMarks: 3 });
  assert.deepEqual(await store.load(), { pending: [], failed: [] });
});

test('money and every other command are never queued: retry once, then the error', async () => {
  const { api, calls, net, store } = await make();
  net.down = true;
  await assert.rejects(api.fees.recordPayment({ invoiceId: 'inv-1', amountPaise: 100, mode: 'cash', paidOn: TODAY }), { code: 'OFFLINE' });
  await assert.rejects(api.fees.refund({ paymentId: 'pay-1', amountPaise: 100, reason: 'x' }), { code: 'OFFLINE' });
  await assert.rejects(api.diary.add({ studentId: 'stu-01', date: TODAY, type: 'activity', data: { text: 'x' } }), { code: 'OFFLINE' });
  assert.equal(calls.length, 6, 'each tried twice');
  assert.deepEqual(await store.load(), { pending: [], failed: [] });
  assert.equal(await api.sync.unsent(), 0);
});

test('no note or other free text is stored: an entry keeps only studentId and status', async () => {
  const { api, calls, net, store } = await make();
  net.down = true;
  await api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'absent', note: `fever ${EVIL}`, name: 'Neel' }]);
  const raw = JSON.stringify(await store.load());
  assert.ok(!raw.includes('fever') && !raw.includes('note') && !raw.includes('Neel'), raw);
  const [item] = (await store.load()).pending;
  assert.deepEqual(Object.keys(item).sort(), ['args', 'by', 'name', 'queuedAt', 'requestId']);
  assert.deepEqual(item.args, [TODAY, [{ studentId: 'stu-01', status: 'absent' }]]);
  assert.equal(item.by, 'u-t');
  assert.deepEqual(calls[0].body.args, item.args, 'the first attempt already sent the reduced args');
});

test('items queued by another user are never sent under this user: dropped and counted', async () => {
  const store = memoryQueueStore();
  await store.save({ pending: [{ requestId: 'req-other-0001', name: 'attendance.mark', args: [TODAY, [{ studentId: 'stu-01', status: 'absent' }]], queuedAt: NOW.toISOString(), by: 'u-other' }],
    failed: [{ requestId: 'req-other-0002', name: 'attendance.mark', args: [TODAY, [{ studentId: 'stu-02', status: 'absent' }]], queuedAt: NOW.toISOString(), by: 'u-other', failedAt: NOW.toISOString(), code: 'VALIDATION', reason: 'x' }] });
  const { api, calls } = await make({ store });
  assert.deepEqual(await api.sync.pending(), []);
  assert.deepEqual(await api.sync.failed(), []);
  await new Promise(r => setTimeout(r, 50)); // the start-up send drops them (2) before anything is sent
  assert.deepEqual(await store.load(), { pending: [], failed: [] });
  assert.deepEqual(await api.sync.sendNow(), { sent: 0, refused: 0, waiting: 0, droppedOtherUser: 0 });
  assert.equal(marks(calls).length, 0);
});

test('demo api.sync is empty: demo writes are local and never offline', async () => {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => NOW });
  await api.ready();
  assert.deepEqual(await api.sync.pending(), []);
  assert.deepEqual(await api.sync.failed(), []);
  assert.deepEqual(await api.sync.sendNow(), { sent: 0, refused: 0, waiting: 0, droppedOtherUser: 0 });
  assert.equal(await api.sync.unsent(), 0);
  assert.equal(await api.sync.discard('x'), false);
});

// ---------------- the register screen ----------------
function fake() {
  const children = new Map();
  let html = '';
  const el = {
    value: '', checked: false, disabled: false, textContent: '', className: '', files: [], dataset: {}, handlers: {}, children,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(t, f) { (el.handlers[t] ||= []).push(f); },
    querySelector(sel) { if (!children.has(sel)) children.set(sel, fake()); return children.get(sel); },
    querySelectorAll() { return []; },
    closest: () => null, appendChild() {}, remove() {}, insertAdjacentHTML() {}, close() {},
  };
  Object.defineProperty(el, 'innerHTML', { get: () => html, set: (v) => { html = v; children.clear(); } });
  return el;
}
const Attendance = await import('../src/ui/screens/attendance.js');

test('register: queued rows say "Saved on this phone — waiting to send", a banner counts them with Send now, could-not-send reasons are escaped', async () => {
  const demo = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => NOW });
  await demo.ready();
  demo.session.set('persona-stf-teacher-pa');
  const persona = demo.session.current();
  const programId = persona.programIds[0];
  const rows = await demo.attendance.forDate(TODAY, programId);
  const [a, b, c] = rows;
  const pending = [{ id: `req-${EVIL}`, date: TODAY, marks: [{ studentId: a.studentId, status: 'absent' }, { studentId: b.studentId, status: 'late' }], queuedAt: NOW.toISOString() },
    { id: 'req-older-day', date: '2026-10-01', marks: [{ studentId: c.studentId, status: 'present' }], queuedAt: NOW.toISOString() }];
  const failed = [{ id: `req-f-${EVIL}`, date: TODAY, marks: [{ studentId: c.studentId, status: 'present' }], queuedAt: NOW.toISOString(), failedAt: NOW.toISOString(), code: 'VALIDATION', reason: EVIL }];
  const api = { ...demo, sync: { pending: async () => pending, failed: async () => failed, sendNow: async () => ({}), discard: async () => true, unsent: async () => 4 } };
  const ctx = { api, persona, query: { program: programId, date: TODAY }, params: {}, el: fake(), get db() { return demo.getDb(); },
    go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {} };
  await Attendance.render(ctx);
  const html = ctx.el.innerHTML;
  assert.ok(!html.includes(EVIL), 'nothing interpolated raw');
  assert.ok(!html.includes('<script>alert'), 'no script');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'the reason is shown escaped');
  const label = 'Saved on this phone — waiting to send';
  assert.equal(html.split(label).length - 1, 2, 'one label per queued row of this day (the other day\'s mark is not on this page)');
  assert.match(html, /3 marks saved on this phone/);
  assert.match(html, /id="a-sendnow"/);
  assert.match(html, /Could not send/);
  assert.match(html, /data-discard="req-f-&quot;&gt;/);
  // the queued status is what the row shows ticked
  const rowOf = id => html.split('class="att-row"').find(s => s.includes(`name="st-${id}"`));
  assert.match(rowOf(a.studentId), /value="absent" checked/);
  assert.match(rowOf(b.studentId), /value="late" checked/);
  // nothing waiting: no banner, no label
  const api0 = { ...demo, sync: { pending: async () => [], failed: async () => [], sendNow: async () => ({}), discard: async () => true, unsent: async () => 0 } };
  const ctx0 = { ...ctx, api: api0, el: fake() };
  await Attendance.render(ctx0);
  assert.ok(!ctx0.el.innerHTML.includes(label));
  assert.ok(!ctx0.el.innerHTML.includes('a-sendnow'));
  assert.ok(!ctx0.el.innerHTML.includes('Could not send'));
});

test('a short-lived failure (expired sign-in, conflict, rate limit) keeps the mark waiting instead of parking it', async () => {
  const { api, calls, net } = await make();
  net.down = true;
  await api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'present' }]);
  net.down = false;
  for (const code of ['UNAUTHENTICATED', 'CONFLICT', 'RATE_LIMITED']) {
    net.refuse['attendance.mark'] = { code, message: 'try later' };
    const r = await api.sync.sendNow();
    assert.equal(r.refused, 0, code);
    assert.equal(r.waiting, 1, code);
    assert.deepEqual(await api.sync.failed(), [], code);
  }
  delete net.refuse['attendance.mark'];
  const n = marks(calls).length;
  assert.equal((await api.sync.sendNow()).sent, 1);
  assert.equal(marks(calls).length, n + 1);
  assert.deepEqual(await api.sync.pending(), []);
});

test('marks left on the phone from an earlier visit are sent when the app opens signed in as the same teacher', async () => {
  const store = memoryQueueStore();
  const first = await make({ store });
  first.net.down = true;
  await first.api.attendance.mark(TODAY, [{ studentId: 'stu-01', status: 'present' }]);
  const queuedId = marks(first.calls).at(-1).body.requestId;
  const second = await make({ store });
  await new Promise(r => setTimeout(r, 50));
  const sent = marks(second.calls);
  assert.equal(sent.length, 1, 'sent at start-up');
  assert.equal(sent[0].body.requestId, queuedId);
  assert.deepEqual(await second.api.sync.pending(), []);
});

test('two tabs sharing the store: marks queued at the same moment are both kept (no lost update)', async () => {
  const { createOfflineQueue } = await import('../src/api/offline-queue.js');
  // a store whose load and save each yield, so unlocked read-modify-writes interleave
  let v = { pending: [], failed: [] };
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const slow = { persistent: true, load: async () => { const c = structuredClone(v); await tick(); return c; }, save: async (x) => { await tick(); v = structuredClone(x); } };
  const sent = [];
  const mk = () => createOfflineQueue({ store: slow, send: async (item) => { sent.push(item.requestId); return { result: {} }; }, userId: async () => 'u-t', now: () => NOW.toISOString() });
  const tabA = mk(), tabB = mk();
  await Promise.all([
    tabA.enqueue({ requestId: 'req-a', name: 'attendance.mark', args: [TODAY, [{ studentId: 'stu-01', status: 'present' }]], by: 'u-t' }),
    tabB.enqueue({ requestId: 'req-b', name: 'attendance.mark', args: [TODAY, [{ studentId: 'stu-02', status: 'absent' }]], by: 'u-t' }),
  ]);
  assert.deepEqual(v.pending.map((x) => x.requestId).sort(), ['req-a', 'req-b']);
  // a flush in one tab while the other enqueues: the new mark survives the flush's removal of the sent one
  await Promise.all([tabA.flush(), tabB.enqueue({ requestId: 'req-c', name: 'attendance.mark', args: [TODAY, [{ studentId: 'stu-03', status: 'late' }]], by: 'u-t' })]);
  await tabA.flush();
  assert.deepEqual([...new Set(sent)].sort(), ['req-a', 'req-b', 'req-c'], 'every mark was sent');
  assert.deepEqual(v.pending, []);
  assert.deepEqual(v.failed, []);
});
