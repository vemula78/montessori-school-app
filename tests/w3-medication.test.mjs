// Medication authorisation and administration log: the rules through the api (who may authorise, record and read),
// the today view's counts, and the Medication screen for the parent, the teacher and the principal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { todayISO, addDays } from '../src/domain/dates.js';
import { href } from '../src/ui/router.js';

// The clock is pinned the way tests/phase3-ui.test.mjs pins it: `new Date()` and Date.now() are shifted so that the
// screens' todayISO() is Friday 02-Oct-2026, and each api gets its own clock starting there (a test can move it on).
const NOW = new Date(2026, 9, 2, 10, 0, 0);
{
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const TODAY = todayISO(NOW);
const ADMIN = 'persona-stf-principal', TEACHER = 'persona-stf-teacher-pa', TEACHER_PB = 'persona-stf-teacher-pb';
const ACCOUNTANT = 'persona-stf-accountant', DRIVER = 'persona-stf-driver-1';
const PARENT = 'persona-grd-01', OTHER_PARENT = 'persona-grd-02'; // grd-01: stu-01 (Primary A), stu-02 (Primary B); grd-02: stu-03, stu-04
const KID = 'stu-01', OTHER_KID = 'stu-03';
const EVIL = '"><img src=x onerror=alert(1)>';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const SCREEN = 'src/ui/screens/medication.js';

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

/** A fresh demo api on its own clock; `api.setNow(date)` moves that clock. */
async function mkApi() {
  let now = NOW;
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => now });
  await api.ready();
  api.setNow = (d) => { now = d; };
  return api;
}
async function draw(api, who, mod, query = {}) {
  api.session.set(who);
  const ctx = { api, persona: api.session.current(), query, params: {}, el: fake(), get db() { return api.getDb(); },
    go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {} };
  await mod.render(ctx);
  return ctx.el.innerHTML;
}
async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 10));
  }
}
const as = (api, who) => { api.session.set(who); return api.medication; };
const base = (over = {}) => ({ studentId: KID, medicine: 'Test syrup (sample)', dose: '5 ml', route: 'mouth', times: ['09:30', '13:00'], fromDate: TODAY, toDate: addDays(TODAY, 4), storage: 'In the fridge', declared: true, ...over });
const refused = (code) => (e) => { assert.equal(e.code, code, `${e.code}: ${e.message}`); assert.match(e.message, /\S/); return true; };
const hidden = (e) => { assert.ok(e.code === 'NOT_ALLOWED' || e.code === 'NOT_FOUND', `${e.code}: ${e.message}`); return true; };

const Medication = await import('../src/ui/screens/medication.js');

// ---------------------------------------------------------------- authorise and stop
test('authorise: a parent authorises a medicine at set times for their own child; it is current from today', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  assert.match(a.id, /^med-/);
  assert.equal(a.studentId, KID);
  assert.equal(a.guardianId, 'grd-01');
  assert.equal(a.status, 'active');
  assert.deepEqual(a.schedule, { kind: 'times', times: ['09:30', '13:00'] });
  const kid = await api.medication.forChild(KID);
  const row = kid.authorisations.find((x) => x.id === a.id);
  assert.equal(row.state, 'current');
  assert.equal(row.routeLabel, 'By mouth');
  assert.match(row.scheduleText, /09:30/);
  assert.equal(kid.canAuthorise, true);
});

test('authorise: the declaration is required, exactly true', async () => {
  const api = await mkApi();
  const m = as(api, PARENT);
  const before = (await m.forChild(KID)).authorisations.length;
  for (const declared of [false, undefined, 'true', 1]) await assert.rejects(() => m.authorise(base({ declared })), refused('VALIDATION'), String(declared));
  assert.equal((await m.forChild(KID)).authorisations.length, before, 'nothing was written by a refused call');
});

test('authorise: medicine, dose, route and storage are checked', async () => {
  const api = await mkApi();
  const m = as(api, PARENT);
  for (const over of [{ medicine: 'A' }, { medicine: 'x'.repeat(81) }, { dose: '' }, { dose: 'x'.repeat(81) }, { route: 'injection' }, { storage: 'x'.repeat(121) }]) {
    await assert.rejects(() => m.authorise(base(over)), refused('VALIDATION'), JSON.stringify(over).slice(0, 40));
  }
});

