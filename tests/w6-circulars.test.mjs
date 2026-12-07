// Phase 6B: staff circulars, a notice audience {scope:'staff', roles?}. Only the principal sends one; each staff member it
// reaches gets a receipt (noticeStaffReceipts), reads and acknowledges it; the principal sees who has read it. Parents never
// see a circular (no family receipt; in SQL the notices policy reads a family's notices through their receipts only), and
// it is kept like staff records: never in a family's export, never under the families' retention.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { guardianExport } from '../src/domain/export.js';
import { PURGEABLE, RETENTION_COVERAGE } from '../src/domain/retention.js';
import { SLICES } from '../src/domain/commands.js';
import { resolveStaffAudience, isStaffCircular } from '../src/domain/messaging.js';
import { href } from '../src/ui/router.js';

const NOW = new Date(Date.UTC(2026, 9, 2, 5, 0, 0));
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', DRIVER = 'persona-stf-driver-1';
const G01 = 'persona-grd-01', G02 = 'persona-grd-02';
const EVIL = '"><img src=x onerror=alert(1)>';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const refused = (code) => (e) => { assert.equal(e.code, code, `${e.code}: ${e.message}`); return true; };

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
async function draw(api, who, mod) {
  api.session.set(who);
  const ctx = { api, persona: api.session.current(), query: {}, params: {}, el: fake(), get db() { return api.getDb(); },
    go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {} };
  await mod.render(ctx);
  return ctx.el.innerHTML;
}
const circ = { title: 'Fake test: staff meeting', body: 'Staff room at 16:00 (test).', audience: { scope: 'staff' }, requiresAck: true };

test('the seed has one staff circular, with staff receipts and no family receipt', () => {
  const db = buildSeed(NOW);
  const cs = db.notices.filter(isStaffCircular);
  assert.equal(cs.length, 1);
  assert.ok(db.noticeStaffReceipts.some(r => r.noticeId === cs[0].id));
  assert.equal(db.noticeReceipts.filter(r => r.noticeId === cs[0].id).length, 0);
});

test('audience: none = every active staff member but the sender; roles pick; unknown or empty roles refused', () => {
  const db = buildSeed(NOW);
  const all = resolveStaffAudience(db, { scope: 'staff' }, 'stf-principal');
  assert.ok(!all.includes('stf-principal'));
  assert.equal(all.length, db.staff.filter(s => s.active !== false && s.id !== 'stf-principal').length);
  const t = resolveStaffAudience(db, { scope: 'staff', roles: ['teacher'] }, 'stf-principal');
  assert.ok(t.length > 0 && t.every(id => db.staff.find(s => s.id === id).role === 'teacher'));
  assert.throws(() => resolveStaffAudience(db, { scope: 'staff', roles: ['parent'] }), { code: 'VALIDATION' });
  assert.throws(() => resolveStaffAudience(db, { scope: 'staff', roles: [] }), { code: 'VALIDATION' });
});

test('only the principal sends a circular; urgent is refused for staff; receipts per staff member, none per family', async () => {
  const api = await mkApi();
  for (const who of [TEACHER, ACCOUNTANT, DRIVER, G02]) {
    api.session.set(who);
    await assert.rejects(api.notices.send(circ), refused('NOT_ALLOWED'), who);
  }
  api.session.set(ADMIN);
  await assert.rejects(api.notices.send({ ...circ, urgent: true }), refused('VALIDATION'));
  const n = await api.notices.send({ ...circ, audience: { scope: 'staff', roles: ['teacher', 'driver'] } });
  const db = api.getDb();
  const rs = db.noticeStaffReceipts.filter(r => r.noticeId === n.id);
  assert.ok(rs.length > 0 && rs.every(r => ['teacher', 'driver'].includes(db.staff.find(s => s.id === r.staffId).role)));
  assert.ok(rs.every(r => r.id === `nsr-${n.id}-${r.staffId}`));
  assert.equal(db.noticeReceipts.filter(r => r.noticeId === n.id).length, 0);
});

