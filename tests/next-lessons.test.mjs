// Next lessons: the pure suggestion functions (src/domain/next-lessons.js) and the Learning > Next lessons tab
// (src/ui/screens/learning-next.js), drawn without a DOM against the seeded demo api, as in phase3-ui.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { createDemoPhotos, memoryPhotoStore } from '../src/api/demo-photos.js';
import { href } from '../src/ui/router.js';
import { ageInMonths, compareSequence, nextLessonsForChild, nextLessonsForClass, NOT_SEEN_DAYS } from '../src/domain/next-lessons.js';

const NOW = new Date(2026, 9, 2, 10, 0, 0);
// the screens read today from the real clock; the sample data is pinned to NOW (as in phase3-ui.test.mjs)
{
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const EVIL = '"><img src=x onerror=alert(1)><script>alert(2)</script>';

// ---------------------------------------------------------------- domain
const P = (id, area, name, sequence, extra = {}) => ({ id, area, name, sequence, ageFromMonths: null, ageToMonths: null, active: true, ...extra });
const kid = { id: 'k1', dob: '2022-04-15' }; // 53 months on 2026-10-02
const TODAY = '2026-10-02';

test('ageInMonths: whole months, null when unknown or after today', () => {
  assert.equal(ageInMonths('2022-04-15', TODAY), 53);
  assert.equal(ageInMonths('2022-10-02', TODAY), 48);
  assert.equal(ageInMonths('2022-10-03', TODAY), 47);
  assert.equal(ageInMonths('', TODAY), null);
  assert.equal(ageInMonths(undefined, TODAY), null);
  assert.equal(ageInMonths('2027-01-01', TODAY), null);
});

test('next: ordered by sequence, blank (0) sequences after the numbered ones by name, ties by name', () => {
  const pres = [P('a', 'math', 'Zeta', 0), P('b', 'math', 'Beta', 20), P('c', 'math', 'Alpha', 0), P('d', 'math', 'Gamma', 10), P('e', 'math', 'Delta', 10)];
  assert.deepEqual([...pres].sort(compareSequence).map((p) => p.name), ['Delta', 'Gamma', 'Beta', 'Alpha', 'Zeta']);
  const r = nextLessonsForChild({ presentations: pres, state: [], student: kid, today: TODAY, limit: 10 });
  const math = r.areas.find((a) => a.area === 'math');
  assert.deepEqual(math.next.map((p) => p.name), ['Delta', 'Gamma', 'Beta', 'Alpha', 'Zeta']);
  assert.equal(math.nextCount, 5);
  assert.deepEqual(r.areas.map((a) => a.area), ['practicalLife', 'sensorial', 'language', 'math', 'culture']);
});

test('next skips anything introduced, practising or mastered, and retired presentations; current = introduced/practising, newest first', () => {
  const pres = [P('p1', 'sensorial', 'Pink tower', 10), P('p2', 'sensorial', 'Brown stair', 20), P('p3', 'sensorial', 'Red rods', 30),
    P('p4', 'sensorial', 'Colour tablets', 40, { active: false }), P('p5', 'sensorial', 'Geometric cabinet', 50), P('p6', 'sensorial', 'Sound cylinders', 60)];
  const state = [
    { studentId: 'k1', presentationId: 'p1', status: 'mastered', date: '2026-09-01' },
    { studentId: 'k1', presentationId: 'p2', status: 'practising', date: '2026-09-10' },
    { studentId: 'k1', presentationId: 'p3', status: 'introduced', date: '2026-09-20' },
    { studentId: 'other', presentationId: 'p5', status: 'mastered', date: '2026-09-20' },
  ];
  const s = nextLessonsForChild({ presentations: pres, state, student: kid, today: TODAY }).areas.find((a) => a.area === 'sensorial');
  assert.deepEqual(s.current.map((c) => [c.name, c.status]), [['Red rods', 'introduced'], ['Brown stair', 'practising']]);
  assert.deepEqual(s.next.map((p) => p.id), ['p5', 'p6'], 'mastered/practising/introduced and retired are skipped; another child\'s record does not count');
  assert.equal(s.lastSeen, '2026-09-20');
  assert.equal(s.daysSince, 12);
  assert.equal(s.notSeen, false);
});

test('age range: out of range goes to "later" with the reason, never hidden; no date of birth = no age filter', () => {
  const pres = [P('y', 'language', 'Too young yet', 10, { ageFromMonths: 60 }), P('o', 'language', 'Past range', 20, { ageToMonths: 36 }),
    P('ok', 'language', 'In range', 30, { ageFromMonths: 36, ageToMonths: 72 }), P('open', 'language', 'No range', 40)];
  const l = nextLessonsForChild({ presentations: pres, state: [], student: kid, today: TODAY }).areas.find((a) => a.area === 'language');
  assert.deepEqual(l.next.map((p) => p.id), ['ok', 'open']);
  assert.deepEqual(l.later.map((p) => [p.id, p.why]), [['y', 'tooYoung'], ['o', 'pastRange']]);
  assert.equal(l.laterCount, 2);
  const noDob = nextLessonsForChild({ presentations: pres, state: [], student: { id: 'k2', dob: '' }, today: TODAY });
  assert.equal(noDob.ageMonths, null);
  assert.deepEqual(noDob.areas.find((a) => a.area === 'language').next.map((p) => p.id), ['y', 'o', 'ok'], 'limit 3, all in sequence');
  assert.equal(noDob.areas.find((a) => a.area === 'language').nextCount, 4);
});

test('class: small groups by the very next presentation; not seen recently (more than N days, or never)', () => {
  const pres = [P('m1', 'math', 'Number rods', 10), P('m2', 'math', 'Spindle boxes', 20), P('c1', 'culture', 'Globe', 10)];
  const students = [{ id: 'a', dob: '2022-01-01' }, { id: 'b', dob: '2022-01-01' }, { id: 'c', dob: '2022-01-01' }];
  const state = [
    { studentId: 'c', presentationId: 'm1', status: 'introduced', date: '2026-09-25' },
    { studentId: 'a', presentationId: 'c1', status: 'practising', date: '2026-08-01' }, // 62 days
    { studentId: 'b', presentationId: 'c1', status: 'mastered', date: '2026-09-02' }, // exactly 30 days: not "more than"
  ];
  const cls = nextLessonsForClass({ presentations: pres, state, students, today: TODAY });
  assert.deepEqual(cls.groups.map((g) => [g.presentation.id, g.studentIds]), [['m1', ['a', 'b']], ['m2', ['c']], ['c1', ['c']]]);
  const ns = cls.notSeen.map((n) => `${n.area}:${n.studentId}:${n.daysSince}`);
  assert.ok(ns.includes('math:a:null') && ns.includes('math:b:null'), 'no record in the area at all');
  assert.ok(!ns.some((x) => x.startsWith('math:c')), 'seen 7 days ago');
  assert.ok(ns.includes('culture:a:62'));
  assert.ok(!ns.some((x) => x.startsWith('culture:b')), '30 days is not more than 30');
  assert.ok(ns.includes('culture:c:null'));
  assert.equal(cls.notSeen.findIndex((n) => n.area === 'culture' && n.studentId === 'c') < cls.notSeen.findIndex((n) => n.area === 'culture' && n.studentId === 'a'), true, 'never seen first');
  assert.equal(nextLessonsForClass({ presentations: pres, state, students, today: TODAY, notSeenDays: 90 }).notSeen.some((n) => n.studentId === 'a' && n.area === 'culture'), false);
  assert.equal(NOT_SEEN_DAYS, 30);
});

// ---------------------------------------------------------------- UI (no DOM; same harness as phase3-ui.test.mjs)
function fake() {
  const children = new Map();
  let html = '';
  const el = {
    value: '', checked: false, disabled: false, textContent: '', className: '', files: [], dataset: {}, handlers: {}, children,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(t, f) { (el.handlers[t] ||= []).push(f); },
    querySelector(sel) { if (!children.has(sel)) children.set(sel, fake()); return children.get(sel); },
    querySelectorAll() { return []; },
    closest: () => null, appendChild() {}, remove() {},
  };
  Object.defineProperty(el, 'innerHTML', { get: () => html, set: (v) => { html = v; children.clear(); } });
  return el;
}
globalThis.document = {
  createElement: () => fake(), body: { appendChild() {} }, head: { appendChild() {} },
  getElementById: () => null, addEventListener() {}, visibilityState: 'visible',
};

async function mkApi() {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => NOW, photos: createDemoPhotos(async () => memoryPhotoStore()) });
  await api.ready();
  return api;
}
const personaWhere = (api, f) => api.session.personas().find(f);
const asAdmin = (api) => api.session.set(personaWhere(api, (p) => p.role === 'admin').id);
const asTeacherPA = (api) => api.session.set(personaWhere(api, (p) => p.role === 'teacher' && p.programIds.length === 1 && p.programIds[0] === 'prog-primary-a').id);
function makeCtx(api, { query = {} } = {}) {
  return {
    api, persona: api.session.current(), query, params: {}, el: fake(), cleanups: [], toasts: [], went: [],
    get db() { return api.getDb(); },
    go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {},
  };
}
const body = (ctx) => ctx.el.innerHTML + (ctx.el.children.get('#l-body')?.innerHTML ?? '');
const noRawHtml = (html, what) => {
  assert.ok(!html.includes('<img src=x'), `${what}: raw <img> from user text`);
  assert.ok(!html.includes('<script>alert'), `${what}: raw <script> from user text`);
};
const Learning = await import('../src/ui/screens/learning.js');