test('authorise: dates must start today or later, end on or after the first day, and span at most 92 days', async () => {
  const api = await mkApi();
  const m = as(api, PARENT);
  assert.deepEqual(await m.limits(), { maxDays: 92, maxTimes: 6 });
  await assert.rejects(() => m.authorise(base({ fromDate: addDays(TODAY, -1) })), refused('VALIDATION'), 'starts in the past');
  await assert.rejects(() => m.authorise(base({ fromDate: addDays(TODAY, 3), toDate: addDays(TODAY, 2) })), refused('VALIDATION'), 'ends before it starts');
  await assert.rejects(() => m.authorise(base({ toDate: addDays(TODAY, 120) })), refused('VALIDATION'), 'longer than the limit');
  await assert.rejects(() => m.authorise(base({ fromDate: 'tomorrow' })), refused('VALIDATION'), 'not a date');
  const ok = await m.authorise(base({ fromDate: addDays(TODAY, 1), toDate: addDays(TODAY, 60) }));
  assert.equal((await m.forChild(KID)).authorisations.find((x) => x.id === ok.id).state, 'upcoming');
});

test('authorise: either one to six distinct times, or when needed with a reason', async () => {
  const api = await mkApi();
  const m = as(api, PARENT);
  await assert.rejects(() => m.authorise(base({ times: [] })), refused('VALIDATION'), 'no times');
  await assert.rejects(() => m.authorise(base({ times: ['09:00', '09:00'] })), refused('VALIDATION'), 'the same time twice');
  await assert.rejects(() => m.authorise(base({ times: ['25:00'] })), refused('VALIDATION'), 'not a time');
  await assert.rejects(() => m.authorise(base({ times: ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00'] })), refused('VALIDATION'), 'seven times');
  await assert.rejects(() => m.authorise(base({ times: undefined, asNeeded: true, asNeededReason: '' })), refused('VALIDATION'), 'when needed without a reason');
  const a = await m.authorise(base({ times: undefined, route: 'inhaler', asNeeded: true, asNeededReason: 'Wheezing after running' }));
  assert.deepEqual(a.schedule, { kind: 'asNeeded', reason: 'Wheezing after running' });
});

test('stop: only the family stops it, once; staff cannot', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  await assert.rejects(() => as(api, OTHER_PARENT).stop(a.id), hidden, 'another family');
  await assert.rejects(() => as(api, TEACHER).stop(a.id), refused('NOT_ALLOWED'));
  await assert.rejects(() => as(api, ADMIN).stop(a.id), refused('NOT_ALLOWED'));
  await as(api, PARENT).stop(a.id);
  const row = (await api.medication.forChild(KID)).authorisations.find((x) => x.id === a.id);
  assert.equal(row.state, 'stopped');
  assert.equal(row.stoppedBy, 'grd-01');
  await assert.rejects(() => api.medication.stop(a.id), refused('VALIDATION'), 'already stopped');
});

// ---------------------------------------------------------------- recording doses
test('recordDose: the teacher records a scheduled slot as given; the dose defaults to the authorised one and is dated today', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  const d = await as(api, TEACHER).recordDose({ authId: a.id, outcome: 'given', slot: '09:30', witnessId: 'stf-principal', note: 'After snack' });
  assert.match(d.id, /^mdd-/);
  assert.equal(d.date, TODAY);
  assert.equal(d.slot, '09:30');
  assert.equal(d.dose, '5 ml');
  assert.equal(d.givenBy, 'stf-teacher-pa');
  assert.equal(d.witnessId, 'stf-principal');
  assert.match(d.time, /^\d\d:\d\d$/);
  const log = (await as(api, PARENT).forChild(KID)).doses.find((x) => x.id === d.id);
  assert.equal(log.medicine, 'Test syrup (sample)');
  assert.match(log.givenByName, /\S/);
  assert.match(log.witnessName, /\S/);
  assert.equal(log.note, 'After snack');
});

test('recordDose: a slot recorded twice, or a time that is not one of its slots, is refused', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  const m = as(api, TEACHER);
  await m.recordDose({ authId: a.id, outcome: 'given', slot: '09:30' });
  await assert.rejects(() => m.recordDose({ authId: a.id, outcome: 'given', slot: '09:30' }), refused('VALIDATION'), 'twice');
  await assert.rejects(() => as(api, ADMIN).recordDose({ authId: a.id, outcome: 'notGiven', reason: 'absent', slot: '09:30' }), refused('VALIDATION'), 'twice, by someone else');
  await assert.rejects(() => as(api, TEACHER).recordDose({ authId: a.id, outcome: 'given', slot: '11:11' }), refused('VALIDATION'), 'not a slot');
  assert.equal((await api.medication.forChild(KID)).doses.filter((x) => x.authId === a.id).length, 1);
});

test('recordDose: not given needs a reason from the list', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  const m = as(api, TEACHER);
  assert.deepEqual((await m.notGivenReasons()).map((r) => r.key), ['refused', 'absent', 'outOfStock', 'other']);
  await assert.rejects(() => m.recordDose({ authId: a.id, outcome: 'notGiven', slot: '09:30' }), refused('VALIDATION'), 'no reason');
  await assert.rejects(() => m.recordDose({ authId: a.id, outcome: 'notGiven', slot: '09:30', reason: 'forgot' }), refused('VALIDATION'), 'not on the list');
  const d = await m.recordDose({ authId: a.id, outcome: 'notGiven', slot: '09:30', reason: 'refused' });
  assert.equal(d.outcome, 'notGiven');
  assert.equal(d.reason, 'refused');
  assert.match((await api.medication.forChild(KID)).doses.find((x) => x.id === d.id).reasonLabel, /\S/);
});

