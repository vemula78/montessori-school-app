// Phase 9 (migration 0019): the principal's and the accountant's sign-in snapshot leaves out progressEvents, observations,
// photos, lessonPlans and noticeReceipts (deferred) and sends the dated registers from a window on (diaryEntries,
// attendance, pickups: 7 days; staffAttendance: from the 1st of the previous month). The real-app api fetches what a read
// needs through rpc my_collection before it computes (remote.js ensure), so every screen gets the answer it got from the
// full snapshot. Driven here with a stub supabase client: one "server" holds the full data (the 0018 snapshot) and answers
// my_snapshot (small, as 0019 builds it, or full) and my_collection (one collection, optionally a date range).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSeed } from '../src/seed/seed-data.js';
import { createRemoteApi } from '../src/api/remote.js';
import { createApi, createSurface, ApiError, toApiError, op } from '../src/api/index.js';
import { memoryBackend } from '../src/store/storage.js';
import { memoryQueueStore } from '../src/api/offline-queue.js';
import { addDays } from '../src/domain/dates.js';

const NOW = new Date(2026, 9, 2, 10, 0, 0);
{
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const TODAY = '2026-10-02';
const OLD = addDays(TODAY, -20); // a school day outside the 7-day window
const OLD_MONTH = '2026-08';     // before the staff-attendance window (from 2026-09-01)
globalThis.window = { addEventListener() {} };
globalThis.document = { visibilityState: 'visible', addEventListener() {} };

const DEFERRED = ['progressEvents', 'observations', 'photos', 'lessonPlans', 'noticeReceipts'];
const WINDOWS = { diaryEntries: addDays(TODAY, -7), attendance: addDays(TODAY, -7), pickups: addDays(TODAY, -7), staffAttendance: '2026-09-01' };
const ME = {
  admin: { userId: 'u-p', role: 'admin', staffId: 'stf-principal', guardianId: null },
  accountant: { userId: 'u-a', role: 'accountant', staffId: 'stf-accountant', guardianId: null },
  teacher: { userId: 'u-t', role: 'teacher', staffId: 'stf-teacher-pa', guardianId: null },
  parent: { userId: 'u-g', role: 'parent', staffId: null, guardianId: 'grd-01' },
};

/** The full data (what 0018's snapshot sent): the seed plus rows on dates outside the windows. */
function fullData() {
  const d = buildSeed(NOW);
  const day = d.diaryEntries.filter(e => e.date >= '2026-09-29');
  d.diaryEntries.push(...day.map((e, i) => ({ ...e, id: `dia-old-${i}`, date: OLD, createdAt: `${OLD}T09:0${i % 10}:00.000Z` })));
  const att = d.attendance.filter(a => a.date === '2026-10-01');
  d.attendance.push(...att.map(a => ({ ...a, date: OLD, status: a.studentId.endsWith('1') ? 'absent' : 'present', markedAt: `${OLD}T04:15:00.000Z` })));
  d.pickups.push(...d.pickups.slice(0, 3).map(p => ({ ...p, id: `pck-${OLD}-${p.studentId}`, date: OLD })));
  for (const s of d.staff) for (const date of ['2026-08-03', '2026-08-04', '2026-08-05']) {
    d.staffAttendance.push({ id: `sat-${date}-${s.id}`, staffId: s.id, date, status: date.endsWith('4') ? 'absent' : 'present', time: null, note: 'sample note',
      markedBy: 'stf-principal', markedByRole: 'admin', markedAt: `${date}T12:00:00.000Z`, self: false, history: [] });
  }
  return d;
}
const FULL = fullData(); // seed ids are generated: every stub server starts from this one copy

/** A stub "server": the data, the snapshot as 0019 (or 0018) builds it, my_collection, and a log of the calls. */
function server({ role, defer = true }) {
  const srv = { data: structuredClone(FULL), calls: [], session: true, defer, hold: null };
  srv.snapshot = () => {
    const d = structuredClone(srv.data);
    const base = { status: 'active', me: ME[role], revs: {}, remindersSent: [], ...d, auditLog: [] };
    if (!srv.defer || !['admin', 'accountant'].includes(role)) return base;
    const notices = new Map(d.notices.map(n => [n.id, n]));
    const awaiting = d.noticeReceipts.filter(r => notices.get(r.noticeId)?.requiresAck === true && !r.ackAt);
    for (const k of DEFERRED) base[k] = [];
    for (const [k, from] of Object.entries(WINDOWS)) base[k] = base[k].filter(r => r.date >= from);
    return { ...base, deferred: [...DEFERRED], windows: { ...WINDOWS }, summary: { noticeAck: { notices: new Set(awaiting.map(r => r.noticeId)).size, receipts: awaiting.length } } };
  };
  srv.collection = ({ p_name: name, p_from: from = null, p_to: to = null }) => {
    if (!DEFERRED.includes(name) && !(name in WINDOWS)) return { data: null, error: { message: `unknown collection: ${name}` } };
    const rows = structuredClone(srv.data[name] || []);
    return { data: from === null && to === null ? rows : rows.filter(r => r.date >= (from || '') && r.date <= (to || '9999-12-31')), error: null };
  };
  srv.sb = {
    auth: {
      getSession: async () => ({ data: { session: srv.session ? { user: { id: ME[role].userId, email: 'x@example.com' }, access_token: 't' } : null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => { srv.session = false; return {}; },
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal2' } }) },
    },
    rpc: async (fn, args) => {
      srv.calls.push({ fn, args: structuredClone(args || {}) });
      if (fn === 'my_snapshot') return { data: srv.snapshot(), error: null };
      if (fn === 'my_collection') { if (srv.hold) await srv.hold(); return srv.collection(args); }
      return { data: null, error: { message: `no rpc ${fn}` } };
    },
    from() { const b = { select: () => b, eq: () => b, order: () => b, gte: () => b, lt: () => b, in: () => b, limit: () => b, ilike: () => b, then: (res, rej) => Promise.resolve({ data: [], error: null }).then(res, rej) }; return b; },
    channel() { const ch = { on() { return ch; }, subscribe() { return ch; } }; return ch; },
    removeChannel() {},
  };
  srv.collectionCalls = () => srv.calls.filter(c => c.fn === 'my_collection');
  return srv;
}

async function make(role, opts = {}) {
  const srv = server({ role, ...opts });
  const commands = [];
  const call = async (fnName, body) => { commands.push({ fnName, body }); return { result: { ok: true, name: body.name } }; };
  const api = await createRemoteApi({ supabaseUrl: 'http://127.0.0.1:9/', supabaseAnonKey: 'x' }, { createSurface, ApiError, toApiError, op, sb: srv.sb, call, queueStore: memoryQueueStore() });
  await api.ready();
  return { api, srv, commands };
}

/** Run the same read against the full snapshot and the small one: same answer; the small one's my_collection calls. */
async function same(role, read) {
  const full = await make(role, { defer: false });
  const small = await make(role);
  const expected = await read(full.api);
  const before = small.srv.collectionCalls().length;
  const got = await read(small.api);
  const calls = small.srv.collectionCalls().slice(before).map(c => c.args);
  assert.equal(full.srv.collectionCalls().length, 0, 'the full snapshot needs no extra call');
  assert.deepEqual(got, expected);
  return { got, calls, small };
}
const names = calls => calls.map(c => c.p_name).sort();

test('the principal snapshot is small: deferred collections are empty and the windows hold only their dates', async () => {
  const { api } = await make('admin');
  const d = api.getDb();
  for (const k of DEFERRED) assert.deepEqual(d[k], [], k);
  for (const [k, from] of Object.entries(WINDOWS)) assert.ok(d[k].length > 0 && d[k].every(r => r.date >= from), k);
  assert.ok(!('deferred' in d) && !('windows' in d) && !('summary' in d), 'the markers are not collections');
});

test('learning: progress state, next lessons, observations, photos and report drafting fetch their collections once and answer as before', async () => {
  let r = await same('admin', api => api.progress.state({ programId: 'prog-primary-a' }));
  assert.ok(r.got.length > 0);
  assert.deepEqual(names(r.calls), ['progressEvents']);
  assert.ok(r.calls.every(c => !('p_from' in c) && !('p_to' in c)), 'a deferred collection is fetched whole');
  // a second read of the same collection makes no call
  const n = r.small.srv.collectionCalls().length;
  await r.small.api.progress.state({ studentId: 'stu-01' });
  await r.small.api.learning.nextLessons('stu-01');
  await r.small.api.progress.history('stu-01', r.got[0].presentationId);
  assert.equal(r.small.srv.collectionCalls().length, n);

  r = await same('admin', api => api.learning.nextLessons('stu-01'));
  assert.deepEqual(names(r.calls), ['progressEvents']);
  r = await same('admin', api => api.learning.nextLessonsForClass('prog-primary-a'));
  assert.deepEqual(names(r.calls), ['progressEvents']);
  r = await same('admin', api => api.observations.list({ programId: 'prog-primary-a' }));
  assert.ok(r.got.length > 0 && r.got.some(o => o.photoIds.length > 0), 'observations come with their photo ids');
  assert.deepEqual(names(r.calls), ['observations', 'photos']);
  r = await same('admin', api => api.observations.list({ studentId: 'stu-01' }));
  const withPhoto = FULL.photos.find(p => p.status === 'ready').observationId;
  r = await same('admin', api => api.photos.list(withPhoto));
  assert.ok(r.got.length > 0);
  assert.deepEqual(names(r.calls), ['observations', 'photos']);
  const draft = FULL.reports.find(x => x.status === 'draft').id;
  r = await same('admin', api => api.learning.reportDraft(draft));
  assert.deepEqual(names(r.calls), ['observations', 'photos']);
});

test('the retention page counts the ready photos the server sends (api.photos.stored)', async () => {
  const r = await same('admin', api => api.photos.stored());
  const ready = FULL.photos.filter(p => p.status === 'ready');
  assert.deepEqual(r.got, { count: ready.length, bytes: ready.reduce((n, p) => n + (p.bytes || 0), 0) });
  assert.deepEqual(names(r.calls), ['photos']);
});

test('planner: the week and "given" read the lesson plans first', async () => {
  const r = await same('admin', api => api.planner.week({ programId: 'prog-primary-a', week: '2026-09-28' }));
  assert.ok(r.got.items.length > 0 && r.got.notYetGiven.length >= 0);
  assert.deepEqual(names(r.calls), ['lessonPlans']);
  // give names the item's child to the server (its learningStudentId hint): it must find the plan
  const { api, srv, commands } = await make('admin');
  const item = FULL.lessonPlans.find(x => x.status === 'planned');
  await api.planner.give(item.id, {});
  assert.deepEqual(names(srv.collectionCalls().map(c => c.args)), ['lessonPlans']);
  assert.equal(commands.find(c => c.body.name === 'planner.give').body.args[0].studentId, item.studentId);
});

test('notices: read counts, recipients and the urgent call list fetch the receipts once; the home figure comes from the snapshot', async () => {
  let r = await same('admin', api => api.notices.list());
  assert.ok(r.got.some(n => n.recipientCount > 0 && n.readCount > 0), 'read counts present');
  assert.deepEqual(names(r.calls), ['noticeReceipts']);
  const urgent = FULL.notices.find(n => n.urgent === true).id;
  r = await same('admin', api => api.notices.unread(urgent));
  assert.ok(r.got.counts.recipients > 0);
  assert.deepEqual(names(r.calls), ['noticeReceipts']);
  r = await same('admin', api => api.notices.recipients(urgent));
  assert.deepEqual(names(r.calls), ['noticeReceipts']);
  r = await same('admin', api => api.notices.awaitingAck());
  assert.ok(r.got.notices > 0 && r.got.receipts >= r.got.notices);
  assert.deepEqual(r.calls, [], 'the home figure needs no call');
  // the accountant's notices list (with its counts) too
  r = await same('accountant', api => api.notices.list());
  assert.deepEqual(names(r.calls), ['noticeReceipts']);
});

test('staff attendance: an older month, an older day and cover fetch that range; this month needs nothing', async () => {
  let r = await same('admin', api => api.staffAttendance.monthly({ month: OLD_MONTH }));
  assert.ok(r.got.rows.some(x => x.absent > 0 && x.present > 0), 'the old month is filled in');
  assert.deepEqual(r.calls, [{ p_name: 'staffAttendance', p_from: '2026-08-01', p_to: '2026-08-31' }]);
  r = await same('admin', api => api.staffAttendance.monthly({ month: '2026-09' }));
  assert.deepEqual(r.calls, []);
  r = await same('admin', api => api.staffAttendance.day({ date: '2026-08-04' }));
  assert.deepEqual(r.calls, [{ p_name: 'staffAttendance', p_from: '2026-08-04', p_to: '2026-08-04' }]);
  r = await same('admin', api => api.cover.needed({ date: '2026-08-04' }));
  assert.deepEqual(r.calls, [{ p_name: 'staffAttendance', p_from: '2026-08-04', p_to: '2026-08-04' }]);
  r = await same('admin', api => api.staffAttendance.mine({ month: OLD_MONTH }));
  assert.deepEqual(r.calls, [{ p_name: 'staffAttendance', p_from: '2026-08-01', p_to: '2026-08-31' }]);
  r = await same('accountant', api => api.staffAttendance.monthly({ month: OLD_MONTH }));
  assert.deepEqual(r.calls, [{ p_name: 'staffAttendance', p_from: '2026-08-01', p_to: '2026-08-31' }]);
  // a day inside a month already fetched needs no second call
  const { api, srv } = await make('admin');
  await api.staffAttendance.monthly({ month: OLD_MONTH });
  await api.staffAttendance.day({ date: '2026-08-05' });
  await api.cover.needed({ date: '2026-08-03' });
  assert.equal(srv.collectionCalls().length, 1);
});

test('diary and register 20 days ago fetch that day; today needs nothing; the attendance summary fetches its range', async () => {
  let r = await same('admin', api => api.diary.forProgramDate('prog-primary-a', OLD));
  assert.ok(r.got.length > 0, 'the old day has entries');
  assert.deepEqual(r.calls, [{ p_name: 'diaryEntries', p_from: OLD, p_to: OLD }]);
  r = await same('admin', api => api.diary.forStudentDate('stu-01', OLD));
  assert.deepEqual(r.calls, [{ p_name: 'diaryEntries', p_from: OLD, p_to: OLD }]);
  r = await same('admin', api => api.diary.forProgramDate('prog-primary-a', addDays(TODAY, -2)));
  assert.ok(r.got.length > 0, 'a day inside the window');
  assert.deepEqual(r.calls, []);
  r = await same('admin', api => api.attendance.forDate(OLD, 'prog-primary-a'));
  assert.ok(r.got.some(x => x.status === 'absent'), 'the old register is filled in');
  assert.deepEqual(r.calls, [{ p_name: 'attendance', p_from: OLD, p_to: OLD }]);
  r = await same('admin', api => api.attendance.forDate(TODAY, 'prog-primary-a'));
  assert.deepEqual(r.calls, []);
  r = await same('admin', api => api.attendance.summary('stu-01', addDays(TODAY, -30), TODAY));
  assert.deepEqual(r.calls, [{ p_name: 'attendance', p_from: addDays(TODAY, -30), p_to: TODAY }]);
  // a teacher's snapshot was never cut: no call
  r = await same('teacher', api => api.attendance.forDate(OLD, 'prog-primary-a'));
  assert.deepEqual(r.calls, []);
});

test('analytics, ratios and pick-ups: whole collections when the read needs all, one day when it needs one', async () => {
  let r = await same('admin', api => api.analytics.dashboard({}));
  assert.ok(r.got.learning.total > 0 && r.got.attendance.byProgram.length > 0);
  assert.deepEqual(names(r.calls), ['attendance', 'observations']);
  assert.ok(r.calls.every(c => !('p_from' in c)), 'the whole register, not a window');
  r = await same('accountant', api => api.analytics.dashboard({}));
  assert.deepEqual(r.calls, [], 'the accountant reads the fee section only');
  r = await same('admin', api => api.ratios.today({}));
  assert.deepEqual(r.calls, []);
  r = await same('admin', api => api.ratios.today({ date: OLD }));
  assert.deepEqual(names(r.calls), ['attendance'], 'staff attendance of that day is inside its window (from the 1st of the previous month)');
  r = await same('admin', api => api.ratios.today({ date: '2026-08-04' }));
  assert.deepEqual(names(r.calls), ['attendance', 'staffAttendance']);
  r = await same('admin', api => api.care.pickups({}));
  assert.ok(r.got.some(p => p.date === OLD));
  assert.deepEqual(r.calls, [{ p_name: 'pickups' }]);
  r = await same('admin', api => api.care.pickups({ programId: 'prog-primary-a', from: addDays(TODAY, -30) }));
  assert.deepEqual(r.calls, [{ p_name: 'pickups', p_from: addDays(TODAY, -30) }]);
  r = await same('admin', api => api.care.pickups({ programId: 'prog-primary-a', date: TODAY }));
  assert.deepEqual(r.calls, []);
  r = await same('admin', api => api.care.pickups({ studentId: 'stu-01', date: OLD }));
  assert.deepEqual(r.calls, [{ p_name: 'pickups', p_from: OLD, p_to: OLD }]);
});

test('the family export (principal, rights desk) is built by the server from every record: no snapshot collection is needed', async () => {
  const { api, srv, commands } = await make('admin');
  await api.admin.dataExport('grd-01');
  assert.equal(srv.collectionCalls().length, 0);
  assert.equal(commands.at(-1).body.name, 'admin.dataExport');
});

test('refresh: what was fetched goes with the old snapshot and is fetched again, never served stale', async () => {
  const { api, srv } = await make('admin');
  const urgent = srv.data.notices.find(n => n.urgent === true).id;
  const before = await api.notices.unread(urgent);
  assert.equal(srv.collectionCalls().length, 1);
  // a family reads the notice on the server; a realtime nudge or a write refetches the snapshot
  const g = before.notRead[0].guardianId;
  srv.data.noticeReceipts.find(r => r.noticeId === urgent && r.guardianId === g).readAt = `${TODAY}T05:00:00.000Z`;
  await api.refresh();
  assert.deepEqual(api.getDb().noticeReceipts, [], 'the new snapshot starts without the receipts');
  const after = await api.notices.unread(urgent);
  assert.equal(srv.collectionCalls().length, 2, 'fetched again for the new snapshot');
  assert.equal(after.counts.read, before.counts.read + 1);
  assert.ok(!after.notRead.some(x => x.guardianId === g));
  // a dated range too
  await api.diary.forProgramDate('prog-primary-a', OLD);
  await api.refresh();
  await api.diary.forProgramDate('prog-primary-a', OLD);
  assert.deepEqual(names(srv.collectionCalls().slice(2).map(c => c.args)), ['diaryEntries', 'diaryEntries']);
});

test('a collection that arrives after the snapshot was replaced is dropped and fetched again for the new one', async () => {
  const { api, srv } = await make('admin');
  let release;
  const gate = new Promise(r => { release = r; });
  let first = true;
  srv.hold = async () => { if (first) { first = false; await gate; } };
  const pending = api.progress.state({ programId: 'prog-primary-a' });
  await new Promise(r => setTimeout(r, 10));
  srv.data.progressEvents.push({ ...srv.data.progressEvents[0], id: 'pev-new', seq: 999, studentId: 'stu-04', status: 'mastered' });
  await api.refresh(); // the snapshot is replaced while the first fetch is still out
  release();
  const got = await pending;
  assert.equal(srv.collectionCalls().length, 2, 'the late answer was not merged into the new snapshot; it was fetched again');
  assert.ok(got.some(x => x.studentId === 'stu-04' && x.status === 'mastered'), 'the answer is the newer data');
});

test('sign-out drops everything fetched; signing in again starts from the small snapshot', async () => {
  const { api, srv } = await make('admin');
  await api.observations.list({ programId: 'prog-primary-a' });
  assert.ok(api.getDb().observations.length > 0);
  await api.auth.signOut();
  assert.equal(api.getDb(), null);
  await assert.rejects(api.observations.list({ programId: 'prog-primary-a' }), e => e.code === 'NOT_ALLOWED');
  const n = srv.collectionCalls().length;
  srv.session = true;
  await api.refresh();
  assert.deepEqual(api.getDb().observations, [], 'nothing fetched under the earlier sign-in is kept');
  await api.observations.list({ programId: 'prog-primary-a' });
  assert.equal(srv.collectionCalls().length, n + 2);
});

test('teacher and parent snapshots leave nothing out: their reads make no my_collection call', async () => {
  for (const role of ['teacher', 'parent']) {
    const { api, srv } = await make(role);
    if (role === 'teacher') {
      await api.progress.state({ programId: 'prog-primary-a' });
      await api.observations.list({ programId: 'prog-primary-a' });
      await api.notices.list();
      await api.planner.week({ programId: 'prog-primary-a', week: '2026-09-28' });
      await api.diary.forProgramDate('prog-primary-a', OLD);
      await api.staffAttendance.mine({ month: OLD_MONTH });
    } else {
      await api.notices.list();
      await api.notices.urgentUnread();
      await api.diary.forStudentDate('stu-01', OLD).catch(() => null);
      await api.care.pickups({});
    }
    assert.equal(srv.collectionCalls().length, 0, role);
  }
});

test('the demo has every collection: reads work and nothing reaches the network', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('the demo must not call the network'); };
  try {
    const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), clock: () => NOW, eventTarget: null });
    await api.ready();
    api.session.set(api.session.personas().find(p => p.role === 'admin').id);
    assert.ok((await api.progress.state({ programId: 'prog-primary-a' })).length > 0);
    assert.ok((await api.notices.list()).some(n => n.recipientCount > 0));
    const ack = await api.notices.awaitingAck();
    assert.ok(ack.notices > 0);
    assert.ok((await api.photos.stored()).count > 0);
    assert.ok((await api.planner.week({ programId: 'prog-primary-a', week: '2026-09-28' })).items.length > 0);
    assert.ok((await api.staffAttendance.monthly({ month: '2026-09' })).rows.length > 0);
  } finally { globalThis.fetch = realFetch; }
});
