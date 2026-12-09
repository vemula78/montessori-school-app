// Phase 5, incident and accident reports: schema v9 and its migration, who records (a teacher: own programme), the
// sharing rule (on review, or at once with an injury), the parent's acknowledgement, visibility per role, the principal's
// Needs attention (24 hours), the audit exclusion, retention, the family export and erasure, the push, privacy notice v5,
// the screen and its escaping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend, migrate, DB_KEY, OLD_DB_KEYS } from '../src/store/storage.js';
import { SCHEMA_VERSION, COLLECTIONS, V9_COLLECTIONS } from '../src/store/schema.js';
import { validateDb } from '../src/domain/validate.js';
import { PURGEABLE, RETENTION_COVERAGE, retentionPlan } from '../src/domain/retention.js';
import { SLICES, CONSENT_VERSION, COMMANDS } from '../src/domain/commands.js';
import { guardianExport } from '../src/domain/export.js';
import { incidentAttention, awaitingAckTooLong } from '../src/domain/incidents.js';
import { pushMessages } from '../supabase/functions/_shared/notify.js';
import { todayISO, addDays } from '../src/domain/dates.js';
import { href } from '../src/ui/router.js';

const NOW = new Date(2026, 9, 2, 10, 0, 0);
{
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const TODAY = todayISO(NOW);
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', TEACHER_PB = 'persona-stf-teacher-pb', DRIVER = 'persona-stf-driver-1';
const G01 = 'persona-grd-01', G02 = 'persona-grd-02', G03 = 'persona-grd-03';
const EVIL = '"><img src=x onerror=alert(1)>';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

function fake() {
  const children = new Map();
  let html = '';
  const el = {
    value: '', checked: false, disabled: false, textContent: '', className: '', files: [], dataset: {}, handlers: {}, children, isConnected: true,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(t, f) { (el.handlers[t] ||= []).push(f); },
    querySelector(sel) { if (!children.has(sel)) children.set(sel, fake()); return children.get(sel); },
    querySelectorAll() { return []; },
    closest: () => null, appendChild() {}, remove() {}, focus() {}, insertAdjacentHTML(_w, h) { html += h; },
  };
  Object.defineProperty(el, 'innerHTML', { get: () => html, set: (v) => { html = v; children.clear(); } });
  return el;
}
globalThis.document ??= { createElement: () => fake(), body: { appendChild() {} }, head: { appendChild() {} }, getElementById: () => null, addEventListener() {}, visibilityState: 'visible' };
globalThis.location ??= { hash: '', reload() {} };

async function mkApi(clock = () => NOW) {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock });
  await api.ready();
  return api;
}
async function draw(api, who, mod, query = {}) {
  api.session.set(who);
  const ctx = { api, persona: api.session.current(), query, params: {}, el: fake(), get db() { return api.getDb(); },
    go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {} };
  await mod.render(ctx);
  return ctx.el.innerHTML;
}
const as = (api, who) => { api.session.set(who); return api.incidents; };
const refused = (code) => (e) => { assert.equal(e.code, code, `${e.code}: ${e.message}`); return true; };
const base = { studentId: 'stu-04', kind: 'accident', date: TODAY, time: '10:05', where: 'Garden', what: 'Tripped on the path (test).', injury: 'none' };

test('schema v9: migrate v8 → v9 adds the six Phase 5 lists empty and changes nothing else; the seed is valid; demo key v10', () => {
  assert.equal(SCHEMA_VERSION, 11, 'v10 followed (Phase 6B; tests/w6-notices-schedule)');
  assert.deepEqual(V9_COLLECTIONS, ['incidents', 'slips', 'slipReplies', 'menuWeeks', 'staffAttendance', 'coverAssignments']);
  for (const c of V9_COLLECTIONS) assert.ok(COLLECTIONS.includes(c), c);
  assert.equal(DB_KEY, 'montessori.db.v13', 'v13 followed (Phase 10)');
  assert.ok(OLD_DB_KEYS.includes('montessori.db.v9') && OLD_DB_KEYS.includes('montessori.db.v10'));
  const seed = buildSeed(NOW);
  assert.deepEqual(validateDb(seed), []);
  const v8 = structuredClone(seed);
  for (const c of V9_COLLECTIONS) delete v8[c];
  v8.schemaVersion = 8;
  const m = migrate(structuredClone(v8));
  assert.equal(m.schemaVersion, 11, 'and on to v11 (their lists are already in the seed)');
  for (const c of V9_COLLECTIONS) { assert.deepEqual(m[c], [], c); delete m[c]; }
  m.schemaVersion = 8;
  assert.deepEqual(m, v8, 'nothing else changed');
});