test('teacher: the Next lessons tab is offered and draws the class view (small groups, not seen recently)', async () => {
  const api = await mkApi();
  asTeacherPA(api);
  const ctx = makeCtx(api, { query: { tab: 'next' } });
  await Learning.render(ctx);
  const html = body(ctx);
  assert.match(ctx.el.innerHTML, /tab=next[^"]*"[^>]*aria-current="page">Next lessons</);
  assert.match(html, /Ready for a small-group lesson/);
  assert.match(html, /Not seen recently/);
  assert.match(html, /id="nl-child"/);
  assert.doesNotMatch(html, /Nothing suggested/, 'the seeded class has suggestions');
});

test('teacher: one child shows working-on-now, next with Record buttons; Record opens the Progress tab\'s form', async () => {
  const api = await mkApi();
  asTeacherPA(api);
  const students = (await api.people.students({ programId: 'prog-primary-a' })).filter((s) => s.status === 'active');
  const s = students[0];
  const ctx = makeCtx(api, { query: { tab: 'next', student: s.id } });
  await Learning.render(ctx);
  const host = ctx.el.children.get('#l-body');
  const html = host.innerHTML;
  assert.match(html, /&larr; Whole class/);
  assert.match(html, /<strong>Next<\/strong>/);
  const id = html.match(/data-rec="([^"]+)"/)[1];
  // the click opens the record form (a dialog); it is not answered here, only checked to open with the presentation
  const opened = [];
  globalThis.document.createElement = (tag) => { const d = fake(); if (tag === 'dialog') { d.showModal = () => opened.push(d); d.close = () => {}; } return d; };
  for (const f of host.handlers.click) f({ target: { closest: (sel) => (sel === '[data-rec]' ? { dataset: { rec: id } } : null) } });
  for (const end = Date.now() + 2000; !opened.length && Date.now() < end;) await new Promise((r) => setTimeout(r, 5));
  assert.equal(opened.length, 1, 'the record dialog opened');
  const pres = (await api.curriculum.list({})).find((p) => p.id === id);
  assert.ok(opened[0].innerHTML.includes(`${s.firstName}: ${pres.name}`.replace(/&/g, '&amp;')), 'pre-filled with the child and presentation');
});

