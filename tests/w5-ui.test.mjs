// Phase 5 (no schema): the parent's "Today at school" page and the diary's "This week" view. Drawn without a DOM against
// the seeded demo api (helpers as tests/w4-ui.test.mjs; the clock pinned to Fri 02-Oct-2026). Parents only: the route
// table excludes everyone else and the screen itself refuses staff. Nothing here reads anything the parent could not
// already read: the page only gathers the register, diary, shared observations, pick-up log, medicine doses and notices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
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
const TEACHER = 'persona-stf-teacher-float', PARENT = 'persona-grd-01', OTHER_PARENT = 'persona-grd-05';
const NEEL = 'stu-01', VIVAAN = 'stu-02', OTHER_CHILD = 'stu-09';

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
const Today = await import('../src/ui/screens/today.js');
const Diary = await import('../src/ui/screens/diary.js');

/** The teacher writes a diary entry (and optionally a shared observation with one ready photo) for a child on a day. */
async function teach(api, studentId, date, data, type = 'activity') {
  api.session.set(TEACHER);
  return api.diary.add({ studentId, date, type, data });
}
async function sharedObservation(api, studentId, date, text) {
  api.session.set(TEACHER);
  const o = await api.observations.add({ studentId, date, area: 'language', presentationId: null, text });
  await api.observations.share(o.id);
  const id = `pho-w5-${o.id}`;
  api.getDb().photos.push({ id, observationId: o.id, studentId, path: null, status: 'ready', bytes: null, width: 200, height: 150, sha256: null, takenBy: 'stf-teacher-float', createdAt: NOW.toISOString() });
  return { o, photoId: id };
}

test('Today: gathers the register, diary, learning, notices and medicine of the parent\'s own child, and only theirs', async () => {
  const api = await mkApi();
  await teach(api, NEEL, TODAY, { text: 'Poured water carefully' });
  await sharedObservation(api, NEEL, TODAY, 'Traced sandpaper letters');
  const html = await draw(api, PARENT, Today, { student: NEEL, date: TODAY });
  assert.match(html, /Neel/);
  assert.match(html, /Poured water carefully/);
  assert.match(html, /Traced sandpaper letters/);
  assert.match(html, /Attendance/);
  assert.match(html, /Today, /);
  // the future is not offered: a future date falls back to today and the next arrow is disabled
  const fut = await draw(api, PARENT, Today, { student: NEEL, date: '2026-10-09' });
  assert.match(fut, /Today, /);
  assert.match(fut, /id="t-next"[^>]*disabled/);
  assert.match(fut, /max="2026-10-02"/);
  // an earlier day is just that day
  const before = await draw(api, PARENT, Today, { student: NEEL, date: '2026-10-01' });
  assert.ok(!before.includes('Poured water carefully'));
  assert.ok(!/id="t-next"[^>]*disabled/.test(before));
});

test('Today: a sibling switch works; another family\'s child is not shown and not readable', async () => {
  const api = await mkApi();
  await teach(api, VIVAAN, TODAY, { text: 'Sorted the pink tower' });
  const sib = await draw(api, PARENT, Today, { student: VIVAAN, date: TODAY });
  assert.match(sib, /Sorted the pink tower/);
  assert.match(sib, /data-kid="stu-01"/);
  assert.match(sib, /data-kid="stu-02"/);
  await teach(api, OTHER_CHILD, TODAY, { text: 'SECRET-OTHER-FAMILY' });
  const html = await draw(api, PARENT, Today, { student: OTHER_CHILD, date: TODAY });
  assert.ok(!html.includes('SECRET-OTHER-FAMILY'), 'the other child\'s diary is never gathered');
  assert.ok(!html.includes('data-kid="stu-09"'));
  assert.match(html, /Neel/, 'it falls back to the parent\'s first child');
  api.session.set(PARENT);
  await assert.rejects(api.diary.forStudentDate(OTHER_CHILD, TODAY), { code: 'NOT_ALLOWED' });
  // and the other family sees theirs
  const theirs = await draw(api, OTHER_PARENT, Today, { student: OTHER_CHILD, date: TODAY });
  assert.match(theirs, /SECRET-OTHER-FAMILY/);
});