test('recordDose: the witness cannot be the person giving it, and must be active staff', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  const m = as(api, TEACHER);
  await assert.rejects(() => m.recordDose({ authId: a.id, outcome: 'given', slot: '09:30', witnessId: 'stf-teacher-pa' }), refused('VALIDATION'), 'own witness');
  await assert.rejects(() => m.recordDose({ authId: a.id, outcome: 'given', slot: '09:30', witnessId: 'stf-nobody' }), refused('VALIDATION'), 'unknown witness');
  const choices = await m.staffChoices();
  assert.ok(choices.length > 0);
  assert.ok(!choices.some((s) => s.id === 'stf-teacher-pa'), 'the viewer is not offered as their own witness');
});

test('recordDose: refused outside an active authorisation (before the first day, after the last day, stopped)', async () => {
  const api = await mkApi();
  const p = as(api, PARENT);
  const later = await p.authorise(base({ medicine: 'Starts tomorrow (sample)', fromDate: addDays(TODAY, 1), toDate: addDays(TODAY, 3) }));
  const short = await p.authorise(base({ medicine: 'Today only (sample)', toDate: TODAY }));
  const stopped = await p.authorise(base({ medicine: 'Stopped one (sample)' }));
  await p.stop(stopped.id);
  const m = as(api, TEACHER);
  await assert.rejects(() => m.recordDose({ authId: later.id, outcome: 'given', slot: '09:30' }), refused('VALIDATION'), 'before the first day');
  await assert.rejects(() => m.recordDose({ authId: stopped.id, outcome: 'given', slot: '09:30' }), refused('VALIDATION'), 'stopped');
  api.setNow(new Date(NOW.getTime() + 2 * 86400000));
  await assert.rejects(() => m.recordDose({ authId: short.id, outcome: 'given', slot: '09:30' }), refused('VALIDATION'), 'after the last day');
  assert.equal((await m.forChild(KID)).authorisations.find((x) => x.id === short.id).state, 'ended');
  assert.equal((await m.forChild(KID)).doses.filter((x) => [later.id, short.id, stopped.id].includes(x.authId)).length, 0);
});

// ---------------------------------------------------------------- who sees what
test('a parent sees only their own children; another family\'s child is refused', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  const mine = await api.medication.myChildren();
  assert.deepEqual(mine.map((k) => k.studentId).sort(), ['stu-01', 'stu-02']);
  await assert.rejects(() => api.medication.forChild(OTHER_KID), hidden);
  await assert.rejects(() => api.medication.authorise(base({ studentId: OTHER_KID })), hidden);
  await assert.rejects(() => api.medication.today(), refused('NOT_ALLOWED'));
  await assert.rejects(() => api.medication.recordDose({ authId: a.id, outcome: 'given', slot: '09:30' }), refused('NOT_ALLOWED'));
  const theirs = await as(api, OTHER_PARENT).myChildren();
  assert.ok(theirs.every((k) => k.studentId !== KID));
  assert.ok(!JSON.stringify(theirs).includes(a.id));
  await assert.rejects(() => api.medication.forChild(KID), hidden);
});

