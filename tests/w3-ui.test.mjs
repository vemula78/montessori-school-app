// Batch 3: termly report drafts from observations, the printable paper register, and the "please send" wording.
// Drawn without a DOM against the seeded demo api (helpers as tests/emergency-ptm.test.mjs; the clock pinned as
// tests/phase3-ui.test.mjs). Drafts use only record text and names, never overwrite typed text without a confirm and
// never save; the register shows the programme's working days only and refuses everyone but the principal and the
// programme's teachers; staff read "Parent says they will send it", never "Received by the school" until they mark it (Phase 4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { createDemoPhotos, memoryPhotoStore } from '../src/api/demo-photos.js';
import { href } from '../src/ui/router.js';
import { reportDraft, listText, shortQuote, DRAFT_QUOTES } from '../src/domain/report-drafts.js';
import { todayISO } from '../src/domain/dates.js';

const NOW = new Date(2026, 9, 2, 10, 0, 0);
{
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const EVIL = '"><img src=x onerror=alert(1)><script>alert(2)</script>';
const PA = 'prog-primary-a', PB = 'prog-primary-b', TD = 'prog-toddler';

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
// a confirm dialog answers with `dialogAnswer` ('ok' or 'cancel'); `dialogs` counts how many were opened
let dialogAnswer = 'cancel', dialogs = 0;
globalThis.document = {
  createElement: () => {
    const d = fake();
    d.showModal = () => {
      dialogs++;
      const act = dialogAnswer === 'ok' ? '1' : '0';
      queueMicrotask(() => d.handlers.click?.[0]({ target: { closest: () => ({ hasAttribute: () => false, dataset: { act } }) } }));
    };
    return d;
  },
  body: { appendChild() {} }, head: { appendChild() {} },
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
const asTeacherOf = (pid) => (api) => as(api, (p) => p.role === 'teacher' && p.programIds.includes(pid));
const asTeacherNotOf = (pid) => (api) => as(api, (p) => p.role === 'teacher' && !p.programIds.includes(pid));
const asParent = (api) => as(api, (p) => p.role === 'parent');
const asDriver = (api) => as(api, (p) => p.role === 'driver');
function makeCtx(api, params = {}, query = {}) {
  const toasts = [];
  return { api, persona: api.session.current(), query, params, el: fake(), go() {}, setQuery() {}, href, toast: (m) => toasts.push(m), toasts, onChange() {}, cleanup() {}, rerender() {},
    get db() { return api.getDb(); } };
}
const Learning = await import('../src/ui/screens/learning.js');
const Register = await import('../src/ui/screens/register-print.js');
const Attendance = await import('../src/ui/screens/attendance.js');
const Diary = await import('../src/ui/screens/diary.js');
const draw = async (mod, api, params, query) => { const ctx = makeCtx(api, params, query); await mod.render(ctx); return ctx.el.innerHTML; };
const until = async (cond, ms = 2000) => { for (const end = Date.now() + ms; !cond() && Date.now() < end;) await new Promise((r) => setTimeout(r, 5)); };
const clean = (html, what) => {
  assert.ok(!html.includes('<img src=x'), `${what}: raw <img>`);
  assert.ok(!html.includes('<script>alert'), `${what}: raw <script>`);
};
const vivaanReport = (api) => api.getDb().reports.find((r) => r.status === 'draft' && api.getDb().students.find((s) => s.id === r.studentId)?.firstName === 'Vivaan');

// ---------------------------------------------------------------- 1. report drafts (domain)
test('reportDraft: wording from the records only; areas without records stay empty; at most 3 quotes, newest first', () => {
  const report = { fromDate: '2026-06-01', toDate: '2026-09-30', progress: [
    { name: 'Pouring water', area: 'practicalLife', status: 'introduced', date: '2026-07-01' },
    { name: 'Buttoning frame', area: 'practicalLife', status: 'practising', date: '2026-05-10' }, // practising since before the term: still true
    { name: 'Spooning beans', area: 'practicalLife', status: 'mastered', date: '2026-08-20' },
    { name: 'Old mastery', area: 'practicalLife', status: 'mastered', date: '2026-04-01' },     // mastered before the term: not "this term"
    { name: 'Pink tower', area: 'sensorial', status: 'introduced', date: '2026-10-05' },        // after the term: left out
  ] };
  const obs = [1, 2, 3, 4].map((i) => ({ id: `o${i}`, studentId: 'k', area: 'practicalLife', date: `2026-09-0${i}`, text: `Note ${i}`, createdAt: `2026-09-0${i}T10:00:00Z` }))
    .concat([{ id: 'ox', studentId: 'k', area: 'language', date: '2026-10-01', text: 'After the term', createdAt: '2026-10-01T10:00:00Z' },
      { id: 'oy', studentId: 'other', area: 'language', date: '2026-09-01', text: 'Another child', createdAt: '2026-09-01T10:00:00Z' }]);
  const { narratives: n, used } = reportDraft({ report, student: { id: 'k', firstName: 'Neel' }, observations: obs });
  assert.equal(n.practicalLife, 'This term Neel was introduced to Pouring water and is practising Buttoning frame. Neel also mastered Spooning beans. Observations: "Note 4" (04-Sep-2026); "Note 3" (03-Sep-2026); "Note 2" (02-Sep-2026).');
  assert.doesNotMatch(n.practicalLife, /Old mastery|Note 1/);
  for (const a of ['sensorial', 'language', 'math', 'culture']) assert.equal(n[a], '', `${a}: nothing recorded in the term, no draft`);
  assert.equal(n.overall, 'This term Neel was introduced to 1 new presentation, is practising 1 and mastered 1. This term\'s notes cover Practical life.');
  assert.deepEqual(used, { progress: 3, observations: DRAFT_QUOTES }, "only the lines the draft names");
  // nothing at all → every box empty (no invented text)
  const none = reportDraft({ report: { fromDate: '2026-06-01', toDate: '2026-09-30', progress: [] }, student: { id: 'k', firstName: 'Neel' }, observations: [] });
  assert.ok(Object.values(none.narratives).every((t) => t === ''));
  assert.equal(listText(['a', 'b', 'c']), 'a, b and c');
  const long = shortQuote('word '.repeat(80));
  assert.ok(long.length <= 201 && long.endsWith('…'));
});

// ---------------------------------------------------------------- 1. report drafts (api + editor)
test('api.learning.reportDraft: staff of the child, draft reports only; it writes nothing; hostile text comes back as plain text', async () => {
  const api = await mkApi();
  asTeacherOf(PB)(api);
  const r = vivaanReport(api);
  assert.ok(r, 'the seed has Vivaan\'s draft report');
  await api.observations.add({ studentId: r.studentId, date: '2026-09-29', area: 'math', text: EVIL }); // staff-only (never shared)
  const before = structuredClone(api.getDb().reports.find((x) => x.id === r.id));
  const auditBefore = api.getDb().auditLog?.length;
  const d = await api.learning.reportDraft(r.id);
  assert.match(d.narratives.math, /Vivaan/);
  assert.ok(d.narratives.math.includes(`"${EVIL}" (29-Sep-2026)`), 'the staff-only observation is quoted word for word');
  // every presentation name in the drafts comes from the report's own progress lines
  // (take out the report's presentation names and the child's name: only the template's own words may remain)
  const names = r.progress.map((p) => p.name).sort((a, b) => b.length - a.length);
  for (const k of ['practicalLife', 'sensorial', 'language', 'math', 'culture']) {
    let rest = d.narratives[k].split(' Observations: ')[0].replace(/^Observations: .*/, '');
    for (const nm of names) rest = rest.split(nm).join(' ');
    rest = rest.split('Vivaan').join(' ');
    assert.match(rest, /^(?:This term|was introduced to|is practising|also|mastered|and|[\s,.])*$/, `${k}: nothing but record names and template words`);
  }
  assert.deepEqual(api.getDb().reports.find((x) => x.id === r.id), before, 'drafting changes nothing');
  assert.equal(api.getDb().auditLog?.length, auditBefore);
  // who may ask
  for (const as_ of [asParent, asDriver, asTeacherOf(PA)]) { as_(api); await assert.rejects(() => api.learning.reportDraft(r.id)); }
  asAdmin(api);
  const pub = api.getDb().reports.find((x) => x.status === 'published');
  await assert.rejects(() => api.learning.reportDraft(pub.id), /Only a draft/);
  assert.ok((await api.learning.reportDraft(r.id)).narratives);
});

test('report editor: the draft button is on drafts only; empty boxes are filled, typed text is replaced only after a confirm, nothing is saved', async () => {
  const api = await mkApi();
  asTeacherOf(PB)(api);
  const r = vivaanReport(api);
  await api.observations.add({ studentId: r.studentId, date: '2026-09-29', area: 'math', text: EVIL });
  const ctx = makeCtx(api, {}, { tab: 'reports', program: PB, report: r.id });
  await Learning.render(ctx);
  const host = ctx.el.querySelector('#l-body');
  assert.match(host.innerHTML, /id="rp-draft">Draft from observations/);
  clean(host.innerHTML, 'editor');
  // a published report has no draft button
  asAdmin(api);
  const pub = api.getDb().reports.find((x) => x.status === 'published');
  const pctx = makeCtx(api, {}, { tab: 'reports', report: pub.id, program: api.getDb().students.find((s) => s.id === pub.studentId).programId });
  await Learning.render(pctx);
  assert.doesNotMatch(pctx.el.querySelector('#l-body').innerHTML, /rp-draft/);

  asTeacherOf(PB)(api);
  const draft = (await api.learning.reportDraft(r.id)).narratives;
  const box = (k) => host.querySelector(`[data-narr="${k}"]`);
  const revision = api.getDb().reports.find((x) => x.id === r.id).revision;
  const saved = structuredClone(api.getDb().reports.find((x) => x.id === r.id).narratives);
  // the teacher typed "overall" and "math"; the other boxes are empty on screen
  box('overall').value = 'My own words.';
  box('math').value = 'My maths note.';
  for (const k of ['practicalLife', 'sensorial', 'language', 'culture']) box(k).value = '';
  dialogAnswer = 'cancel'; dialogs = 0;
  const kept = await Learning.draftIntoEditor(ctx, host, r.id);
  assert.equal(dialogs, 1, 'typed text that differs from the draft asks first');
  assert.equal(box('overall').value, 'My own words.');
  assert.equal(box('math').value, 'My maths note.');
  for (const k of kept.filled) assert.equal(box(k).value, draft[k]);
  assert.ok(kept.filled.length > 0);
  assert.ok(kept.kept.includes('math'));
  // confirm: the typed boxes take the draft; the hostile quote stays plain text in a textarea value
  dialogAnswer = 'ok';
  const rep = await Learning.draftIntoEditor(ctx, host, r.id);
  assert.ok(rep.replaced.includes('math'));
  assert.ok(box('math').value.includes(EVIL));
  clean(host.innerHTML, 'editor after drafting');
  // never saved, never submitted
  const now = api.getDb().reports.find((x) => x.id === r.id);
  assert.equal(now.revision, revision);
  assert.equal(now.status, 'draft');
  assert.deepEqual(now.narratives, saved);
  // clicking the button runs the same path (and still asks before replacing)
  dialogs = 0; dialogAnswer = 'cancel';
  box('math').value = 'Typed again.';
  host.querySelector('#rp-draft').handlers.click[0]();
  await until(() => dialogs === 1 && ctx.toasts.length >= 1);
  await until(() => ctx.toasts.some((t) => /Draft added|Nothing to add/.test(t)));
  assert.equal(box('math').value, 'Typed again.');
});

test('draftPlan: empty boxes are filled, equal text is left alone, different text is a conflict', () => {
  assert.deepEqual(Learning.draftPlan({ overall: '', math: 'x', language: 'same' }, { overall: 'a', math: 'b', language: 'same', culture: '' }), { fill: ['overall'], conflicts: ['math'] });
});

// ---------------------------------------------------------------- 2. printable register
test('blank register: the programme\'s working days only (weekly offs and holidays out, a working Saturday in)', async () => {
  const api = await mkApi();
  asAdmin(api);
  await api.calendar.create({ academicYearId: api.getDb().school.currentAcademicYearId, type: 'holiday', title: 'Closure (test)', startDate: '2026-11-10', endDate: '2026-11-10', programIds: [PA], description: '' });
  const html = await draw(Register, api, { programId: PA }, { kind: 'month', month: '2026-11' });
  assert.match(html, /ATTENDANCE REGISTER/);
  assert.match(html, /November 2026/);
  assert.match(html, /data-date="2026-11-07"/, 'the working Saturday is in');
  assert.match(html, /data-date="2026-11-09"/);
  for (const off of ['2026-11-08', '2026-11-10', '2026-11-14', '2026-11-15']) assert.doesNotMatch(html, new RegExp(`data-date="${off}"`), `${off} is not a working day`);
  const days = [...html.matchAll(/data-date="(\d{4}-\d{2}-\d{2})"/g)].map((m) => m[1]);
  for (const d of days) assert.equal(await api.calendar.isWorkingDay(d, PA), true);
  assert.match(html, new RegExp(`${days.length} working days`));
  const kids = (await api.people.students({ programId: PA })).filter((s) => s.status === 'active');
  for (const s of kids) assert.ok(html.includes(s.firstName), 'every active child is listed');
  assert.equal((html.match(/class="reg-box"/g) || []).length, kids.length * days.length, 'one empty box per child and day');
  // a holiday of one programme only: the toddler training day is out for the toddlers and in for Primary A
  assert.doesNotMatch(await draw(Register, api, { programId: TD }, { kind: 'month', month: '2026-10' }), /data-date="2026-10-13"/);
  assert.match(await draw(Register, api, { programId: PA }, { kind: 'month', month: '2026-10' }), /data-date="2026-10-13"/);
});

test('today\'s list and who may print: principal and the programme teacher; never a parent, a driver or another programme\'s teacher; names escaped', async () => {
  const api = await mkApi();
  asAdmin(api);
  const s = (await api.people.students({ programId: PA })).find((x) => x.status === 'active');
  api.getDb().students.find((x) => x.id === s.id).firstName = EVIL;
  for (const as_ of [asAdmin, asTeacherOf(PA)]) {
    as_(api);
    const html = await draw(Register, api, { programId: PA }, { kind: 'today' });
    assert.match(html, /<th>Arrival time<\/th><th>Departure time<\/th><th>Collected by<\/th>/);
    assert.match(html, /02-Oct-2026/);
    clean(html, 'today list');
    clean(await draw(Register, api, { programId: PA }, { kind: 'month', month: '2026-10' }), 'month');
  }
  for (const as_ of [asParent, asDriver, asTeacherNotOf(PA)]) {
    as_(api);
    for (const kind of ['month', 'today']) {
      const html = await draw(Register, api, { programId: PA }, { kind, month: '2026-10' });
      assert.match(html, /Not available/);
      assert.doesNotMatch(html, /reg-box/);
    }
  }
  // the attendance screen links to both
  asTeacherOf(PA)(api);
  const att = await draw(Attendance, api, {}, { program: PA, date: '2026-10-01' });
  assert.match(att, /#\/print\/register\/prog-primary-a\?kind=month&amp;month=2026-10"[^>]*>Print blank register/);
  assert.match(att, /#\/print\/register\/prog-primary-a\?kind=today">Print today/);
});

// ---------------------------------------------------------------- 3. please send
test('please send: staff read "Parent says they will send it" in the class list, never "Received by the school" until they mark it; the parent reads "You said you will send it"', async () => {
  const api = await mkApi();
  asTeacherOf(PA)(api);
  const date = todayISO();
  const s = (await api.people.students({ programId: PA })).find((x) => x.status === 'active');
  await api.diary.add({ studentId: s.id, date, type: 'needs', data: { items: ['spareClothes'], note: '' } });
  let html = await draw(Diary, api, {}, { program: PA, date });
  assert.match(html, /Please send: requests of the last 7 days/);
  assert.match(html, /Parent has not answered yet/);
  const need = (await api.diary.forStudentDate(s.id, date)).find((e) => e.type === 'needs');
  // the child's parent answers
  const parent = api.session.personas().find((p) => p.role === 'parent' && p.studentIds.includes(s.id));
  api.session.set(parent.id);
  await api.diary.acknowledge(need.id);
  const ph = await draw(Diary, api, {}, { student: s.id, date });
  assert.match(ph, /You said you will send it/);
  assert.doesNotMatch(ph, /received/i);
  // the teacher, on another day of the week, still sees the open request with the parent's words
  asTeacherOf(PA)(api);
  html = await draw(Diary, api, {}, { program: PA, date });
  assert.match(html, /id="d-send"/);
  assert.match(html, /Parent says they will send it/);
  // Phase 4: the parent's answer is still never shown as receipt: this request shows the staff "Received" button (shown
  // only while nobody has marked it), not "Received by the school" (the seed's own received request is another entry)
  assert.match(html, new RegExp(`data-received="${need.id}"`));
  assert.doesNotMatch(html, /Family will send it/);
});