test('record: a teacher for a child of their programme, the principal for any; parents, the accountant and drivers never; the fields are checked', async () => {
  const api = await mkApi();
  const r = await as(api, TEACHER).record({ ...base, witnessIds: ['stf-teacher-float'], firstAid: 'Plaster (test)', firstAidBy: 'stf-teacher-pa' });
  assert.equal(r.programId, 'prog-primary-a');
  assert.equal(r.sharedAt, null, 'no injury: not shared until reviewed');
  await assert.rejects(as(api, TEACHER).record({ ...base, studentId: 'stu-05' }), refused('NOT_ALLOWED'), 'a toddler is not the Primary A teacher\'s');
  await assert.ok(await as(api, ADMIN).record({ ...base, studentId: 'stu-05' }));
  for (const who of [ACCOUNTANT, DRIVER, G02]) await assert.rejects(as(api, who).record(base), refused('NOT_ALLOWED'), who);
  const bad = [{ date: addDays(TODAY, 1) }, { injury: 'broken' }, { time: '25:00' }, { what: 'x' }, { firstAid: 'Ice', firstAidBy: null }, { parentPhoned: true, phonedAt: '' },
    { witnessIds: ['stf-nobody'] }, { kind: 'other' }];
  for (const b of bad) await assert.rejects(as(api, TEACHER).record({ ...base, ...b }), refused('VALIDATION'), JSON.stringify(b));
});

test('sharing: a report without injury reaches the parents only once the principal reviews it; with an injury at once; either guardian acknowledges once', async () => {
  const api = await mkApi();
  const r = await as(api, TEACHER).record(base);
  assert.ok(!(await as(api, G02).list()).some((x) => x.id === r.id), 'not shared yet');
  await assert.rejects(as(api, G02).acknowledge(r.id, {}), refused('NOT_FOUND'));
  await assert.rejects(as(api, TEACHER).review(r.id, {}), refused('NOT_ALLOWED'), 'only the principal reviews');
  const rv = await as(api, ADMIN).review(r.id, { followUp: 'Path swept (test).' });
  assert.ok(rv.reviewedAt && rv.sharedAt && rv.reviewedBy === 'stf-principal');
  await assert.rejects(as(api, ADMIN).review(r.id, {}), refused('VALIDATION'), 'reviewed once');
  const seen = (await as(api, G02).list()).find((x) => x.id === r.id);
  assert.ok(seen && seen.canAck && seen.state === 'shared');
  await assert.rejects(as(api, G01).acknowledge(r.id, {}), refused('NOT_FOUND'), 'not grd-01\'s child');
  const a = await as(api, G02).acknowledge(r.id, { comment: 'Seen (test)' });
  assert.equal(a.ackBy, 'grd-02');
  await assert.rejects(as(api, G02).acknowledge(r.id, {}), refused('VALIDATION'));
  const hurt = await as(api, TEACHER).record({ ...base, injury: 'graze' });
  assert.ok(hurt.sharedAt && !hurt.reviewedAt, 'an injury is shared at once, before review');
  assert.ok((await as(api, G02).list()).some((x) => x.id === hurt.id));
});

test('visibility: the principal all; a teacher their programmes\' children; a parent their own shared reports; the accountant and drivers nothing', async () => {
  const api = await mkApi();
  const all = await as(api, ADMIN).list();
  assert.equal(all.length, 3);
  assert.deepEqual((await as(api, TEACHER).list()).map((r) => r.studentId).sort(), ['stu-01', 'stu-04']);
  assert.deepEqual(await as(api, TEACHER_PB).list(), []);
  assert.deepEqual((await as(api, G02).list()).map((r) => r.studentId), ['stu-04']);
  assert.deepEqual((await as(api, G03).list()), [], 'grd-03\'s toddler report is not reviewed: not shared');
  for (const who of [ACCOUNTANT, DRIVER]) await assert.rejects(as(api, who).list(), refused('NOT_ALLOWED'));
});

