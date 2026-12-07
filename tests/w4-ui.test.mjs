// Phase 4 (no schema): the principal's analytics, identity cards and letters. Drawn without a DOM against the seeded
// demo api (helpers as tests/w3-ui.test.mjs; the clock pinned). The analytics figures are checked against a second
// path: the fee totals against duesSummary and outstandingReport, attendance against attendanceSummary per child,
// staff leave against approvedLeave, observations against the stored rows. Roles: teacher, parent and driver are
// refused; the accountant gets the fee section only. Cards carry no photo and only the school details that are stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { createDemoPhotos, memoryPhotoStore } from '../src/api/demo-photos.js';
import { href } from '../src/ui/router.js';
import { yearMonths, bp } from '../src/domain/analytics.js';
import { daysInMonth } from '../src/domain/dates.js';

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
globalThis.document = { createElement: () => fake(), body: { appendChild() {} }, head: { appendChild() {} }, getElementById: () => null, addEventListener() {}, visibilityState: 'visible' };

async function mkApi() {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => NOW, photos: createDemoPhotos(async () => memoryPhotoStore()) });
  await api.ready();
  return api;
}
const as = (api, f) => api.session.set(api.session.personas().find(f).id);
const asAdmin = (api) => as(api, (p) => p.role === 'admin');
const asAccountant = (api) => as(api, (p) => p.role === 'accountant');
const asTeacher = (api) => as(api, (p) => p.role === 'teacher');
const asParent = (api) => as(api, (p) => p.role === 'parent');
const asDriver = (api) => as(api, (p) => p.role === 'driver');
function makeCtx(api, params = {}, query = {}) {
  return { api, persona: api.session.current(), query, params, el: fake(), go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {}, get db() { return api.getDb(); } };
}
const Analytics = await import('../src/ui/screens/analytics.js');
const IdCards = await import('../src/ui/screens/id-cards.js');
const Letters = await import('../src/ui/screens/letters.js');
const draw = async (mod, api, params, query) => { const ctx = makeCtx(api, params, query); await mod.render(ctx); return ctx.el.innerHTML; };
const clean = (html, what) => {
  assert.ok(!html.includes('<img src=x'), `${what}: raw <img>`);
  assert.ok(!html.includes('<script>alert'), `${what}: raw <script>`);
};
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------- analytics: second-path reconciliation
test('analytics fees: totals equal the dues summary and the outstanding report; months add up; ageing bands split the dues ageing', async () => {
  const api = await mkApi(); await asAdmin(api);
  const a = await api.analytics.dashboard();
  const dues = await api.fees.duesSummary({ asOfDate: TODAY });
  const out = await api.fees.outstandingReport({});
  assert.ok(a.fees.totals.invoicedPaise > 0 && a.fees.totals.receivedPaise > 0, 'the seed has invoices and payments');
  assert.equal(a.fees.totals.invoicedPaise, dues.totals.invoicedPaise - dues.totals.concessionPaise, 'invoiced after concessions = dues summary');
  assert.equal(a.fees.totals.balancePaise, dues.totals.balancePaise, 'balance = dues summary');
  assert.equal(a.fees.totals.balancePaise, out.totals.balancePaise, 'balance = outstanding report');
  assert.equal(a.fees.totals.receivedPaise, out.totals.externalReceivedPaise, 'received = money in, as the outstanding report');
  assert.equal(sum(a.fees.months.map((m) => m.invoicedPaise)), a.fees.totals.invoicedPaise);
  assert.equal(sum(a.fees.months.map((m) => m.receivedPaise)), a.fees.totals.receivedPaise);
  for (const m of a.fees.months) assert.ok(Number.isInteger(m.invoicedPaise) && Number.isInteger(m.receivedPaise), 'integer paise');
  const g = a.fees.ageing, dg = dues.ageing;
  assert.equal(g.notDue.balancePaise, dg.notDue.balancePaise);
  assert.equal(g.d0to30.balancePaise, dg.days0to30.balancePaise);
  assert.equal(g.d31to60.balancePaise, dg.days31to60.balancePaise);
  assert.equal(g.d61to90.balancePaise + g.over90.balancePaise, dg.over60.balancePaise);
  assert.equal(g.d61to90.invoices + g.over90.invoices, dg.over60.invoices);
  assert.equal(sum(Object.values(g).map((b) => b.balancePaise)), a.fees.totals.openPaise);
});

