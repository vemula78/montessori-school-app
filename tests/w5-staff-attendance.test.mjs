// Phase 5, staff attendance and cover: the principal's marks and corrections (history kept), self check-in, approved
// leave as "on leave" and the correction note, the monthly sheet (counts that add up; the accountant counts only), who
// reads what, cover assignments (recorded and shown; no register access), the screens and their escaping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { RETENTION_COVERAGE } from '../src/domain/retention.js';
import { monthlySheet } from '../src/domain/staff-attendance.js';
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
const as = (api, who) => { api.session.set(who); return api.staffAttendance; };
const refused = (code) => (e) => { assert.equal(e.code, code, `${e.code}: ${e.message}`); return true; };
const FLOAT = 'stf-teacher-float';

test('marks: the principal marks a working day up to today; late needs the time; a day on approved leave needs a correction note to mark them at work', async () => {
  const api = await mkApi();
  const day = await as(api, ADMIN).day({});
  assert.equal(day.date, TODAY);
  const fl = day.rows.find((r) => r.staffId === FLOAT);
  assert.deepEqual([fl.status, fl.fromLeave], ['onLeave', true], 'approved leave pre-fills "on leave"');
  await assert.rejects(as(api, ADMIN).mark({ staffId: FLOAT, date: TODAY, status: 'present' }), refused('VALIDATION'));
  const c = await as(api, ADMIN).mark({ staffId: FLOAT, date: TODAY, status: 'present', note: 'Came in for the play rehearsal (test)' });
  assert.equal(c.status, 'present');
  for (const b of [{ date: addDays(TODAY, 1) }, { date: '2026-10-04' }, { status: 'late' }, { status: 'gone' }, { staffId: 'stf-nobody' }]) {
    await assert.rejects(as(api, ADMIN).mark({ staffId: 'stf-teacher-pb', date: TODAY, status: 'present', ...b }), (e) => ['VALIDATION', 'NOT_FOUND'].includes(e.code), JSON.stringify(b));
  }
  for (const who of [TEACHER, ACCOUNTANT, DRIVER, G02]) await assert.rejects(as(api, who).mark({ staffId: 'stf-teacher-pb', date: TODAY, status: 'present' }), refused('NOT_ALLOWED'), who);
});

test('self check-in: each staff member for today; the principal corrects it and the earlier mark is kept; not over the principal\'s mark', async () => {
  const api = await mkApi();
  const me = await as(api, TEACHER).mine({});
  assert.deepEqual([me.today.status, me.today.time, me.today.canCheckIn], ['present', '08:40', true], 'the seed\'s check-in');
  const late = await as(api, TEACHER_PB).checkIn({ late: true, time: '09:20' });
  assert.deepEqual([late.status, late.time, late.self], ['late', '09:20', true]);
  const fix = await as(api, ADMIN).mark({ staffId: 'stf-teacher-pb', date: TODAY, status: 'present', note: 'Was on time; the gate was locked (test)' });
  assert.equal(fix.history.length, 1);
  assert.deepEqual([fix.history[0].status, fix.history[0].self], ['late', true]);
  await assert.rejects(as(api, TEACHER_PB).checkIn({}), refused('VALIDATION'), 'the principal has marked today');
  api.session.set('persona-stf-teacher-float');
  await assert.rejects(api.staffAttendance.checkIn({}), refused('VALIDATION'), 'on approved leave today');
  await assert.rejects(as(api, G02).checkIn({}), refused('NOT_ALLOWED'));
  assert.ok(await as(api, DRIVER).checkIn({}));
});

