// Phase 7B: the staff-to-child ratio per programme for a day. Counts add up (present + late + absent + leave + unmarked =
// enrolled), a teacher on approved leave is not counted, a cover teacher marked present counts in the covered room, an unmarked
// teacher is shown as "not marked" and not counted, only the principal reads it, every value is escaped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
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
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', DRIVER = 'persona-stf-driver-1', G01 = 'persona-grd-01';
const PA = 'prog-primary-a', PB = 'prog-primary-b', TD = 'prog-toddler';
const FLOAT = 'stf-teacher-float', TD_TEACHER = 'stf-teacher-toddler';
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
const as = (api, who) => { api.session.set(who); return api; };
async function draw(api, who, mod, query = {}) {
  api.session.set(who);
  const ctx = { api, persona: api.session.current(), query, params: {}, el: fake(), get db() { return api.getDb(); },
    go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {} };
  await mod.render(ctx);
  return ctx.el.innerHTML;
}
const row = (res, id) => res.rows.find((r) => r.programId === id);

test('counts add up per programme, and unmarked children are never counted as present', async () => {
  const api = await mkApi();
  const res = await as(api, ADMIN).ratios.today({});
  assert.equal(res.date, TODAY);
  assert.ok(res.rows.length >= 3);
  let kids = 0;
  for (const r of res.rows) {
    assert.equal(r.present + r.late + r.absent + r.leave + r.unmarked, r.enrolled, r.name);
    assert.equal(r.attending, r.present + r.late, r.name);
    kids += r.enrolled;
  }
  assert.equal(kids, api.getDb().students.filter((s) => s.status === 'active').length, 'every active child is in exactly one programme');
});

test('a teacher on approved leave is not counted; an unmarked teacher is "not marked", not counted; a cover teacher counts in the covered room', async () => {
  const api = await mkApi();
  let r = row(await as(api, ADMIN).ratios.today({}), PA);
  const float = r.staff.find((s) => s.staffId === FLOAT);
  assert.ok(float, 'the float teacher is assigned to Primary A');
  assert.deepEqual([float.status, float.counted], ['onLeave', false], 'approved leave is not present');
  const others = r.staff.filter((s) => s.staffId !== FLOAT);
  assert.equal(r.staffPresent, others.filter((s) => ['present', 'halfDay', 'late'].includes(s.status)).length);
  assert.ok(others.find((s) => s.counted), 'someone is at work in Primary A');
  // cover: the toddler teacher covers Primary A today and is counted there, and not in their own room that day
  await as(api, ADMIN).cover.assign({ date: TODAY, programId: PA, coverStaffId: TD_TEACHER, absentStaffId: FLOAT });
  api.session.set(ADMIN);
  if (!(await api.staffAttendance.mark({ staffId: TD_TEACHER, date: TODAY, status: 'present' }).then(() => true, () => false))) {
    await api.staffAttendance.mark({ staffId: TD_TEACHER, date: TODAY, status: 'present', note: 'Marked for the cover (test)' });
  }
  const res = await as(api, ADMIN).ratios.today({});
  const pa = row(res, PA);
  const cov = pa.staff.find((s) => s.staffId === TD_TEACHER);
  assert.ok(cov && cov.viaCover && cov.counted, 'cover counted in the room they cover');
  assert.equal(pa.staffPresent, r.staffPresent + 1);
  assert.equal(row(res, TD).staff.some((s) => s.staffId === TD_TEACHER), false, 'not also counted in their own room that day');
  // a teacher with no mark today: shown as Not marked, not counted
  const victim = pa.staff.find((s) => s.counted && !s.viaCover);
  const db0 = api.getDb();
  db0.staffAttendance = db0.staffAttendance.filter((x) => !(x.staffId === victim.staffId && x.date === TODAY));
  const r2 = row(await as(api, ADMIN).ratios.today({}), PA);
  const v2 = r2.staff.find((s) => s.staffId === victim.staffId);
  assert.deepEqual([v2.statusLabel, v2.counted], ['Not marked', false]);
  assert.equal(r2.staffPresent, pa.staffPresent - 1);
});

test('no staff present: the card says so plainly, with no ratio and no target', async () => {
  const api = await mkApi();
  const db = api.getDb();
  db.staffAttendance = db.staffAttendance.filter((x) => x.date !== TODAY);
  db.coverAssignments = [];
  const res = await as(api, ADMIN).ratios.today({});
  assert.equal(row(res, PB).staffPresent, 0);
  const html = await draw(api, ADMIN, await import('../src/ui/screens/ratios.js'));
  assert.match(html, /No staff marked present/);
  assert.match(html, /Not marked/);
  assert.doesNotMatch(html, /target|minimum|should|breach|unsafe/i);
  const home = await draw(api, ADMIN, await import('../src/ui/screens/home.js'));
  assert.match(home, /Adults and children today/);
});

test('the screen shows "1 adult : N children" and escapes every value', async () => {
  const api = await mkApi();
  api.session.set(ADMIN);
  api.getDb().programs.find((p) => p.id === PB).name = EVIL;
  const html = await draw(api, ADMIN, await import('../src/ui/screens/ratios.js'));
  assert.match(html, /1 adult : [\d.]+ child/);
  assert.match(html, /&lt;img src=x/);
  assert.doesNotMatch(html, /<img src=x/);
});

test('principal only: every other role is refused by the api, and the route is the principal\'s', async () => {
  const api = await mkApi();
  for (const who of [TEACHER, ACCOUNTANT, DRIVER, G01]) {
    api.session.set(who);
    await assert.rejects(api.ratios.today({}), (e) => e.code === 'NOT_ALLOWED', who);
  }
  assert.match(readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8'), /pattern: '\/ratios', roles: \['admin'\]/);
});

test('a named cover teacher who is not marked present is shown in the covered room as "Not marked" and not counted', async () => {
  const api = await mkApi();
  await as(api, ADMIN).cover.assign({ date: TODAY, programId: PA, coverStaffId: TD_TEACHER, absentStaffId: FLOAT });
  const db0 = api.getDb();
  db0.staffAttendance = db0.staffAttendance.filter((x) => !(x.staffId === TD_TEACHER && x.date === TODAY));
  const pa = row(await as(api, ADMIN).ratios.today({}), PA);
  const cov = pa.staff.find((s) => s.staffId === TD_TEACHER);
  assert.ok(cov && cov.viaCover, 'shown in the room they cover');
  assert.deepEqual([cov.statusLabel, cov.counted], ['Not marked', false]);
});
