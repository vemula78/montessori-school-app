// Phase 4, the "please send" received step: staff (the principal or the child's teacher) mark that what a "please send"
// diary entry asked for arrived; the parent then reads "Received by the school". Once only, independent of the parent's
// answer, audited; nobody else may mark it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { markNeedReceived } from '../src/domain/diary.js';
import { COMMANDS } from '../src/domain/commands.js';
import { todayISO } from '../src/domain/dates.js';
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
const ADMIN = 'persona-stf-principal', TEACHER = 'persona-stf-teacher-pa', TEACHER_PB = 'persona-stf-teacher-pb', ACCOUNTANT = 'persona-stf-accountant', DRIVER = 'persona-stf-driver-1';
const PA = 'prog-primary-a';
const EVIL = '"><img src=x onerror=alert(1)>';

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
const refused = (code) => (e) => { assert.equal(e.code, code, `${e.code}: ${e.message}`); return true; };
/** A fresh "please send" for an active Primary A child, written by the class teacher; returns {api, entry, kid, parent}. */
async function withRequest() {
  const api = await mkApi();
  api.session.set(TEACHER);
  const kid = (await api.people.students({ programId: PA })).find((s) => s.status === 'active');
  const entry = await api.diary.add({ studentId: kid.id, date: TODAY, type: 'needs', data: { items: ['wipes'], note: '' } });
  const parent = api.session.personas().find((p) => p.role === 'parent' && p.studentIds.includes(kid.id));
  return { api, entry, kid, parent };
}

const Diary = await import('../src/ui/screens/diary.js');
const Home = await import('../src/ui/screens/home.js');

test('domain: only a "please send" entry is marked received, once; receivedAt/receivedBy are set and audited without the items', () => {
  const db = buildSeed(NOW);
  const ctx = { actor: { role: 'teacher', id: 'stf-teacher-pa' }, now: NOW.toISOString(), today: TODAY };
  const meal = db.diaryEntries.find((e) => e.type === 'meal');
  assert.throws(() => markNeedReceived(db, meal.id, ctx), { code: 'VALIDATION' });
  const need = db.diaryEntries.find((e) => e.type === 'needs' && !e.receivedAt);
  const n = db.auditLog.length;
  const r = markNeedReceived(db, need.id, ctx);
  assert.deepEqual([r.receivedAt, r.receivedBy], [NOW.toISOString(), 'stf-teacher-pa']);
  assert.equal(db.auditLog.length, n + 1);
  assert.deepEqual([db.auditLog.at(-1).entity, db.auditLog.at(-1).action], ['diaryEntry', 'received']);
  assert.ok(!/wipes|spare|clothes|nappies/.test(db.auditLog.at(-1).summary));
  assert.throws(() => markNeedReceived(db, need.id, ctx), { code: 'VALIDATION' }, 'once only');
  assert.equal(COMMANDS['diary.markReceived'].slice, 'classroom');
  assert.ok(buildSeed(NOW).diaryEntries.some((e) => e.type === 'needs' && e.receivedAt && e.ackAt), 'the seed has a request answered and received');
});

test('who: the child\'s teacher or the principal; a teacher of another programme, the accountant, a driver and the parent are refused', async () => {
  const { api, entry, parent } = await withRequest();
  for (const who of [TEACHER_PB, ACCOUNTANT, DRIVER, parent.id]) {
    api.session.set(who);
    await assert.rejects(api.diary.markReceived(entry.id), (e) => ['NOT_ALLOWED', 'NOT_FOUND'].includes(e.code), who);
  }
  api.session.set(ADMIN);
  const r = await api.diary.markReceived(entry.id);
  assert.equal(r.receivedBy, 'stf-principal');
  api.session.set(TEACHER);
  await assert.rejects(api.diary.markReceived(entry.id), refused('VALIDATION'), 'already received');
});

test('independent of the parent\'s answer: received without "I will send it"; the parent\'s later answer keeps the receipt', async () => {
  const { api, entry, parent } = await withRequest();
  api.session.set(TEACHER);
  await api.diary.markReceived(entry.id);
  api.session.set(parent.id);
  const acked = await api.diary.acknowledge(entry.id);
  assert.ok(acked.ackAt && acked.receivedAt);
});

test('screens: staff see a Received button, then "Received by the school" with who and when; the parent reads "Received by the school" and the home banner goes', async () => {
  const { api, entry, kid, parent } = await withRequest();
  let staff = await draw(api, TEACHER, Diary, { program: PA, date: TODAY });
  assert.match(staff, new RegExp(`data-received="${entry.id}"`));
  assert.match(await draw(api, parent.id, Home), /Please send to school for/);
  api.session.set(TEACHER);
  await api.diary.markReceived(entry.id);
  staff = await draw(api, TEACHER, Diary, { program: PA, date: TODAY });
  assert.doesNotMatch(staff, new RegExp(`data-received="${entry.id}"`));
  const teacherName = api.getDb().staff.find((s) => s.id === 'stf-teacher-pa');
  assert.match(staff, new RegExp(`Received by the school \\(02-Oct-2026 10:00, ${teacherName.firstName} ${teacherName.lastName}\\)`));
  const ph = await draw(api, parent.id, Diary, { student: kid.id, date: TODAY });
  assert.match(ph, /Received by the school \(02-Oct-2026 10:00\)/);
  assert.doesNotMatch(ph, /data-ack="/, 'nothing left to answer');
  assert.doesNotMatch(ph, /data-received=/, 'the parent has no staff button');
  assert.doesNotMatch(await draw(api, parent.id, Home), new RegExp(`Please send to school for ${kid.firstName}`));
});

test('escaping: the name of the member of staff who marked it goes through esc()', async () => {
  const { api, entry } = await withRequest();
  api.session.set(TEACHER);
  await api.diary.markReceived(entry.id);
  const st = api._storage();
  st.commit((d) => { d.staff.find((s) => s.id === 'stf-teacher-pa').lastName = EVIL; });
  const html = await draw(api, ADMIN, Diary, { program: PA, date: TODAY });
  assert.ok(!html.includes('<img'), 'no raw markup');
  assert.match(html, /Received by the school/);
});