test('monthly sheet: per staff member the counts add up to the working days; the principal sees each day, the accountant counts only; others refused', async () => {
  const db = buildSeed(NOW);
  const sh = monthlySheet(db, '2026-09', TODAY);
  assert.ok(sh.workingDays > 15);
  for (const r of sh.rows) assert.equal(r.present + r.halfDay + r.late + r.absent + r.onLeave + r.unmarked, sh.workingDays, r.name);
  assert.equal(sh.rows.find((r) => r.staffId === 'stf-driver-2').absent, 1);
  const oct = monthlySheet(db, '2026-10', TODAY);
  assert.equal(oct.to, TODAY, 'counted up to today');
  assert.equal(oct.rows.find((r) => r.staffId === 'stf-teacher-toddler').late, 1);
  const api = await mkApi();
  const p = await as(api, ADMIN).monthly({ month: '2026-09' });
  assert.ok(p.rows.every((r) => Array.isArray(r.days)));
  const a = await as(api, ACCOUNTANT).monthly({ month: '2026-09' });
  assert.ok(a.rows.every((r) => !('days' in r)), 'the accountant: counts only');
  for (const who of [TEACHER, DRIVER, G02]) await assert.rejects(as(api, who).monthly({}), refused('NOT_ALLOWED'), who);
  for (const who of [ACCOUNTANT, TEACHER, DRIVER, G02]) await assert.rejects(as(api, who).day({}), refused('NOT_ALLOWED'), who);
  const mine = await as(api, DRIVER).mine({ month: '2026-09' });
  assert.deepEqual(mine.sheet.rows.map((r) => r.staffId), ['stf-driver-1'], 'own record only');
  assert.match(RETENTION_COVERAGE.staffAttendance, /^kept/);
});

test('cover: the principal assigns a teacher who is not away; the covering and the away teacher read it; no register access is given', async () => {
  const api = await mkApi();
  api.session.set(ADMIN);
  const need = await api.cover.needed({});
  assert.deepEqual(need.map((n) => [n.staffId, n.programId, Boolean(n.cover)]), [[FLOAT, PA, false], [FLOAT, PB, true]]);
  await assert.rejects(api.cover.assign({ date: TODAY, programId: PA, coverStaffId: FLOAT }), refused('VALIDATION'), 'away that day');
  await assert.rejects(api.cover.assign({ date: TODAY, programId: PA, coverStaffId: 'stf-accountant' }), refused('VALIDATION'), 'a teacher covers');
  await assert.rejects(api.cover.assign({ date: addDays(TODAY, -1), programId: PA, coverStaffId: 'stf-teacher-toddler' }), refused('VALIDATION'), 'not in the past');
  const c = await api.cover.assign({ date: TODAY, programId: PA, coverStaffId: 'stf-teacher-toddler', absentStaffId: FLOAT, note: 'Morning only (test)' });
  assert.equal(c.id, `cov-${TODAY}-${PA}`);
  api.session.set(TEACHER_TD);
  assert.ok((await api.cover.list({})).some((x) => x.id === c.id), 'the covering teacher');
  assert.ok(!(await api.people.students({ programId: PA })).length, 'covering gives no Primary A register');
  api.session.set(TEACHER);
  assert.deepEqual(await api.cover.list({}), [], 'not named in any cover');
  for (const who of [ACCOUNTANT, DRIVER, G02]) { api.session.set(who); await assert.rejects(api.cover.list({}), refused('NOT_ALLOWED'), who); }
  api.session.set(ADMIN);
  assert.equal((await api.cover.cancel(c.id)).status, 'cancelled');
  assert.match(read('src/domain/staff-attendance.js'), /does NOT give the covering teacher that programme's register or diary/);
  assert.match(read('supabase/migrations/0015_incidents_slips_menu_staff_attendance.sql'), /covering does NOT widen app\.my_program_ids\(\)/);
});

test('screens: the principal\'s day with cover, the monthly sheet (printable), My attendance with check-in; every value escaped', async () => {
  const api = await mkApi();
  await as(api, ADMIN).mark({ staffId: 'stf-teacher-pb', date: TODAY, status: 'absent', note: EVIL });
  const mod = await import('../src/ui/screens/staff-attendance.js');
  const day = await draw(api, ADMIN, mod);
  assert.match(day, /&lt;img src=x/);
  assert.doesNotMatch(day, /<img src=x/);
  assert.match(day, /Assign cover/);
  const month = await draw(api, ACCOUNTANT, mod, { view: 'month' });
  assert.match(month, /data-act="print"/);
  assert.match(month, /Not marked/);
  const mine = await draw(api, TEACHER_PB, mod);
  assert.match(mine, /My attendance/);
  assert.doesNotMatch(mine, /Assign cover/);
  const home = await import('../src/ui/screens/home.js');
  const h = await draw(api, ADMIN, home);
  assert.match(h, /without cover today/);
  assert.match(h, /incident report/);
  for (const f of ['src/ui/screens/staff-attendance.js', 'src/domain/staff-attendance.js']) assert.doesNotMatch(read(f), /wa\.me|whatsapp/i, f);
  assert.ok(read('src/ui/app.js').includes("pattern: '/staff-attendance'"));
});
