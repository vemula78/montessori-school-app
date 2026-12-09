// Phase 7A: a parent's pick-up change for one day (late pick-up, early pick-up, or someone on the child's approved pick-up
// list collects). Today or a later school day; never a new person (the office adds people); one per child and day;
// withdrawn before the day. The child's teachers and the principal read it and mark it Seen; drivers and the accountant
// never. Attendance retention period, in the family export, the note blanked at the guardian's erasure, audit rows without
// the note. Schema v11 (migration 0017), privacy notice v6.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend, migrate, DB_KEY, OLD_DB_KEYS } from '../src/store/storage.js';
import { SCHEMA_VERSION, COLLECTIONS, V11_COLLECTIONS } from '../src/store/schema.js';
import { validateDb } from '../src/domain/validate.js';
import { guardianExport } from '../src/domain/export.js';
import { retentionPlan, purgeRetention, PURGEABLE, RETENTION_COVERAGE } from '../src/domain/retention.js';
import { COMMANDS, SLICES, CONSENT_VERSION } from '../src/domain/commands.js';
import { isWorkingDay } from '../src/domain/calendar.js';
import { addDays } from '../src/domain/dates.js';
import { href } from '../src/ui/router.js';

const NOW = new Date(Date.UTC(2026, 9, 2, 5, 0, 0)); // Friday 02-Oct-2026, 10:30 IST
{
  // The clock is pinned as tests/w3-medication.test.mjs pins it: the screens' todayISO() is Friday 02-Oct-2026.
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const TODAY = '2026-10-02';
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', TEACHER_PB = 'persona-stf-teacher-pb';
const DRIVER = 'persona-stf-driver-1';
const G01 = 'persona-grd-01', G02 = 'persona-grd-02';
const EVIL = '"><img src=x onerror=alert(1)>';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const refused = (code) => (e) => { assert.equal(e.code, code, `${e.code}: ${e.message}`); return true; };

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

async function mkApi() {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => NOW });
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
const nextSchoolDay = (db, from, pid = 'prog-primary-a') => { let d = addDays(from, 1); while (!isWorkingDay(db, d, pid)) d = addDays(d, 1); return d; };
const contactOf = (db, studentId) => db.pickupContacts.find(c => c.studentId === studentId && c.status === 'active');

test('schema v11: migrate v10 → v11 adds pickupChanges and lessonPlans empty, nothing else; the seed is valid; demo key v12; notice v6', () => {
  assert.equal(SCHEMA_VERSION, 11);
  assert.deepEqual(V11_COLLECTIONS, ['pickupChanges', 'lessonPlans']);
  for (const c of V11_COLLECTIONS) assert.ok(COLLECTIONS.includes(c), c);
  assert.equal(DB_KEY, 'montessori.db.v13', 'v13 followed (Phase 10)');
  assert.ok(OLD_DB_KEYS.includes('montessori.db.v11'));
  assert.equal(CONSENT_VERSION, 'v6');
  const seed = buildSeed(NOW);
  assert.deepEqual(validateDb(seed), []);
  const v10 = structuredClone(seed);
  for (const c of V11_COLLECTIONS) delete v10[c];
  v10.schemaVersion = 10;
  const m = migrate(structuredClone(v10));
  assert.equal(m.schemaVersion, 11);
  for (const c of V11_COLLECTIONS) { assert.deepEqual(m[c], [], c); delete m[c]; }
  m.schemaVersion = 10;
  assert.deepEqual(m, v10, 'nothing else changed');
});

test('the seed: two pick-up changes (one today), fake text, the collector one names a person on the family\'s list', () => {
  const db = buildSeed(NOW);
  assert.equal(db.pickupChanges.length, 2);
  assert.ok(db.pickupChanges.some(r => r.date === TODAY));
  const col = db.pickupChanges.find(r => r.kind === 'collector');
  assert.ok(db.pickupContacts.some(c => c.id === col.contactId && c.studentId === col.studentId && c.status === 'active'));
  for (const r of db.pickupChanges) assert.match(r.note, /\(sample\)$/);
});

