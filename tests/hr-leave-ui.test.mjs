// Staff leave screens: My leave (every staff role), Staff leave (principal), the principal's home rows, routes and menus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { todayISO, addDays } from '../src/domain/dates.js';
import { href } from '../src/ui/router.js';

const NOW = new Date(); // the screens read the real date (todayISO); the seed is built around it
const ADMIN = 'persona-stf-principal', TEACHER = 'persona-stf-teacher-pa', FLOAT = 'persona-stf-teacher-float';
const ACCOUNTANT = 'persona-stf-accountant', DRIVER = 'persona-stf-driver-1', PARENT = 'persona-grd-01';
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
  // the tab body is written into a child element (#sl-body, #sl-adj): include what the fake children hold
  const kids = [...ctx.el.children.values()].flatMap((c) => [c.innerHTML, ...[...c.children.values()].map((g) => g.innerHTML)]);
  return [ctx.el.innerHTML, ...kids].join('\n');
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
const typeId = async (api, code) => (await api.hr.types()).find((t) => t.code === code).id;
const freeDay = async (api, from) => { let d = from; while (!(await api.hr.countDays({ fromDate: d, toDate: d }))) d = addDays(d, 1); return d; };

const MyLeave = await import('../src/ui/screens/my-leave.js');
const StaffLeave = await import('../src/ui/screens/staff-leave.js');
const Home = await import('../src/ui/screens/home.js');
const Shell = await import('../src/ui/shell.js');

test('My leave: the teacher sees balances (limit and no limit), applies, sees the request waiting, then cancels it', async () => {
  const api = await mkApi();
  let html = await draw(api, TEACHER, MyLeave);
  assert.match(html, /Casual leave \(sample\)/);
  assert.match(html, /Sick leave \(sample\)/);
  assert.match(html, /No limit/);
  assert.match(html, /waiting for approval/);
  assert.match(html, /Ask for leave/);
  api.session.set(TEACHER);
  const day = await freeDay(api, addDays(todayISO(), 60));
  await api.hr.apply({ typeId: await typeId(api, 'SL'), fromDate: day, toDate: day, halfDay: true, reason: `Check-up ${EVIL}` });
  html = await until(async () => { const h = await draw(api, TEACHER, MyLeave); return h.includes('Check-up') && h; });
  assert.ok(!html.includes('<img src=x'), 'reason is escaped');
  assert.match(html, /\(half day\)/);
  assert.match(html, /Waiting/);
  const mine = (await api.hr.myRequests()).find((r) => r.reason.startsWith('Check-up'));
  assert.match(html, new RegExp(`data-cancel="${mine.id}"`));
  await api.hr.cancel(mine.id, { reason: '' });
  html = await until(async () => { const h = await draw(api, TEACHER, MyLeave); return h.includes('Cancelled') && h; });
  assert.ok(!html.includes(`data-cancel="${mine.id}"`), 'no Cancel button on a cancelled request');
});

test("My leave: a colleague's leave is never on the teacher's screen; the rejected driver sees the principal's note", async () => {
  const api = await mkApi();
  const html = await draw(api, TEACHER, MyLeave);
  assert.ok(!html.includes('Dental appointment') && !html.includes('Family function') && !html.includes('Personal work'), 'only own requests');
  assert.match(html, /Travelling to my home town/);
  const driver = await draw(api, DRIVER, MyLeave);
  assert.match(driver, /Personal work/);
  assert.match(driver, /No stand-in driver that week/);
  assert.match(driver, /Not approved/);
});

test('My leave: with no leave types the screen says the principal has not set them up', async () => {
  const api = await mkApi();
  api.session.set(ADMIN);
  for (const t of await api.hr.types({ all: true })) await api.hr.saveType({ id: t.id, name: t.name, code: t.code, daysPerYear: t.daysPerYear, halfDayAllowed: t.halfDayAllowed, active: false });
  const html = await draw(api, ACCOUNTANT, MyLeave);
  assert.match(html, /The principal has not set up leave types yet/);
});

test('Staff leave: the principal sees the queue, approves one, rejects one (a note is required)', async () => {
  const api = await mkApi();
  let html = await draw(api, ADMIN, StaffLeave);
  assert.match(html, /Staff leave/);
  assert.match(html, /Travelling to my home town/);
  assert.match(html, /Dental appointment/);
  assert.match(html, /data-act="approve"/);
  assert.match(html, /data-act="reject"/);
  assert.match(html, /\(\d+\)/, 'count on the Waiting tab');
  const pending = await api.hr.requests({ status: 'pending' });
  assert.equal(pending.length, 2);
  const [a, b] = pending;
  await api.hr.decide(a.id, { decision: 'approve', note: '' });
  await assert.rejects(() => api.hr.decide(b.id, { decision: 'reject', note: '' }), (e) => /\S/.test(e.message), 'reject without a note is refused with a message');
  await api.hr.decide(b.id, { decision: 'reject', note: 'Exams that week' });
  html = await until(async () => { const h = await draw(api, ADMIN, StaffLeave); return h.includes('Nothing waiting') && h; });
  const all = await draw(api, ADMIN, StaffLeave, { tab: 'all' });
  assert.match(all, /Exams that week/);
  assert.match(all, /Approved/);
  const filtered = await draw(api, ADMIN, StaffLeave, { tab: 'all', staff: 'stf-driver-1' });
  assert.match(filtered, /Personal work/);
  assert.ok(!filtered.includes('Family function'), 'filtered by person');
  assert.ok(/data-act="cancel"/.test(all), 'approved requests can be cancelled');
});

