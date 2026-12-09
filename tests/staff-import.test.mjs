// Staff from a CSV (the principal): every row ends in exactly one status and the counts add up; rows are added exactly as
// Setup > Staff adds one (saveStaff); a re-import is all duplicates; principal only; audit rows carry no names, phones or
// emails; the screen escapes what the file says. No passwords anywhere: sign-in is by email and an emailed code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { previewStaffCsv } from '../src/domain/staff-import.js';
import { href } from '../src/ui/router.js';

const NOW = new Date();
const ADMIN = 'persona-stf-principal', TEACHER = 'persona-stf-teacher-pa';
const EVIL = '"><img src=x onerror=alert(1)><script>alert(2)</script>';

async function mkApi(who = ADMIN) {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => NOW });
  await api.ready();
  api.session.set(who);
  return api;
}
const code = async (p) => { try { await p; return 'ok'; } catch (e) { return e.code; } };

const FILE = [
  'First name,Last name,Role,Email,Phone,Classes',
  'Lata,Stubbington,Teacher,Lata.New@example.com,+91-90000-00311,Primary B; Toddler Community', // 2 ok
  'Ravi,Exampleton,Principal,ravi.new@example.com,,', // 3 ok (principal → admin)
  'Usha,Samplekar,accounts,usha.new@example.com,90000 00312,', // 4 ok
  'Gopal,Fakeswaran,driver,,,', // 5 ok: a driver may have no email
  'Nina,Demoson,cook,nina.new@example.com,,', // 6 unknown role
  'Omar,Testwala,teacher,,,', // 7 email missing
  'Pia,Mockrishnan,teacher,not-an-email,,', // 8 bad email
  'Ram,Pretendkar,teacher,ram.new@example.com,12345,', // 9 bad phone
  'Sita,Stubbington,teacher,sita.new@example.com,,Primary Z', // 10 unknown class
  'Tara,Exampleton,driver,tara.new@example.com,,Primary A', // 11 classes for a driver
  'Uma,Samplekar,teacher,meena.notrealsen1@example.com,,', // 12 a parent's email
  'Anita,Demoson,teacher,teacher-pa@example.com,,', // 13 already on the staff → duplicate
  'Someone,Else,teacher,teacher-pb@example.com,,', // 14 the email belongs to another name → conflict
  'Lata,Stubbington,teacher,lata.new@example.com,+91-90000-00311,Toddler Community;Primary B', // 15 same as line 2 → duplicate
  'Vik,Testwala,teacher,vik.new@example.com,,Primary A', // 16 differs from 17 → both quarantined
  'Vik,Testwala,accountant,vik.new@example.com,,', // 17
  'Wes,"Pretendkar,teacher,wes.new@example.com,,', // 18 unterminated quote (the parser keeps it as a row)
].join('\n');

test('staff CSV preview: one status per row, counts add up, every reason says why', async () => {
  const api = await mkApi();
  const p = await api.setup.previewStaffCsv(FILE);
  const at = (line) => p.rows.find((r) => r.line === line);
  assert.equal(p.counts.inputRows, p.rows.length);
  assert.equal(p.counts.ok + p.counts.duplicate + p.counts.quarantined, p.counts.inputRows);
  assert.deepEqual(p.counts, { inputRows: 17, ok: 4, duplicate: 2, quarantined: 11 });
  assert.deepEqual(at(2).target, { firstName: 'Lata', lastName: 'Stubbington', role: 'teacher', email: 'lata.new@example.com', phone: '+919000000311', programIds: ['prog-primary-b', 'prog-toddler'] });
  assert.equal(at(3).target.role, 'admin');
  assert.equal(at(4).target.role, 'accountant');
  assert.equal(at(5).status, 'ok'); assert.equal(at(5).target.email, '');
  assert.match(at(6).reason, /unknown role "cook"/);
  assert.match(at(7).reason, /email is empty/);
  assert.match(at(8).reason, /not valid/);
  assert.match(at(9).reason, /10-digit Indian mobile/);
  assert.match(at(10).reason, /unknown class "Primary Z"/);
  assert.match(at(11).reason, /only for teachers/);
  assert.match(at(12).reason, /parent already uses this email/);
  assert.equal(at(13).status, 'duplicate'); assert.match(at(13).reason, /already on the staff/);
  assert.match(at(14).reason, /different name or role/);
  assert.equal(at(15).status, 'duplicate'); assert.match(at(15).reason, /same as line 2/);
  assert.match(at(16).reason, /lines 16, 17/); assert.match(at(17).reason, /lines 16, 17/);
  assert.equal(at(18).status, 'quarantined');
  for (const r of p.rows) assert.ok(r.status === 'ok' ? r.reason === null : r.reason, `line ${r.line} has a reason`);
});