test('a teacher of another programme is refused the child and does not see them in today()', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  const pb = as(api, TEACHER_PB);
  await assert.rejects(() => pb.forChild(KID), hidden);
  await assert.rejects(() => pb.recordDose({ authId: a.id, outcome: 'given', slot: '09:30' }), hidden);
  assert.ok(!(await pb.today()).rows.some((r) => r.studentId === KID || r.authId === a.id));
  assert.ok((await as(api, TEACHER).today()).rows.some((r) => r.authId === a.id), 'the child\'s own teacher sees it');
  await assert.rejects(() => as(api, TEACHER).authorise(base()), refused('NOT_ALLOWED'), 'staff never authorise');
});

test('the accountant and the driver are refused every call', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  for (const who of [ACCOUNTANT, DRIVER]) {
    const m = as(api, who);
    const calls = { forChild: () => m.forChild(KID), myChildren: () => m.myChildren(), today: () => m.today(), staffChoices: () => m.staffChoices(),
      authorise: () => m.authorise(base()), stop: () => m.stop(a.id), recordDose: () => m.recordDose({ authId: a.id, outcome: 'given', slot: '09:30' }) };
    for (const [name, fn] of Object.entries(calls)) await assert.rejects(fn, refused('NOT_ALLOWED'), `${who} ${name}`);
  }
});

// ---------------------------------------------------------------- today
const tally = (t) => {
  const slots = t.rows.flatMap((r) => r.slots);
  return { slots: slots.length, open: slots.filter((s) => !s.dose).length, done: slots.filter((s) => s.dose).length, extra: t.rows.reduce((n, r) => n + r.extra.length, 0) };
};

test('today: due + recorded slots add up to the slots, before and after each dose; the principal filters by programme', async () => {
  const api = await mkApi();
  const p = as(api, PARENT);
  const a = await p.authorise(base());
  const needed = await p.authorise(base({ medicine: 'Test inhaler (sample)', dose: '2 puffs', route: 'inhaler', times: undefined, asNeeded: true, asNeededReason: 'Wheezing' }));
  const m = as(api, TEACHER);
  const check = async () => {
    const t = await m.today();
    const n = tally(t);
    assert.equal(t.date, TODAY);
    assert.equal(t.due, n.open, 'due = slots not yet recorded');
    assert.equal(t.recorded, n.done + n.extra, 'recorded = dose rows today');
    assert.equal(n.open + n.done, n.slots);
    return t;
  };
  const t0 = await check();
  const row = t0.rows.find((r) => r.authId === a.id);
  assert.deepEqual(row.slots, [{ slot: '09:30', dose: null }, { slot: '13:00', dose: null }]);
  assert.equal(row.storage, 'In the fridge');
  assert.equal(t0.rows.find((r) => r.authId === needed.id).asNeeded, true);
  await m.recordDose({ authId: a.id, outcome: 'given', slot: '09:30' });
  const t1 = await check();
  assert.equal(t1.due, t0.due - 1);
  assert.equal(t1.recorded, t0.recorded + 1);
  await m.recordDose({ authId: needed.id, outcome: 'given', time: '10:05' });
  const t2 = await check();
  assert.equal(t2.due, t1.due, 'a when-needed dose fills no slot');
  assert.equal(t2.recorded, t1.recorded + 1);
  assert.equal(t2.rows.find((r) => r.authId === needed.id).extra.length, 1);
  // the principal: everything, or one programme
  const all = await as(api, ADMIN).today();
  const programId = all.rows.find((r) => r.authId === a.id).programId;
  const one = await api.medication.today({ programId });
  assert.ok(one.rows.length > 0 && one.rows.every((r) => r.programId === programId));
  const otherProg = api.getDb().programs.find((x) => x.id !== programId).id;
  assert.ok(!(await api.medication.today({ programId: otherProg })).rows.some((r) => r.authId === a.id));
});