test('request: a parent, own child, today or a later school day; late/early need a time; the collector must be on the child\'s list', async () => {
  const api = await mkApi();
  const db = api.getDb();
  const day = nextSchoolDay(db, TODAY);
  const ira = contactOf(db, 'stu-04'); // grd-02's child, Primary A
  const other = contactOf(db, 'stu-03'); // another child's person
  api.session.set(G02);
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: addDays(TODAY, -1), kind: 'late', time: '16:00' }), refused('VALIDATION'), 'past day');
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: '2026-10-03', kind: 'late', time: '16:00' }), refused('VALIDATION'), 'a Saturday off');
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: addDays(TODAY, 61), kind: 'late', time: '16:00' }), refused('VALIDATION'), 'too far ahead');
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: day, kind: 'late' }), refused('VALIDATION'), 'late needs a time');
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: day, kind: 'early', time: '25:00' }), refused('VALIDATION'), 'a real time');
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: day, kind: 'pizza', time: '12:00' }), refused('VALIDATION'), 'a known kind');
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: day, kind: 'collector' }), refused('VALIDATION'), 'who collects');
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: day, kind: 'collector', contactId: other.id }), refused('VALIDATION'), 'another child\'s person');
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: day, kind: 'collector', contactId: 'grd-02' }), refused('VALIDATION'), 'never a free name or id');
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: day, kind: 'early', time: '12:00', note: 'x'.repeat(201) }), refused('VALIDATION'), 'note length');
  await assert.rejects(api.care.requestChange({ studentId: 'stu-01', date: day, kind: 'early', time: '12:00' }), refused('NOT_ALLOWED'), 'another family\'s child');
  // stu-04 already has the seed's late pick-up on the next school day: one active per child and day
  assert.equal(api.getDb().pickupChanges.find(x => x.studentId === 'stu-04').date, day);
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: day, kind: 'early', time: '12:30' }), refused('VALIDATION'), 'one per child and day');
  const later = nextSchoolDay(db, day);
  const r = await api.care.requestChange({ studentId: 'stu-04', date: later, kind: 'collector', contactId: ira.id, time: '15:45', note: 'Uncle collects (test)' });
  assert.deepEqual([r.guardianId, r.status, r.contactId, r.time], ['grd-02', 'active', ira.id, '15:45']);
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: later, kind: 'late', time: '17:00' }), refused('VALIDATION'), 'one per child and day');
  // a removed person can no longer be chosen
  await api.care.removeContact(ira.id);
  await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: nextSchoolDay(db, later), kind: 'collector', contactId: ira.id }), refused('VALIDATION'));
  for (const who of [ADMIN, TEACHER, ACCOUNTANT, DRIVER]) {
    api.session.set(who);
    await assert.rejects(api.care.requestChange({ studentId: 'stu-04', date: later, kind: 'early', time: '12:00' }), refused('NOT_ALLOWED'), who);
  }
});

test('withdraw: the family, before the day only; afterwards a new change can be sent for that day', async () => {
  const api = await mkApi();
  const db = api.getDb();
  const today = db.pickupChanges.find(r => r.date === TODAY); // Neel's (grd-01) collector change today
  api.session.set(G02);
  await assert.rejects(api.care.withdrawChange(today.id), refused('NOT_ALLOWED'), 'not their child');
  api.session.set(G01);
  await assert.rejects(api.care.withdrawChange(today.id), refused('VALIDATION'), 'on the day: phone the teacher');
  const later = nextSchoolDay(db, nextSchoolDay(db, TODAY));
  const r = await api.care.requestChange({ studentId: 'stu-01', date: later, kind: 'late', time: '16:30' });
  api.session.set(TEACHER);
  await assert.rejects(api.care.withdrawChange(r.id), refused('NOT_ALLOWED'), 'the family withdraws');
  api.session.set(G01);
  const w = await api.care.withdrawChange(r.id);
  assert.equal(w.status, 'withdrawn');
  await assert.rejects(api.care.withdrawChange(r.id), refused('VALIDATION'), 'once');
  const again = await api.care.requestChange({ studentId: 'stu-01', date: later, kind: 'early', time: '12:00' });
  assert.equal(again.status, 'active');
});