test('staff CSV import: adds the ok rows as Setup > Staff would, a re-import adds nobody, audit rows hold no names/phones/emails', async () => {
  const api = await mkApi();
  const before = api.getDb().staff.length;
  const r = await api.setup.importStaff(FILE);
  assert.equal(r.created, 4);
  assert.equal(r.inputRows, r.created + r.duplicate + r.quarantined);
  const d = api.getDb();
  assert.equal(d.staff.length, before + 4);
  const lata = d.staff.find((s) => s.email === 'lata.new@example.com');
  assert.deepEqual(lata.programIds, ['prog-primary-b', 'prog-toddler']);
  assert.ok(d.programs.find((x) => x.id === 'prog-toddler').teacherIds.includes(lata.id), 'the class mirror is kept');
  const persona = api.session.personas().find((x) => x.staffId === lata.id);
  assert.ok(persona && persona.role === 'teacher');
  assert.equal(d.staff.find((s) => s.email === 'ravi.new@example.com').role, 'admin');
  assert.ok(d.staff.some((s) => s.firstName === 'Gopal' && s.role === 'driver' && !s.email));
  const audit = d.auditLog.filter((a) => r.staffIds.includes(a.entityId) || (a.entity === 'import' && a.action === 'staff'));
  assert.equal(audit.length, 5);
  assert.ok(audit.every((a) => !/Lata|Ravi|Gopal|example\.com|90000/.test(a.summary)), 'ids and counts only');
  assert.ok(!JSON.stringify(d).includes('password'), 'no passwords are made or kept');

  const again = await api.setup.importStaff(FILE);
  assert.equal(again.created, 0);
  assert.equal(api.getDb().staff.length, before + 4);
  assert.equal(again.duplicate, 6, 'the four added, the old teacher and the in-file repeat');
});

test('staff CSV: the header must name the columns; non-UTF-8 and oversized files are refused; principal only', async () => {
  const db = buildSeed(NOW);
  const err = (text) => { try { previewStaffCsv(db, text); return null; } catch (e) { return e.message; } };
  assert.match(err('Name,Email\nA B,a@example.com'), /"Role" column is missing/);
  assert.match(err('Name,Role\nA B,teacher'), /"Email" column is missing/);
  assert.match(err('Role,Email\nteacher,a@example.com'), /"First name"/);
  assert.match(err('First name,Role,Email\n'), /No data rows/);
  assert.match(err('First name,Role,Email\nA�,teacher,a@example.com'), /UTF-8/);
  assert.match(err(`First name,Role,Email\n${'A,driver,\n'.repeat(501)}`), /limit is 500/);
  // a single Name column is split into first and last name
  const p = previewStaffCsv(db, 'Name,Role,Email\nMaya Devi Exampleton,teacher,maya.new@example.com');
  assert.deepEqual([p.rows[0].target.firstName, p.rows[0].target.lastName], ['Maya Devi', 'Exampleton']);

  const t = await mkApi(TEACHER);
  assert.equal(await code(t.setup.previewStaffCsv(FILE)), 'NOT_ALLOWED');
  assert.equal(await code(t.setup.importStaff(FILE)), 'NOT_ALLOWED');
  assert.equal(await code(t.setup.staffCsvTemplate()), 'NOT_ALLOWED');
});

// ---- screen (a minimal fake element, as in w1-principal.test.mjs)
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

test('staff CSV screen: checks a pasted file, shows the counts, escapes what the file says; Setup links to it', async () => {
  const api = await mkApi();
  const ctx = { api, persona: api.session.current(), query: {}, params: {}, el: fake(), get db() { return api.getDb(); },
    go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {} };
  const mod = await import('../src/ui/screens/import-staff.js');
  await mod.render(ctx);
  assert.match(ctx.el.innerHTML, /Import staff/);
  assert.match(ctx.el.innerHTML, /no passwords to hand out/);
  assert.ok(!ctx.el.innerHTML.includes('Children and families'), 'the demo has no children/fees import tabs');
  const q = `"${EVIL.replace(/"/g, '""')}"`; // the hostile text as one CSV field
  ctx.el.querySelector('#is-text').value = `First name,Last name,Role,Email\n${q},Exampleton,teacher,evil.new@example.com\nX,Y,${q},x.new@example.com`;
  await ctx.el.querySelector('#is-paste').handlers.click[0]();
  const html = ctx.el.innerHTML;
  assert.match(html, /rows in file/);
  assert.match(html, /Add 1 staff member</);
  assert.match(html, /&lt;img src=x/, 'the name is shown, escaped');
  assert.match(html, /unknown role &quot;&quot;&gt;&lt;img/, 'the role is shown in the reason, escaped');
  assert.ok(!html.includes('<img src=x') && !html.includes('<script>alert'), 'escaped');

  const setup = await import('../src/ui/screens/setup.js');
  const c2 = { ...ctx, el: fake() };
  await setup.render(c2);
  const deep = (el) => [el.innerHTML, ...[...el.children.values()].map(deep)].join('\n');
  assert.match(deep(c2.el), /href="#\/import\/staff"/);
});