// ---------------------------------------------------------------- the screen
test('screen, parent: the child\'s medicines with their state and a Stop button, the dose log, and no file input', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  const old = await api.medication.authorise(base({ medicine: 'Old drops (sample)', route: 'eye' }));
  await api.medication.stop(old.id);
  await as(api, TEACHER).recordDose({ authId: a.id, outcome: 'notGiven', slot: '09:30', reason: 'refused', note: 'Spat it out' });
  const html = await until(async () => { const h = await draw(api, PARENT, Medication); return h.includes('Spat it out') && h; });
  assert.match(html, /Medicines at school/);
  assert.match(html, /Test syrup \(sample\)/);
  assert.match(html, /Current/);
  assert.match(html, /Stopped/);
  assert.match(html, new RegExp(`data-stop="${a.id}"`));
  assert.ok(!html.includes(`data-stop="${old.id}"`), 'no Stop on a stopped one');
  assert.match(html, /Not given/);
  assert.match(html, /id="md-add"/);
  assert.match(html, /02-Oct-2026|02 Oct 2026/);
  assert.ok(!/type="file"|<img/i.test(html));
  assert.ok(!html.includes(OTHER_KID));
  // the sibling's tab shows the sibling only
  const sib = await draw(api, PARENT, Medication, { student: 'stu-02' });
  assert.ok(!sib.includes(`data-stop="${a.id}"`));
});