test('Staff leave: balances table for all staff, the adjust form is offered, leave types list and the type form saves a new type', async () => {
  const api = await mkApi();
  const bal = await draw(api, ADMIN, StaffLeave, { tab: 'balances' });
  assert.match(bal, /<th>CL<\/th>/);
  assert.match(bal, /tablewrap/);
  assert.match(bal, /data-act="adjust"/);
  assert.match(bal, /Joined in August/);
  api.session.set(ADMIN);
  const ay = (await api.hr.balances()).academicYearId;
  await api.hr.adjustBalance({ staffId: 'stf-teacher-pa', typeId: await typeId(api, 'CL'), academicYearId: ay, days: 1.5, reason: 'Carried over' });
  assert.match(await draw(api, ADMIN, StaffLeave, { tab: 'balances' }), /Carried over/);
  let types = await draw(api, ADMIN, StaffLeave, { tab: 'types' });
  assert.match(types, /Leave without pay \(sample\)/);
  assert.match(types, /No limit/);
  await api.hr.saveType({ name: 'Study leave (sample)', code: 'STU', daysPerYear: 3, halfDayAllowed: false, active: true });
  types = await until(async () => { const h = await draw(api, ADMIN, StaffLeave, { tab: 'types' }); return h.includes('Study leave (sample)') && h; });
  assert.match(types, /STU/);
});

test("principal home: the waiting count links to Staff leave, and 'Away today' lists who is on approved leave", async () => {
  const api = await mkApi();
  const html = await draw(api, ADMIN, Home);
  assert.match(html, /2 staff leave requests waiting/);
  assert.match(html, /href="#\/staff-leave"/);
  api.session.set(ADMIN);
  const away = await api.hr.awayToday();
  if (away.length) { // the sample data puts the floating teacher on leave today when today is a school day
    assert.match(html, /Away today/);
    assert.match(html, new RegExp(away[0].staffName));
    assert.match(html, /Teacher/);
  } else assert.ok(!html.includes('Away today'));
  for (const r of await api.hr.requests({ status: 'pending' })) await api.hr.decide(r.id, { decision: 'approve', note: '' });
  const after = await until(async () => { const h = await draw(api, ADMIN, Home); return !h.includes('staff leave request') && h; });
  assert.ok(after.length > 0);
});

test('routes and menus: Staff leave is principal-only, My leave is for the four staff roles, never for parents', () => {
  const app = read('src/ui/app.js');
  assert.match(app, /pattern: '\/staff-leave', roles: \['admin'\]/);
  assert.match(app, /pattern: '\/my-leave', roles: \['admin', 'teacher', 'accountant', 'driver'\]/);
  const { NAV, navFor } = Shell;
  assert.ok(NAV.admin.includes('staffLeave'));
  for (const r of ['teacher', 'accountant', 'driver', 'parent']) assert.ok(!NAV[r].includes('staffLeave'), r);
  for (const r of ['admin', 'teacher', 'accountant', 'driver']) assert.equal(navFor(r).find((i) => i.path === '/my-leave')?.label, 'My leave', r);
  assert.ok(!navFor('parent').some((i) => i.path === '/my-leave'));
  assert.equal(navFor('admin').find((i) => i.path === '/staff-leave').label, 'Staff leave');
  assert.match(read('src/ui/shell.js'), /PHONE_TAB_SKIP = new Set\(\[[^\]]*'\/my-leave'/);
});

test('UI source: the leave screens import only the api, helpers and dates, never the network, and use no colour literals', () => {
  for (const f of ['src/ui/screens/my-leave.js', 'src/ui/screens/staff-leave.js']) {
    const s = read(f);
    assert.ok(!/__APP_CONFIG__|remote\.js|supabase|fetch\(|#[0-9a-fA-F]{3,8}\b/i.test(s), f);
    for (const m of s.matchAll(/from '([^']+)'/g)) assert.ok(/(^|\/)(components|dates|my-leave)\.js$/.test(m[1]), `${f} imports ${m[1]}`);
  }
});

test('the parent is refused the leave api', async () => {
  const api = await mkApi();
  api.session.set(PARENT);
  await assert.rejects(() => api.hr.myBalances());
  api.session.set(FLOAT);
  await assert.rejects(() => api.hr.pendingCount());
});
