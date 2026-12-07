// Phase 5, weekly menu: the week (Monday to Saturday) for the whole school or a programme (the programme's own week
// first), allergen tags, the allergy warnings (a plain keyword match on the health alerts), who reads it, the parent's
// this-week/next-week view and "today's lunch", the diary's pre-filled menu item, the screens and their escaping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { RETENTION_COVERAGE } from '../src/domain/retention.js';
import { weekStart, menuFor, allergyMatches, allergyWarnings, ALLERGEN_WORDS } from '../src/domain/menu.js';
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
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', TEACHER_TD = 'persona-stf-teacher-toddler', TEACHER_PB = 'persona-stf-teacher-pb', DRIVER = 'persona-stf-driver-1';
const G01 = 'persona-grd-01', G02 = 'persona-grd-02', G03 = 'persona-grd-03';
const PA = 'prog-primary-a', PB = 'prog-primary-b', TD = 'prog-toddler';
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
const as = (api, who) => { api.session.set(who); return api.menu; };
const refused = (code) => (e) => { assert.equal(e.code, code, `${e.code}: ${e.message}`); return true; };
const MON = weekStart(TODAY); // 2026-09-28
const item = (name, allergens = []) => ({ name, allergens });

test('weeks: Monday to Saturday only; a programme\'s own week replaces the school\'s for that programme; allergens from the list', async () => {
  assert.equal(MON, '2026-09-28');
  assert.equal(weekStart('2026-10-04'), '2026-09-28', 'a Sunday belongs to the week before');
  const api = await mkApi();
  const w = await as(api, ADMIN).saveWeek({ weekStart: addDays(MON, 14), programId: null, days: { [addDays(MON, 14)]: { lunch: item('Rice (test)', ['milk', 'milk']) } } });
  assert.deepEqual(w.days[addDays(MON, 14)].lunch.allergens, ['milk']);
  assert.equal(w.id, `mnu-${addDays(MON, 14)}-all`);
  for (const b of [{ weekStart: addDays(MON, 1) }, { days: { [addDays(MON, 6)]: { lunch: item('Sunday (test)') } } }, { days: { [MON]: { lunch: item('x', ['shellfish']) } } },
    { days: { [MON]: { dinner: item('x') } } }, { programId: 'prog-none' }]) {
    await assert.rejects(as(api, ADMIN).saveWeek({ weekStart: MON, programId: null, days: {}, ...b }), refused('VALIDATION'), JSON.stringify(b));
  }
  for (const who of [TEACHER, ACCOUNTANT, DRIVER, G02]) await assert.rejects(as(api, who).saveWeek({ weekStart: MON, days: {} }), refused('NOT_ALLOWED'), who);
  const db = buildSeed(NOW);
  assert.match(menuFor(db, TODAY, TD).meals.afternoon.name, /Peanut and jaggery ladoo/, 'the toddlers\' own week');
  assert.equal(menuFor(db, TODAY, PA).weekId, `mnu-${MON}-all`, 'Primary A follows the school');
  assert.equal(menuFor(db, addDays(MON, 21), PA), null, 'no menu that week');
});

test('allergy warnings: a keyword match of the allergy text against that day\'s allergen tags (a prompt, not a check)', async () => {
  assert.deepEqual(allergyMatches('Peanuts and tree nuts (demo data)', ['nuts', 'milk']), ['nuts']);
  assert.deepEqual(allergyMatches('Lactose intolerant', ['milk']), ['milk']);
  assert.deepEqual(allergyMatches('', ['milk']), []);
  assert.deepEqual(allergyMatches('Allergic to shellfish', ['other']), [], '"other" names nothing to match');
  assert.ok(!('other' in ALLERGEN_WORDS));
  const db = buildSeed(NOW);
  const w = allergyWarnings(db, TODAY, db.students.filter((s) => s.status === 'active'));
  assert.deepEqual(w.map((x) => x.studentId), ['stu-10']);
  assert.deepEqual(w[0].allergens, ['nuts']);
  const api = await mkApi();
  assert.deepEqual((await as(api, TEACHER_TD).allergyWarnings({})).map((x) => x.name.split(' ')[0]), ['Diya']);
  assert.deepEqual(await as(api, TEACHER).allergyWarnings({}), [], 'not a Primary A child');
  for (const who of [ACCOUNTANT, G02]) await assert.rejects(as(api, who).allergyWarnings({}), refused('NOT_ALLOWED'), who);
  assert.match(read('src/domain/menu.js'), /plain keyword match/);
});

test('who reads: staff (not drivers) and parents; a parent sees this week and next for their children\'s programmes and today\'s lunch', async () => {
  const api = await mkApi();
  for (const who of [ADMIN, TEACHER, ACCOUNTANT, G02]) assert.equal((await as(api, who).week({})).weekStart, MON, who);
  await assert.rejects(as(api, DRIVER).week({}), refused('NOT_ALLOWED'));
  const p = await as(api, G02).forParent();
  assert.deepEqual(p.map((x) => x.programId).sort(), [PA, TD].sort());
  assert.deepEqual(p[0].weeks.map((w) => w.weekStart), [MON, addDays(MON, 7)]);
  assert.ok(p.every((x) => x.weeks.every((w) => w.days.length === 6)));
  const lunch = await as(api, G02).todayLunch();
  assert.ok(lunch.every((l) => l.lunch && l.lunch.name), 'Friday\'s lunch for both programmes');
  assert.match(RETENTION_COVERAGE.menuWeeks, /^kept/);
});

test('the diary\'s meal entry starts with that day\'s menu item (the teacher can change it)', async () => {
  const api = await mkApi();
  assert.match(await as(api, TEACHER).item({ date: TODAY, programId: PA, meal: 'lunch' }), /Sambar rice/);
  assert.equal(await as(api, TEACHER).item({ date: addDays(MON, 21), programId: PA, meal: 'lunch' }), null);
  const diary = read('src/ui/screens/diary.js');
  assert.match(diary, /async function menuNames/);
  assert.match(diary, /wireMenuNote\(d, names\)/);
  assert.match(diary, /if \(!note\.value\) note\.value = auto/, 'never overwrites what the teacher typed');
});

test('screens: every value escaped; the principal edits, the others read; the parent\'s two weeks', async () => {
  const api = await mkApi();
  await as(api, ADMIN).saveWeek({ weekStart: MON, programId: PB, days: { [TODAY]: { lunch: item(`${EVIL} rice`, ['egg']) } } });
  const mod = await import('../src/ui/screens/menu.js');
  const admin = await draw(api, ADMIN, mod, { program: PB });
  assert.match(admin, /Edit this week/);
  assert.match(admin, /&lt;img src=x/);
  assert.doesNotMatch(admin, /<img src=x/);
  const teacher = await draw(api, TEACHER_TD, mod);
  assert.doesNotMatch(teacher, /Edit this week/);
  assert.match(teacher, /Allergy check/);
  const g1 = await draw(api, G01, mod);
  assert.match(g1, /&lt;img src=x/, 'grd-01 has a Primary B child');
  assert.doesNotMatch(g1, /<img src=x/);
  assert.equal((g1.match(/Week of/g) || []).length, 4, 'two programmes, two weeks each');
  for (const f of ['src/ui/screens/menu.js', 'src/domain/menu.js']) assert.doesNotMatch(read(f), /wa\.me|whatsapp/i, f);
  assert.ok(read('src/ui/app.js').includes("pattern: '/menu'"));
});