test('analytics attendance: every programme-month equals the sum of attendanceSummary over its children; the below-75% list agrees', async () => {
  const api = await mkApi(); await asAdmin(api);
  const a = await api.analytics.dashboard();
  const ay = api.getDb().academicYears.find((y) => y.id === a.academicYearId);
  assert.deepEqual(a.months, yearMonths(ay));
  let checked = 0;
  for (const p of a.attendance.byProgram) {
    const kids = (await api.people.students({ programId: p.programId })).filter((s) => s.status === 'active');
    assert.equal(p.children, kids.length);
    for (const m of p.months) {
      const from = `${m.month}-01` < ay.startDate ? ay.startDate : `${m.month}-01`;
      const end = `${m.month}-${String(daysInMonth(+m.month.slice(0, 4), +m.month.slice(5, 7))).padStart(2, '0')}`;
      const to = end > TODAY ? TODAY : end;
      if (from > to) { assert.equal(m.workingDays, 0); continue; }
      const sums = await Promise.all(kids.map((s) => api.attendance.summary(s.id, from, to)));
      for (const k of ['workingDays', 'present', 'late', 'absent', 'leave', 'unmarked']) assert.equal(m[k], sum(sums.map((x) => x[k])), `${p.programName} ${m.month} ${k}`);
      assert.equal(m.presentBp, bp(m.present + m.late, m.present + m.late + m.absent + m.leave));
      checked++;
    }
  }
  assert.ok(checked >= 3, 'some months with data were compared');
  const t = a.attendance.term;
  for (const s of a.attendance.below) {
    const x = await api.attendance.summary(s.studentId, t.from, t.to);
    assert.equal(s.presentBp, bp(x.present + x.late, x.present + x.late + x.absent + x.leave));
    assert.ok(s.presentBp < 7500);
  }
});

