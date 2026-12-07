// Emergency card (one child, whole class) and PTM prep sheet: drawn without a DOM against the seeded demo api, as in
// next-lessons.test.mjs. Who may open them (principal, the programme's teacher; never a parent or another programme's
// teacher), escaping of hostile names, tel: links only, and the links from the people, register and PTM screens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { createDemoPhotos, memoryPhotoStore } from '../src/api/demo-photos.js';
import { href } from '../src/ui/router.js';

const NOW = new Date(2026, 9, 2, 10, 0, 0);
{
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const EVIL = '"><img src=x onerror=alert(1)><script>alert(2)</script>';
const PA = 'prog-primary-a';

function fake() {
  const children = new Map();
  let html = '';
  const el = {
    value: '', checked: false, disabled: false, textContent: '', className: '', files: [], dataset: {}, handlers: {}, children,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(t, f) { (el.handlers[t] ||= []).push(f); },
    querySelector(sel) { if (!children.has(sel)) children.set(sel, fake()); return children.get(sel); },
    querySelectorAll() { return []; },
    closest: () => null, appendChild() {}, remove() {}, insertAdjacentHTML() {},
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
const as = (api, f) => api.session.set(personaWhere(api, f).id);
const asAdmin = (api) => as(api, (p) => p.role === 'admin');
const asTeacherPA = (api) => as(api, (p) => p.role === 'teacher' && p.programIds.includes(PA));
const asOtherTeacher = (api) => as(api, (p) => p.role === 'teacher' && !p.programIds.includes(PA));
const asParent = (api) => as(api, (p) => p.role === 'parent');
const asDriver = (api) => as(api, (p) => p.role === 'driver');
function makeCtx(api, params = {}, query = {}) {
  return { api, persona: api.session.current(), query, params, el: fake(), go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {},
    get db() { return api.getDb(); } };
}
const Card = await import('../src/ui/screens/emergency-card.js');
const Prep = await import('../src/ui/screens/ptm-prep.js');
const Ptm = await import('../src/ui/screens/ptm.js');
const People = await import('../src/ui/screens/people.js');
const Attendance = await import('../src/ui/screens/attendance.js');
const draw = async (mod, api, params, query) => { const ctx = makeCtx(api, params, query); await mod.render(ctx); return ctx.el.innerHTML; };
const NA = /Not available/;
const firstKid = async (api) => (await api.people.students({ programId: PA })).find((s) => s.status === 'active');
const clean = (html, what) => {
  assert.ok(!html.includes('<img src=x'), `${what}: raw <img>`);
  assert.ok(!html.includes('<script>alert'), `${what}: raw <script>`);
  assert.doesNotMatch(html, /whatsapp|wa\.me/i, `${what}: no WhatsApp`);
};

test('emergency card: principal and the programme teacher see the page, with tel: links and no WhatsApp', async () => {
  const api = await mkApi();
  asAdmin(api);
  const s = await firstKid(api);
  for (const as_ of [asAdmin, asTeacherPA]) {
    as_(api);
    const html = await draw(Card, api, { id: s.id });
    assert.match(html, /EMERGENCY CARD/);
    assert.match(html, new RegExp(s.firstName));
    assert.match(html, /Allergies and medical alerts/);
    assert.match(html, /Parents and guardians/);
    assert.match(html, /Authorised for pick-up/);
    assert.match(html, /href="tel:\+?\d+"/);
    assert.match(html, /Print \/ Save as PDF/);
    clean(html, 'card');
  }
});

test('emergency card: a parent, a driver and a teacher of another programme get "Not available", never a half page', async () => {
  const api = await mkApi();
  asAdmin(api);
  const s = await firstKid(api);
  for (const as_ of [asParent, asDriver, asOtherTeacher]) {
    as_(api);
    const html = await draw(Card, api, { id: s.id });
    assert.match(html, NA);
    assert.doesNotMatch(html, /EMERGENCY CARD|tel:/);
    const cls = await draw(Card, api, { programId: PA });
    assert.match(cls, NA);
    assert.doesNotMatch(cls, /EMERGENCY CARD|tel:/);
  }
});

test('emergency card: the class view has one card per active child; a hostile name is escaped everywhere', async () => {
  const api = await mkApi();
  asAdmin(api);
  const kids = (await api.people.students({ programId: PA })).filter((s) => s.status === 'active');
  const db = api.getDb();
  const s = db.students.find((x) => x.id === kids[0].id);
  s.firstName = EVIL;
  const g = db.guardians.find((x) => s.guardianIds.includes(x.id));
  g.firstName = EVIL;
  db.pickupContacts.push({ id: 'pkc-evil', studentId: s.id, name: EVIL, relation: EVIL, phone: '+91-90000-00999', status: 'active' });
  for (const as_ of [asAdmin, asTeacherPA]) {
    as_(api);
    const html = await draw(Card, api, { programId: PA });
    assert.equal(html.split('<article class="evr"').length - 1, kids.length);
    clean(html, 'class cards');
    assert.match(html, /&quot;&gt;&lt;img src=x/);
    assert.match(html, /href="tel:\+919000000999"/);
    const one = await draw(Card, api, { id: s.id });
    clean(one, 'one card');
  }
});

test('emergency card: linked from the child page (principal) and the class register', async () => {
  const api = await mkApi();
  asAdmin(api);
  const s = await firstKid(api);
  assert.match(await draw(People, api, { id: s.id }), new RegExp(`/print/emergency/${s.id}"`));
  asTeacherPA(api);
  const ctx = makeCtx(api, {}, { program: PA });
  await Attendance.render(ctx);
  assert.match(ctx.el.innerHTML, new RegExp(`/print/emergency-class/${PA}"`));
});

test('PTM prep sheet: principal and the programme teacher see observations, progress, attendance and health; hostile text is escaped', async () => {
  const api = await mkApi();
  asAdmin(api);
  const s = await firstKid(api);
  await api.observations.add({ studentId: s.id, date: '2026-09-30', area: 'math', text: EVIL });
  api.getDb().students.find((x) => x.id === s.id).firstName = EVIL;
  for (const as_ of [asAdmin, asTeacherPA]) {
    as_(api);
    const html = await draw(Prep, api, { id: s.id });
    assert.match(html, /PARENT-TEACHER MEETING: PREP SHEET/);
    assert.match(html, /Staff only/);
    assert.match(html, /Observations, /);
    assert.match(html, /Working on now and next/);
    assert.match(html, /Attendance, /);
    assert.match(html, /Working days/);
    assert.match(html, /Allergies and medical alerts/);
    assert.match(html, /Now: |Next: /);
    clean(html, 'prep');
  }
});

test('PTM prep sheet: a parent, a driver and a teacher of another programme get "Not available"', async () => {
  const api = await mkApi();
  asAdmin(api);
  const s = await firstKid(api);
  for (const as_ of [asParent, asDriver, asOtherTeacher]) {
    as_(api);
    const html = await draw(Prep, api, { id: s.id });
    assert.match(html, NA);
    assert.doesNotMatch(html, /PREP SHEET|Observations, /);
  }
});

test('api.learning.nextLessons: staff of the child only', async () => {
  const api = await mkApi();
  asAdmin(api);
  const s = await firstKid(api);
  assert.ok(Array.isArray((await api.learning.nextLessons(s.id)).areas));
  asTeacherPA(api);
  assert.ok((await api.learning.nextLessons(s.id)).areas.length > 0);
  for (const as_ of [asParent, asDriver, asOtherTeacher]) { as_(api); await assert.rejects(() => api.learning.nextLessons(s.id)); }
});

test('PTM screen: a booked slot offers the prep sheet to staff, not to parents', async () => {
  const api = await mkApi();
  asAdmin(api);
  const db = api.getDb();
  const ev = db.calendarEvents.find((e) => e.type === 'ptm' && e.title.startsWith('Parent-teacher meeting - Primary A (sample)'));
  const slot = db.ptmSlots.find((x) => x.eventId === ev.id && x.booking);
  assert.ok(slot, 'the seeded PTM has a booked Primary A time');
  for (const as_ of [asAdmin, asTeacherPA]) {
    as_(api);
    const html = await draw(Ptm, api, { id: ev.id });
    assert.match(html, new RegExp(`/print/ptm-prep/${slot.booking.studentId}"`));
    assert.match(html, />Prep sheet</);
  }
  asParent(api);
  assert.doesNotMatch(await draw(Ptm, api, { id: ev.id }), /ptm-prep/);
});