test('parent: no Next lessons tab, and asking for it shows the parent view', async () => {
  const api = await mkApi();
  api.session.set(personaWhere(api, (p) => p.role === 'parent').id);
  const ctx = makeCtx(api, { query: { tab: 'next' } });
  await Learning.render(ctx);
  const html = body(ctx);
  assert.doesNotMatch(html, /Next lessons|Ready for a small-group lesson|Not seen recently|nl-child/);
  await assert.rejects(() => api.progress.state({}), 'parents cannot read progress at all');
});

test('every value on the tab is escaped (hostile presentation, child name)', async () => {
  const api = await mkApi();
  asAdmin(api);
  const students = (await api.people.students({ programId: 'prog-primary-a' })).filter((s) => s.status === 'active');
  const s = students[0];
  api.getDb().students.find((x) => x.id === s.id).firstName = EVIL;
  await api.curriculum.save({ area: 'math', name: `Evil ${EVIL}`, description: EVIL, sequence: 1 });
  const cur = await api.curriculum.save({ area: 'culture', name: `Current ${EVIL}`, description: EVIL, sequence: 1 });
  await api.progress.record({ studentId: s.id, presentationId: cur.id, status: 'introduced', date: '2026-10-02', note: EVIL });
  for (const query of [{ tab: 'next', program: 'prog-primary-a' }, { tab: 'next', program: 'prog-primary-a', student: s.id }]) {
    const ctx = makeCtx(api, { query });
    await Learning.render(ctx);
    const html = body(ctx);
    assert.ok(html.includes('Evil &quot;&gt;&lt;img'), 'the hostile name is drawn, escaped');
    noRawHtml(html, `next lessons ${query.student ? 'child' : 'class'}`);
  }
});