test('staff read and acknowledge; the principal sees who has; the accountant is not sent a teachers-only circular', async () => {
  const api = await mkApi();
  api.session.set(ADMIN);
  const n = await api.notices.send({ ...circ, audience: { scope: 'staff', roles: ['teacher', 'driver'] } });
  api.session.set(TEACHER);
  const mine = (await api.notices.list()).find(x => x.id === n.id);
  assert.ok(mine && mine.circular && mine.receipt && !mine.receipt.readAt);
  await api.notices.markRead(n.id);
  await api.notices.acknowledge(n.id);
  api.session.set(DRIVER);
  assert.ok((await api.notices.list()).some(x => x.id === n.id), 'a driver lists their circulars');
  api.session.set(ACCOUNTANT);
  assert.ok(!(await api.notices.list()).some(x => x.id === n.id), 'not sent to the accountant');
  await assert.rejects(api.notices.markRead(n.id), refused('NOT_FOUND'));
  api.session.set(ADMIN);
  const r = await api.notices.circularReport(n.id);
  assert.equal(r.counts.read, 1);
  assert.equal(r.counts.acknowledged, 1);
  assert.equal(r.rows.find(x => x.staffId === 'stf-teacher-pa').ackAt, NOW.toISOString());
  api.session.set(TEACHER);
  await assert.rejects(api.notices.circularReport(n.id), refused('NOT_ALLOWED'));
});

test('parents never see a circular: not in their list, not acknowledgeable, not in their export', async () => {
  const api = await mkApi();
  api.session.set(ADMIN);
  const n = await api.notices.send(circ);
  for (const who of [G01, G02]) {
    api.session.set(who);
    assert.ok(!(await api.notices.list()).some(x => x.id === n.id), who);
    await assert.rejects(api.notices.markRead(n.id), refused('NOT_FOUND'));
  }
  const db = api.getDb();
  for (const g of db.guardians.slice(0, 5)) assert.ok(!JSON.stringify(guardianExport(db, g.id)).includes(n.id), g.id);
});

test('kept like staff records: noticeStaffReceipts is not purgeable, not read by the family export, and documented under retention', () => {
  assert.ok(!PURGEABLE.includes('noticeStaffReceipts'));
  assert.ok(!SLICES.export.reads.includes('noticeStaffReceipts'));
  assert.ok(!SLICES.erasure.writes.includes('noticeStaffReceipts'));
  assert.match(RETENTION_COVERAGE.noticeStaffReceipts, /^kept: staff/);
  assert.ok(SLICES.messaging.writes.includes('noticeStaffReceipts'));
});

test('screen: the principal can choose Staff circular with roles and sees who read it; a teacher sees their circular; values escaped', async () => {
  const mod = await import('../src/ui/screens/notices.js');
  const api = await mkApi();
  api.session.set(ADMIN);
  await api.notices.send({ ...circ, title: `Fake ${EVIL}` });
  const html = await draw(api, ADMIN, mod);
  assert.match(html, /Staff circular/);
  assert.match(html, /data-act="circular-report"/);
  assert.ok(!html.includes(EVIL));
  const t = await draw(api, TEACHER, mod);
  assert.match(t, /Staff circular/);
  assert.ok(!t.includes(EVIL));
  assert.ok(!t.includes('name="scope" value="staff"'), 'a teacher cannot pick the staff audience');
});

test('0016: circulars hidden from parents by RLS; staff read their own receipts only', () => {
  const sql = read('supabase/migrations/0016_scheduled_notices_circulars_contact_requests.sql');
  assert.match(sql, /create table public\.notice_staff_receipts/);
  const pol = sql.slice(sql.indexOf('create policy read_scoped on public.notice_staff_receipts'), sql.indexOf(';', sql.indexOf('create policy read_scoped on public.notice_staff_receipts')));
  assert.ok(!/parent/.test(pol) || /when 'parent' then false/.test(pol));
  assert.match(sql, /scope' is distinct from 'staff'/);
});