test('who reads them: the principal all, the programme\'s teachers, the family their own; never a driver (even for a bus child) or the accountant', async () => {
  const api = await mkApi();
  api.session.set(ADMIN);
  assert.equal((await api.care.changes({})).length, 2);
  api.session.set(TEACHER);
  const t = await api.care.changes({ programId: 'prog-primary-a', date: TODAY });
  assert.equal(t.length, 1);
  assert.equal(t[0].kindLabel, 'Someone else collects');
  assert.ok(t[0].contactName && t[0].contactRelation, 'the collector\'s name and relation from the family\'s list');
  api.session.set(TEACHER_PB);
  assert.deepEqual(await api.care.changes({}), [], 'another programme\'s teacher sees none');
  await assert.rejects(api.care.changes({ programId: 'prog-primary-a' }), refused('NOT_ALLOWED'));
  api.session.set(G02);
  assert.ok((await api.care.changes({})).every(r => r.guardianId === 'grd-02' || r.studentId === 'stu-04'));
  api.session.set(G01);
  assert.ok((await api.care.changes({})).every(r => r.studentId === 'stu-01' || r.studentId === 'stu-02'));
  // Neel (stu-01) rides route 1; driver 1 still reads nothing of it
  for (const who of [DRIVER, ACCOUNTANT]) {
    api.session.set(who);
    await assert.rejects(api.care.changes({}), refused('NOT_ALLOWED'), who);
  }
  const perms = read('src/domain/permissions.js');
  assert.match(perms, /key: 'pickup_changes'.*row\(Y, N, Y, N, N, Y, N\)/);
});

test('Seen: the child\'s teachers and the principal, once; audit rows for request, withdraw and seen carry no note', async () => {
  const api = await mkApi();
  const id = api.getDb().pickupChanges.find(r => r.date === TODAY).id;
  for (const who of [G01, ACCOUNTANT, DRIVER, TEACHER_PB]) {
    api.session.set(who);
    await assert.rejects(api.care.markChangeSeen(id), refused('NOT_ALLOWED'), who);
  }
  api.session.set(TEACHER);
  const s = await api.care.markChangeSeen(id);
  assert.equal(s.seenBy, 'stf-teacher-pa');
  const again = await api.care.markChangeSeen(id);
  assert.equal(again.seenAt, s.seenAt, 'the first stamp stays');
  const rows = api.getDb().auditLog.filter(x => x.entity === 'pickupChange');
  assert.ok(rows.some(x => x.action === 'request') && rows.some(x => x.action === 'seen'));
  assert.equal(rows.filter(x => x.action === 'seen' && x.entityId === id).length, 1);
  assert.ok(!rows.some(x => /sample|collects today/i.test(x.summary)), 'never the note');
  api.session.set(ACCOUNTANT);
  assert.ok(!(await api.audit.list({})).some(x => x.entity === 'pickupChange'), 'the principal\'s audit rows (as RLS 0017)');
});

test('retention (attendance period), export (the family\'s own), erasure (the note blanked, the change kept)', async () => {
  const api = await mkApi();
  const db = structuredClone(api.getDb());
  assert.ok(PURGEABLE.includes('pickupChanges'));
  assert.equal(RETENTION_COVERAGE.pickupChanges, 'attendance');
  assert.ok(SLICES.care.writes.includes('pickupChanges') && SLICES.retention.reads.includes('pickupChanges') && SLICES.export.reads.includes('pickupChanges'));
  // export
  const ex = guardianExport(db, 'grd-01');
  assert.ok(ex.pickupChanges.length >= 1 && ex.pickupChanges.every(r => r.studentId === 'stu-01' || r.studentId === 'stu-02'));
  assert.ok(!guardianExport(db, 'grd-03').pickupChanges.length);
  // retention: Neel leaves; one month after, under a 1-month attendance period, his changes go
  const neel = db.students.find(s => s.id === 'stu-01');
  Object.assign(neel, { status: 'left', leftOn: '2026-10-03' });
  db.school.retention.attendanceMonthsAfterLeaving = 1;
  const plan = retentionPlan(db, '2026-11-03');
  assert.ok(plan.categories.attendance.deletes.pickupChanges.length >= 1);
  purgeRetention(db, { deletes: plan.categories.attendance.deletes, expire: [] }, { actor: { role: 'system', id: 'cron' }, now: '2026-11-03T03:00:00.000Z', today: '2026-11-03' });
  assert.ok(!db.pickupChanges.some(r => r.studentId === 'stu-01'));
  // erasure: grd-02's note blanked, the change stays with the child's care records
  const db2 = structuredClone(api.getDb());
  Object.assign(db2, { appUsers: [], invites: [], erasureRequests: [], importRows: [] });
  const ctx = { actor: { role: 'admin', id: 'stf-principal' }, now: NOW.toISOString(), today: TODAY };
  const out = COMMANDS['people.anonymiseGuardian'].run(db2, ['grd-02'], ctx);
  assert.equal(out.erased.pickupChangeNotes, 1);
  const kept = db2.pickupChanges.find(r => r.guardianId === 'grd-02');
  assert.equal(kept.note, '');
  assert.equal(kept.status, 'active');
  assert.ok(SLICES.erasure.writes.includes('pickupChanges'));
});