test('Needs attention: unreviewed reports and shared ones unacknowledged for 24 hours or more', async () => {
  const db = buildSeed(NOW);
  const bite = db.incidents.find((r) => r.studentId === 'stu-01');
  assert.ok(awaitingAckTooLong(bite, NOW.toISOString()), 'shared two working days ago, not acknowledged');
  assert.ok(!awaitingAckTooLong({ ...bite, sharedAt: new Date(NOW.getTime() - 23 * 3600e3).toISOString() }, NOW.toISOString()));
  assert.deepEqual(incidentAttention(db, NOW.toISOString()), { unreviewed: 2, unacknowledged: 1, total: 3 });
  const api = await mkApi();
  assert.deepEqual(await as(api, ADMIN).attention(), { unreviewed: 2, unacknowledged: 1, total: 3 });
  await assert.rejects(as(api, TEACHER).attention(), refused('NOT_ALLOWED'));
});

test('audit: the principal reads incident rows, the accountant never (summaries carry ids, not the text)', async () => {
  const api = await mkApi();
  api.session.set(ADMIN);
  const rows = await api.audit.list({ entity: 'incident' });
  assert.ok(rows.length >= 3);
  assert.ok(rows.every((r) => !/bumped|bitten|cold compress/i.test(r.summary)), 'no report text in the audit log');
  api.session.set(ACCOUNTANT);
  assert.deepEqual(await api.audit.list({ entity: 'incident' }), []);
  const mig = read('supabase/migrations/0015_incidents_slips_menu_staff_attendance.sql');
  assert.match(mig, /entity is distinct from 'staffDocument' and entity is distinct from 'medication' and entity is distinct from 'incident'/);
  assert.match(mig, /entity is distinct from 'appUser' and entity is distinct from 'staffLeave' and entity is distinct from 'leaveAdjustment'/, '0013\'s exclusions kept');
});

test('retention, export and erasure: reports follow the attendance period; the family export holds shared reports; erasure blanks the guardian\'s comment', async () => {
  assert.ok(PURGEABLE.includes('incidents') && PURGEABLE.includes('slipReplies'));
  assert.equal(RETENTION_COVERAGE.incidents, 'attendance');
  assert.ok(SLICES.retention.reads.includes('incidents') && SLICES.export.reads.includes('incidents') && SLICES.erasure.writes.includes('incidents'));
  const db = buildSeed(NOW);
  const s = db.students.find((x) => x.id === 'stu-04');
  Object.assign(s, { status: 'left', leftOn: '2025-01-10' });
  db.school.retention.attendanceMonthsAfterLeaving = 12;
  const plan = retentionPlan(db, TODAY);
  assert.deepEqual(plan.categories.attendance.deletes.incidents, db.incidents.filter((r) => r.studentId === 'stu-04').map((r) => r.id));
  const db2 = buildSeed(NOW);
  const ex = guardianExport(db2, 'grd-03');
  assert.deepEqual(ex.incidentReports, [], 'the unreviewed toddler report is not in the parent\'s own export');
  assert.equal(guardianExport(db2, 'grd-03', { full: true }).incidentReports.length, 1, 'the principal\'s export: every report');
  assert.equal(guardianExport(db2, 'grd-02').incidentReports.length, 1);
  const ctx = { actor: { role: 'admin', id: 'stf-principal' }, now: NOW.toISOString(), today: TODAY };
  Object.assign(db2, { appUsers: [], invites: [], erasureRequests: [], importRows: [] }); // server-only lists (empty in the demo)
  const out = COMMANDS['people.anonymiseGuardian'].run(db2, ['grd-02'], ctx);
  assert.equal(out.erased.incidentComments, 1);
  assert.equal(db2.incidents.find((r) => r.studentId === 'stu-04').ackComment, '');
  assert.ok(db2.incidents.find((r) => r.studentId === 'stu-04').ackAt, 'when it was acknowledged stays with the child\'s record');
});