test('analytics staff, learning and enrolment: leave days equal the approved leave, observations equal the stored rows, leavers have a leaving date', async () => {
  const api = await mkApi(); await asAdmin(api);
  const a = await api.analytics.dashboard();
  const db = api.getDb();
  const approved = (await api.hr.approvedLeave({})).filter((r) => db.staffLeaveRequests.find((x) => x.id === r.id).academicYearId === a.academicYearId);
  assert.equal(a.staff.leaveDaysTotal, sum(approved.map((r) => r.days)));
  assert.equal(sum(a.staff.leaveByMonth.map((m) => m.days)), a.staff.leaveDaysTotal, 'each leave day lands in one month');
  const obs = db.observations.filter((o) => o.date >= a.startDate && o.date <= a.endDate);
  assert.equal(a.learning.total, obs.length);
  assert.equal(sum(a.learning.byProgram.flatMap((p) => p.months.map((m) => m.count))), obs.length);
  assert.equal(a.enrolment.totalActive, db.students.filter((s) => s.status === 'active').length);
  assert.equal(sum(a.enrolment.byProgram.map((p) => p.active)), a.enrolment.totalActive);
  assert.ok(a.enrolment.leavers.every((s) => s.leftOn >= a.startDate && s.leftOn <= a.endDate));
  assert.equal(a.enrolment.joiners, null, 'no joining date is stored: never guessed');
  const html = await draw(Analytics, api, {}, {});
  for (const h of ['Enrolment', 'Attendance: % present by month', 'Fees: invoiced and received', 'Staff: approved leave days', 'Learning: observations recorded']) assert.ok(html.includes(h), h);
  assert.ok(html.includes('<svg') && html.includes('Show as a table'), 'charts with a table fallback');
  assert.ok(html.includes('aria-hidden="true"'), 'the SVG is hidden from screen readers; the table carries the figures');
  assert.ok(!/#[0-9A-Fa-f]{6}/.test(html), 'colours come from app.css tokens, never a hex value');
});

// ---------------------------------------------------------------- analytics: roles
test('analytics: teacher, parent and driver are refused; the accountant gets the fee section only', async () => {
  const api = await mkApi();
  for (const who of [asTeacher, asParent, asDriver]) {
    await who(api);
    await assert.rejects(() => api.analytics.dashboard(), (e) => e.code === 'NOT_ALLOWED');
    assert.ok((await draw(Analytics, api, {}, {})).includes('Not available'));
  }
  await asAccountant(api);
  const a = await api.analytics.dashboard();
  assert.ok(a.fees);
  for (const k of ['enrolment', 'attendance', 'staff', 'learning']) assert.equal(a[k], null, `${k} withheld from the accountant`);
  const html = await draw(Analytics, api, {}, {});
  assert.ok(html.includes('Fees: invoiced and received'));
  for (const h of ['Enrolment', 'Attendance: % present', 'Staff: approved leave', 'Learning: observations']) assert.ok(!html.includes(h), `${h} not shown to the accountant`);
});

// ---------------------------------------------------------------- hostile names
test('analytics, ID cards and letters escape hostile names (child, class, staff, school)', async () => {
  const api = await mkApi(); await asAdmin(api);
  const db = api.getDb();
  const kid = db.students.find((s) => s.status === 'active');
  const left = db.students.find((s) => s.status === 'left' && s.leftOn);
  kid.firstName = EVIL; left.firstName = EVIL; kid.admissionNo = EVIL;
  db.programs.find((p) => p.id === kid.programId).name = EVIL;
  db.staff.find((s) => s.role === 'teacher').firstName = EVIL;
  db.school.name = EVIL;
  db.school.reportFooter = { ...db.school.reportFooter, address: EVIL };
  clean(await draw(Analytics, api, {}, {}), 'analytics');
  clean(await draw(IdCards, api, { id: kid.id }), 'child card');
  clean(await draw(IdCards, api, { programId: kid.programId }), 'class cards');
  clean(await draw(IdCards, api, { staffId: 'all' }), 'staff cards');
  clean(await draw(Letters, api, { kind: 'bonafide', id: kid.id }), 'bonafide');
  clean(await draw(Letters, api, { kind: 'leaving', id: left.id }), 'leaving');
});

// ---------------------------------------------------------------- ID cards
test('ID cards: no photo, eight to a sheet, school details only from the settings (left out when unset), principal only', async () => {
  const api = await mkApi(); await asAdmin(api);
  const db = api.getDb();
  const kid = db.students.find((s) => s.status === 'active');
  db.school.name = 'Zed Test School';
  db.school.reportFooter = { address: '12 Test Lane', phones: ['+91-90000-00999'], email: '', website: '' };
  let html = await draw(IdCards, api, { id: kid.id });
  assert.ok(!/<img/i.test(html), 'no image on a card');
  assert.ok(html.includes('No photo on the card'), 'the screen says why');
  for (const x of ['Zed Test School', '12 Test Lane', '+91-90000-00999', kid.admissionNo, db.programs.find((p) => p.id === kid.programId).name]) assert.ok(html.includes(x), x);
  assert.ok(!html.includes('Blood group'), 'no blood group is stored, so none is shown');
  const ay = db.academicYears.find((y) => y.id === db.school.currentAcademicYearId);
  assert.ok(html.includes(ay.label), 'the academic year');
  // settings cleared: nothing invented in their place
  const seedSchool = buildSeed(NOW).school;
  db.school.reportFooter = null; db.school.address = ''; db.school.phone = '';
  html = await draw(IdCards, api, { id: kid.id });
  for (const x of [seedSchool.address, ...(seedSchool.reportFooter?.phones || []), seedSchool.phone].filter(Boolean)) assert.ok(!html.includes(x), `no hard-coded ${x}`);
  assert.ok(html.includes('not set'), 'the principal is told to set them');
  // a class: one card per attending child, sheets of eight
  const kids = db.students.filter((s) => s.status === 'active' && s.programId === kid.programId);
  html = await draw(IdCards, api, { programId: kid.programId });
  assert.equal((html.match(/class="idcard"/g) || []).length, kids.length);
  assert.equal((html.match(/class="idsheet"/g) || []).length, Math.ceil(kids.length / 8));
  // staff: name, role, phone
  const st = db.staff.find((s) => s.role === 'driver');
  html = await draw(IdCards, api, { staffId: st.id });
  assert.ok(html.includes('Driver') && html.includes(st.phone) && html.includes('Staff identity card'));
  for (const who of [asTeacher, asAccountant, asParent, asDriver]) {
    await who(api);
    assert.ok((await draw(IdCards, api, { id: kid.id })).includes('Not available'));
    assert.ok((await draw(IdCards, api, { staffId: 'all' })).includes('Not available'));
  }
});

// ---------------------------------------------------------------- letters
test('letters: bonafide for an attending child; leaving certificate only with a leaving date; derived reference; principal only', async () => {
  const api = await mkApi(); await asAdmin(api);
  const db = api.getDb();
  const kid = db.students.find((s) => s.status === 'active');
  const left = db.students.find((s) => s.status === 'left' && s.leftOn);
  const ay = db.academicYears.find((y) => y.id === db.school.currentAcademicYearId);
  let html = await draw(Letters, api, { kind: 'bonafide', id: kid.id });
  assert.ok(html.includes('Bonafide Certificate') && html.includes(ay.label) && html.includes(db.programs.find((p) => p.id === kid.programId).name));
  assert.ok(html.includes(`BON/${ay.label.replace(/[^A-Za-z0-9-]/g, '')}/${kid.admissionNo.replace(/[^A-Za-z0-9-]/g, '')}/20261002`), 'reference from type, year, admission number and date');
  assert.ok(!html.includes('src="http'), 'no URL put in the DOM for a signature');
  assert.ok((await draw(Letters, api, { kind: 'leaving', id: kid.id })).includes('No leaving certificate'), 'an attending child gets none');
  assert.ok((await draw(Letters, api, { kind: 'bonafide', id: left.id })).includes('No bonafide certificate'), 'a child who left gets no bonafide');
  html = await draw(Letters, api, { kind: 'leaving', id: left.id });
  assert.ok(html.includes('Leaving Certificate') && html.includes('Not recorded'), 'joining date not stored: not guessed');
  assert.ok(html.includes('LC/'));
  const noDate = db.students.find((s) => s.status === 'active' && s.id !== kid.id);
  noDate.status = 'left'; noDate.leftOn = null;
  assert.ok((await draw(Letters, api, { kind: 'leaving', id: noDate.id })).includes('no leaving date is recorded'), 'left without a date: refused');
  for (const who of [asTeacher, asAccountant, asParent, asDriver]) {
    await who(api);
    assert.ok((await draw(Letters, api, { kind: 'bonafide', id: kid.id })).includes('Not available'));
  }
});