test('screens: the parent\'s card (list, withdraw, the office for anyone new), Going home beside the child with Seen, the teacher\'s home count; escaped', async () => {
  const api = await mkApi();
  const day = nextSchoolDay(api.getDb(), TODAY);
  api.session.set(G01);
  await api.care.requestChange({ studentId: 'stu-01', date: nextSchoolDay(api.getDb(), day), kind: 'early', time: '12:15', note: `Fake ${EVIL}` });
  const care = await import('../src/ui/screens/care.js');
  const p = await draw(api, G01, care, { student: 'stu-01' });
  assert.match(p, /Pick-up changes/);
  assert.match(p, /contact the school office/i);
  assert.match(p, /data-withdraw-change=/);
  assert.ok(!p.includes(EVIL));
  const pickup = await import('../src/ui/screens/pickup.js');
  const g = await draw(api, TEACHER, pickup, { program: 'prog-primary-a', date: TODAY });
  assert.match(g, /Someone else collects/);
  assert.match(g, /Sarla Notrealsen/, 'the collector from the family\'s list, beside the child');
  assert.match(g, /data-seen-change=/);
  assert.match(g, /Coming up/);
  assert.ok(!g.includes(EVIL));
  const home = await import('../src/ui/screens/home.js');
  const h = await draw(api, TEACHER, home);
  assert.match(h, /1 pick-up change today/);
  // the driver's screens never ask for them
  for (const f of ['src/ui/screens/bus-driver.js']) assert.ok(!read(f).includes('care.changes'), f);
});

test('privacy notice v6 covers pick-up changes (the four changes agree; 0017 refreshes every photo flag)', () => {
  const priv = read('src/ui/privacy.js');
  assert.match(priv, /PRIVACY_VERSION = 'v6'/);
  assert.match(priv, /pick-up changes you send for one day/);
  const mig = read('supabase/migrations/0017_pickup_changes_lesson_planner.sql');
  assert.match(mig, /function app\.consent_version\(\)[^$]*\$\$ select 'v6'::text \$\$/);
  assert.match(mig, /select app\.refresh_photo_consent\(array\(select id from public\.students\)\)/);
  const pol = mig.slice(mig.indexOf('create policy read_scoped on public.pickup_changes'), mig.indexOf(';', mig.indexOf('create policy read_scoped on public.pickup_changes')));
  assert.match(pol, /when 'teacher' then exists/);
  assert.ok(!/driver|accountant/.test(pol), 'no driver or accountant branch');
});

test('register badge: beside the right child and date only, escaped, never in a parent\'s view', async () => {
  const api = await mkApi();
  const att = await import('../src/ui/screens/attendance.js');
  const r = await draw(api, TEACHER, att, { program: 'prog-primary-a', date: TODAY });
  const badges = r.match(/data-pickup-change>[^<]*/g) || [];
  assert.deepEqual(badges, ['data-pickup-change>Collected by Sarla (Grandmother)'], 'only Neel\'s change of today');
  const rowOf = (h, name) => h.split('class="att-row"').slice(1).find(x => x.includes(name)) || '';
  assert.match(rowOf(r, 'Neel'), /data-pickup-change/);
  assert.ok(!r.includes('Late pick-up'), 'the 5-Oct change is not on 2-Oct');
  const later = await draw(api, TEACHER, att, { program: 'prog-primary-a', date: '2026-10-05' });
  assert.match(later, /Late pick-up 16:15/);
  const other = await draw(api, TEACHER_PB, att, { program: 'prog-primary-b', date: TODAY });
  assert.ok(!other.includes('data-pickup-change'), 'another programme\'s register');
  // withdrawn changes show nothing; markup in the contact name is escaped
  const db = api.getDb();
  db.pickupContacts.find(c => c.id === db.pickupChanges.find(x => x.date === TODAY).contactId).name = `Fake ${EVIL}`;
  const e = await draw(api, TEACHER, att, { program: 'prog-primary-a', date: TODAY });
  assert.ok(!e.includes(EVIL));
  db.pickupChanges.find(x => x.date === TODAY).status = 'withdrawn';
  assert.ok(!(await draw(api, TEACHER, att, { program: 'prog-primary-a', date: TODAY })).includes('data-pickup-change'));
  // a parent has no register: nothing of it renders
  const p = await draw(api, G01, att, { program: 'prog-primary-a', date: TODAY }).catch(() => '');
  assert.ok(!p.includes('data-pickup-change'));
});