test('push: a report newly shared goes to the child\'s guardians with the first name only, never the text', () => {
  const before = buildSeed(NOW);
  const after = structuredClone(before);
  const r = { ...after.incidents.find((x) => x.studentId === 'stu-05') };
  const shared = { ...r, sharedAt: NOW.toISOString(), reviewedAt: NOW.toISOString() };
  after.incidents = after.incidents.map((x) => (x.id === r.id ? shared : x));
  const msgs = pushMessages('incidents.review', before, after, shared);
  assert.equal(msgs.length, 1);
  assert.deepEqual(msgs[0].guardianIds, ['grd-03']);
  assert.equal(msgs[0].payload.url, '#/incidents');
  assert.doesNotMatch(JSON.stringify(msgs[0].payload), /threw a cup|Toddler room/);
  assert.deepEqual(pushMessages('incidents.review', after, after, shared), [], 'already shared: no second push');
});

test('privacy notice v5: the four changes agree (UI, registry, 0015 defines app.consent_version() and refreshes every photo flag); the notice covers incidents and permission slips', async () => {
  const Priv = await import('../src/ui/privacy.js');
  assert.equal(Priv.PRIVACY_VERSION, 'v6', 'v6 followed (Phase 7A, 0017; tests/w7-pickup-changes)');
  assert.equal(CONSENT_VERSION, 'v6');
  const mig = read('supabase/migrations/0015_incidents_slips_menu_staff_attendance.sql');
  assert.match(mig, /function app\.consent_version\(\)[^$]*\$\$ select 'v5'::text \$\$/);
  assert.match(mig, /select app\.refresh_photo_consent\(array\(select id from public\.students\)\);/);
  const text = Priv.noticeText(null);
  assert.match(text, /Incidents and accidents: if your child is hurt/);
  assert.match(text, /Another child is never named/);
  assert.match(text, /Permission slips and invitations/);
  assert.match(text, /incident reports, permission-slip answers, and medicines authorised with their dose records are kept for 1 year/);
  assert.doesNotMatch(text, /staff attendance|cover teacher/i);
});

test('screen: the warning never to name another child; every value escaped; parents read and acknowledge; no messaging-app links', async () => {
  const api = await mkApi();
  await as(api, TEACHER).record({ ...base, where: EVIL, what: `${EVIL} (test)`, injury: 'bump', followUp: EVIL });
  const mod = await import('../src/ui/screens/incidents.js');
  const staff = await draw(api, TEACHER, mod);
  assert.doesNotMatch(staff, /<img src=x/);
  assert.match(staff, /&lt;img src=x/);
  assert.match(staff, /Record a report/);
  const parent = await draw(api, G02, mod);
  assert.doesNotMatch(parent, /<img src=x/);
  assert.match(parent, /I have read this/);
  assert.doesNotMatch(parent, /Record a report/);
  assert.match(read('src/ui/screens/incidents.js'), /otherChildWarning/);
  assert.match((await as(api, TEACHER).otherChildWarning()), /Never name another child/);
  for (const f of ['src/ui/screens/incidents.js', 'src/domain/incidents.js']) assert.doesNotMatch(read(f), /wa\.me|whatsapp/i, f);
  assert.ok(read('src/ui/app.js').includes("pattern: '/incidents'"));
});

test('screen: the "not acknowledged after 24 hours" flag is for staff; the parent never sees it on their own report', async () => {
  let t = NOW;
  const api = await mkApi(() => t);
  await as(api, TEACHER).record({ ...base, injury: 'bump' });
  t = new Date(NOW.getTime() + 26 * 3600e3);
  const mod = await import('../src/ui/screens/incidents.js');
  assert.match(await draw(api, TEACHER, mod), /Not acknowledged after 24 hours/);
  const parent = await draw(api, G02, mod);
  assert.match(parent, /I have read this/);
  assert.doesNotMatch(parent, /after 24 hours/);
});