test('Today: photos show through the blob path only while every guardian has agreed, and never as a URL', async () => {
  const api = await mkApi();
  const { photoId } = await sharedObservation(api, NEEL, TODAY, 'Shared with a photo');
  const on = await draw(api, PARENT, Today, { student: NEEL, date: TODAY });
  assert.ok(on.includes(`data-photo="${photoId}"`), 'photo placeholder present with consent');
  assert.ok(!/src="(https?:|blob:)/.test(on), 'no URL in the markup: bytes come from api.photos.blob');
  for (const c of api.getDb().consents) if (c.studentId === NEEL && c.purpose === 'photos') c.withdrawnAt = NOW.toISOString();
  const off = await draw(api, PARENT, Today, { student: NEEL, date: TODAY });
  assert.match(off, /Shared with a photo/, 'the text stays');
  assert.ok(!off.includes('data-photo='), 'no photo without consent');
});

test('Today: hostile text from the school and the family is escaped everywhere it appears', async () => {
  const api = await mkApi();
  await teach(api, NEEL, TODAY, { text: EVIL });
  await sharedObservation(api, NEEL, TODAY, EVIL);
  api.session.set(TEACHER);
  await api.care.recordPickup({ studentId: NEEL, date: TODAY, collectedBy: { kind: 'other', name: EVIL }, note: EVIL });
  const html = await draw(api, PARENT, Today, { student: NEEL, date: TODAY });
  assert.ok(!html.includes('<img src=x') && !html.includes('<script>alert'), 'no raw tag from any source');
  assert.match(html, /&lt;img src=x/);
  const week = await draw(api, PARENT, Diary, { student: NEEL, date: TODAY, view: 'week' });
  assert.ok(!week.includes('<img src=x') && !week.includes('<script>alert'));
});

test('Today: a pick-up and a medicine dose appear in the timeline', async () => {
  const api = await mkApi();
  api.session.set(PARENT);
  const a = await api.medication.authorise({ studentId: NEEL, medicine: 'Test syrup (sample)', dose: '5 ml', route: 'mouth', times: ['09:30'], fromDate: TODAY, toDate: TODAY, storage: 'In the fridge', declared: true });
  api.session.set(TEACHER);
  await api.medication.recordDose({ authId: a.id, outcome: 'given', slot: '09:30' });
  await api.care.recordPickup({ studentId: NEEL, date: TODAY, collectedBy: { kind: 'bus' }, time: '13:05' });
  const html = await draw(api, PARENT, Today, { student: NEEL, date: TODAY });
  assert.match(html, /13:05 &middot; Going home/);
  assert.match(html, /Collected by the school bus/);
  assert.match(html, /Water supply off today/, 'the notice sent today links from the timeline');
  assert.match(html, /&middot; Medicine/);
  assert.match(html, /Test syrup \(sample\) \(5 ml\): given/);
});

test('Today: one failing source is named quietly and the rest is still shown', async () => {
  const api = await mkApi();
  await teach(api, NEEL, TODAY, { text: 'Still shown' });
  const broken = { ...api, medication: { ...api.medication, forChild: async () => { throw new Error('boom'); } }, notices: { ...api.notices, list: async () => { throw new Error('boom'); } } };
  const quiet = console.error; console.error = () => {};
  let html;
  try { html = await draw(broken, PARENT, Today, { student: NEEL, date: TODAY }); } finally { console.error = quiet; }
  assert.match(html, /Still shown/);
  assert.match(html, /Could not load medicines, notices just now/);
  assert.ok(!html.includes('boom'), 'no error text on the page');
});

test('week view: six days Monday to Saturday, entries on the right days, links to each day, future days marked', async () => {
  const api = await mkApi();
  await teach(api, NEEL, '2026-09-28', { text: 'Monday-entry' });
  await teach(api, NEEL, '2026-09-30', { text: 'Wednesday-entry' });
  await teach(api, NEEL, TODAY, { text: 'Friday-entry' });
  const html = await draw(api, PARENT, Diary, { student: NEEL, date: '2026-10-01', view: 'week' });
  const days = html.split('<div class="item-title">').slice(1);
  assert.equal(days.length, 6);
  assert.deepEqual(days.map((d) => d.slice(0, 3)), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
  const day = (name) => days.find((d) => d.startsWith(name));
  assert.match(day('Mon'), /Monday-entry/);
  assert.ok(!/entry/.test(day('Tue').replace('Open the day', '')));
  assert.match(day('Wed'), /Wednesday-entry/);
  assert.match(day('Fri'), /Friday-entry/);
  assert.match(day('Sat'), /Not yet/);
  for (const [i, d] of ['2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03'].entries()) {
    assert.ok(days[i].includes(`href="#/today?student=stu-01&amp;date=${d}"`), `link to ${d}`);
  }
  assert.match(html, /id="d-next"[^>]*disabled/, 'no week after the current one');
  // a Sunday belongs to the week that ended on it
  const sun = await draw(api, PARENT, Diary, { student: NEEL, date: '2026-10-04', view: 'week' });
  assert.match(sun, /28-Sep-2026 to 03-Oct-2026/);
  // the one-day view is still the default and offers the week
  const one = await draw(api, PARENT, Diary, { student: NEEL, date: TODAY });
  assert.match(one, /id="d-week"/);
  assert.match(one, /Friday-entry/);
});

test('staff and drivers get neither screen: the route is parent-only and the screen refuses them', async () => {
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  assert.match(app, /pattern: '\/today', roles: \['parent'\]/);
  const api = await mkApi();
  const quiet = console.error; console.error = () => {};
  try {
    for (const who of [TEACHER, 'persona-stf-driver-1', 'persona-stf-accountant', 'persona-stf-principal']) {
      await assert.rejects(draw(api, who, Today, { student: NEEL, date: TODAY }), { code: 'NOT_ALLOWED' }, who);
    }
  } finally { console.error = quiet; }
  // staff diary ignores view=week: it stays the class diary
  const staff = await draw(api, TEACHER, Diary, { view: 'week' });
  assert.ok(!staff.includes('This week'));
});