test('screen, parent: the authorise form has the declaration, up to six times, when-needed, and sends what was typed', async () => {
  const api = await mkApi();
  api.session.set(PARENT);
  const form = Medication.authoriseFieldsHtml(`Child ${EVIL}`, await api.medication.routes(), await api.medication.limits(), TODAY);
  assert.ok(!form.includes('<img src=x'));
  assert.match(form, /I ask the school to give this medicine to my child as written above/);
  assert.match(form, /original container with my child&#39;s name on it/);
  assert.equal(form.match(/type="time" name="times"/g).length, 6);
  assert.match(form, /name="declared"/);
  assert.match(form, /value="asNeeded"/);
  assert.match(form, /By mouth/);
  assert.match(form, /Inhaler/);
  assert.ok(!/type="file"/.test(form));
  const v = { medicine: ' Test syrup (sample) ', dose: '5 ml', route: 'mouth', schedule: 'times', times: ['09:30', '', '13:00', '', '', ''], fromDate: TODAY, toDate: TODAY, storage: '' };
  const unticked = Medication.authoriseArgs(v, KID);
  assert.equal(unticked.declared, false);
  await assert.rejects(() => api.medication.authorise(unticked), refused('VALIDATION'), 'the api refuses it without the tick');
  const ticked = Medication.authoriseArgs({ ...v, declared: '1' }, KID);
  assert.deepEqual(ticked.times, ['09:30', '13:00']);
  assert.equal(ticked.medicine, 'Test syrup (sample)');
  assert.equal((await api.medication.authorise(ticked)).status, 'active');
  const needed = Medication.authoriseArgs({ ...v, schedule: 'asNeeded', asNeededReason: 'Wheezing', times: '', declared: '1' }, KID);
  assert.equal(needed.asNeeded, true);
  assert.equal(needed.times, undefined);
  assert.equal((await api.medication.authorise(needed)).schedule.kind, 'asNeeded');
});

test('screen, teacher: today shows each child\'s slots as due or recorded, the storage note, a record button per slot and a link to the full log', async () => {
  const api = await mkApi();
  const p = as(api, PARENT);
  const a = await p.authorise(base());
  await p.authorise(base({ medicine: 'Test inhaler (sample)', dose: '2 puffs', route: 'inhaler', times: undefined, asNeeded: true, asNeededReason: 'Wheezing' }));
  let html = await draw(api, TEACHER, Medication);
  assert.match(html, /Medicines today/);
  assert.match(html, /Test syrup \(sample\)/);
  assert.match(html, /Storage: In the fridge/);
  assert.match(html, new RegExp(`data-rec="${a.id}" data-slot="09:30"`));
  assert.match(html, new RegExp(`data-rec="${a.id}" data-slot="13:00"`));
  assert.match(html, /Only when needed: Wheezing/);
  assert.match(html, /href="#\/medication\?studentId=stu-01"/);
  assert.match(html, /class="btn sm[^"]*"/);
  const t = await api.medication.today();
  assert.equal(html.match(/data-slot="/g).length, t.due, 'one record button per slot still due');
  assert.match(html, new RegExp(`${t.due} still to give`));
  await api.medication.recordDose({ authId: a.id, outcome: 'given', slot: '09:30', witnessId: 'stf-principal' });
  html = await until(async () => { const h = await draw(api, TEACHER, Medication); return !h.includes(`data-rec="${a.id}" data-slot="09:30"`) && h; });
  assert.match(html, /Given/);
  assert.match(html, /by you, witness /);
  assert.match(html, new RegExp(`data-rec="${a.id}" data-slot="13:00"`), 'the other slot is still due');
  // the other programme's teacher does not get the child
  const pb = await draw(api, TEACHER_PB, Medication);
  assert.ok(!pb.includes(a.id) && !pb.includes('Test syrup (sample)'));
  assert.match(await draw(api, TEACHER_PB, Medication, { studentId: KID }), /Child not found/);
});

test('screen, teacher: the record form prefills the authorised dose, offers a witness and the not-given reasons', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base({ dose: `5 ml ${EVIL}`, storage: EVIL }));
  const m = as(api, TEACHER);
  const row = (await m.today()).rows.find((r) => r.authId === a.id);
  const form = Medication.recordFieldsHtml(row, '09:30', await m.staffChoices(), await m.notGivenReasons());
  assert.ok(!form.includes('<img src=x'));
  assert.match(form, /name="dose" maxlength="80" value="5 ml &quot;&gt;&lt;img/);
  assert.match(form, /name="witnessId"/);
  assert.match(form, /No witness/);
  assert.match(form, /value="outOfStock"/);
  assert.ok(!/type="file"/.test(form));
  assert.deepEqual(Medication.doseArgs({ outcome: 'given', dose: ' 5 ml ', witnessId: '', note: '', time: '09:40' }, a.id, '09:30'), { authId: a.id, outcome: 'given', note: '', slot: '09:30', time: '09:40', dose: '5 ml' });
  const not = Medication.doseArgs({ outcome: 'notGiven', dose: '5 ml', witnessId: 'stf-principal', reason: 'absent', note: ' Home early ' }, a.id, null);
  assert.deepEqual(not, { authId: a.id, outcome: 'notGiven', note: 'Home early', reason: 'absent' });
  const d = await m.recordDose(Medication.doseArgs({ outcome: 'notGiven', reason: 'absent', note: 'Home early' }, a.id, '13:00'));
  assert.equal(d.reason, 'absent');
});

test('screen, principal: the programme filter, and a child\'s full log by ?studentId=', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  await as(api, ADMIN).recordDose({ authId: a.id, outcome: 'given', slot: '09:30', note: 'With water' });
  const programId = (await api.medication.today()).rows.find((r) => r.authId === a.id).programId;
  const otherProg = api.getDb().programs.find((x) => x.id !== programId).id;
  const all = await draw(api, ADMIN, Medication);
  assert.match(all, /id="md-prog"/);
  assert.match(all, /All programmes/);
  assert.match(all, /Test syrup \(sample\)/);
  assert.match(await draw(api, ADMIN, Medication, { programId }), /Test syrup \(sample\)/);
  assert.ok(!(await draw(api, ADMIN, Medication, { programId: otherProg })).includes('Test syrup (sample)'));
  const log = await draw(api, ADMIN, Medication, { studentId: KID });
  assert.match(log, /Doses recorded/);
  assert.match(log, /With water/);
  assert.match(log, /Authorised by the family/);
  assert.ok(!log.includes('data-stop='), 'staff never stop a medicine');
});

test('screen: empty states in plain words (no medicines today; a child with nothing authorised)', async () => {
  const stub = { medication: { today: async () => ({ date: TODAY, rows: [], due: 0, recorded: 0 }), staffChoices: async () => [], notGivenReasons: async () => [],
    myChildren: async () => [{ studentId: 'stu-x', studentName: 'Sample Child', canAuthorise: true, canRecord: false, authorisations: [], doses: [] }] } };
  const ctx = (role) => ({ api: stub, persona: { role, staffId: 'stf-x' }, query: {}, params: {}, el: fake(), db: { programs: [] }, go() {}, setQuery() {}, href, toast() {}, rerender() {} });
  const t = ctx('teacher');
  await Medication.render(t);
  assert.match(t.el.innerHTML, /No medicines to give today/);
  const p = ctx('parent');
  await Medication.render(p);
  assert.match(p.el.innerHTML, /No medicine has been authorised/);
  assert.match(p.el.innerHTML, /No doses recorded yet/);
  const none = ctx('parent');
  none.api = { medication: { myChildren: async () => [] } };
  await Medication.render(none);
  assert.match(none.el.innerHTML, /No children linked to this account/);
});

test('escaping: a medicine name, reason, storage note and dose note with markup never reach the page unescaped (parent, teacher, principal)', async () => {
  const api = await mkApi();
  const p = as(api, PARENT);
  const a = await p.authorise(base({ medicine: `Syrup ${EVIL}`, dose: `1 ${EVIL}`, storage: EVIL }));
  const b = await p.authorise(base({ medicine: `Puff ${EVIL}`, route: 'inhaler', times: undefined, asNeeded: true, asNeededReason: `Cough ${EVIL}` }));
  const m = as(api, TEACHER);
  await m.recordDose({ authId: a.id, outcome: 'given', slot: '09:30', note: `Note ${EVIL}` });
  await m.recordDose({ authId: b.id, outcome: 'notGiven', reason: 'other', note: EVIL });
  const pages = {
    parent: await until(async () => { const h = await draw(api, PARENT, Medication); return h.includes('Syrup') && h; }),
    teacher: await draw(api, TEACHER, Medication),
    teacherLog: await draw(api, TEACHER, Medication, { studentId: KID }),
    principal: await draw(api, ADMIN, Medication),
  };
  for (const [name, html] of Object.entries(pages)) {
    assert.match(html, /Syrup &quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/, `${name}: the name is shown, escaped`);
    assert.ok(!html.includes('<img'), `${name}: no injected element`);
    assert.ok(!/onerror=alert\(1\)>/.test(html), `${name}: no raw handler`);
  }
  assert.match(pages.teacher, /Note &quot;&gt;&lt;img/);
  assert.match(pages.parent, /Note &quot;&gt;&lt;img/);
});

test('no messaging-app link or wording, no photo or file, in the screen source or its pages', async () => {
  const api = await mkApi();
  const a = await as(api, PARENT).authorise(base());
  await as(api, TEACHER).recordDose({ authId: a.id, outcome: 'given', slot: '09:30' });
  const src = read(SCREEN);
  const pages = [src, await draw(api, PARENT, Medication), await draw(api, TEACHER, Medication), await draw(api, ADMIN, Medication, { studentId: KID }),
    Medication.authoriseFieldsHtml('Child', await as(api, PARENT).routes(), await api.medication.limits(), TODAY)];
  for (const s of pages) {
    assert.ok(!/wa\.me|whatsapp/i.test(s));
    assert.ok(!/type="file"|<img|capture=|createObjectURL|https?:\/\//i.test(s));
  }
});

test('UI source: the screen imports only the shared helpers and dates, never the network or the domain rules, and uses no colour literals', () => {
  const s = read(SCREEN);
  assert.ok(!/__APP_CONFIG__|remote\.js|supabase|fetch\(|localStorage|#[0-9a-fA-F]{3,8}\b/i.test(s));
  const imports = [...s.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.ok(imports.length > 0);
  for (const i of imports) assert.ok(/(^|\/)(components|dates)\.js$/.test(i), `imports ${i}`);
  assert.ok(!/\bimport\(/.test(s), 'no dynamic import');
  assert.match(s, /export async function render\(ctx\)/);
});

test('route and menu: Medication is for the principal, teachers and parents only', async () => {
  assert.match(read('src/ui/app.js'), /pattern: '\/medication', roles: \['admin', 'teacher', 'parent'\]/);
  const { navFor } = await import('../src/ui/shell.js');
  for (const r of ['admin', 'teacher', 'parent']) assert.ok(navFor(r).some((i) => i.path === '/medication'), r);
  for (const r of ['accountant', 'driver']) assert.ok(!navFor(r).some((i) => i.path === '/medication'), r);
});
