// Phase 6B: a parent asks to change THEIR OWN phone, alternate phone or postal address (never the sign-in email, never a
// child's details); one open request at a time; the principal approves (the change goes through people.updateGuardian, so
// the same validation and audit) or declines with a reason; the parent sees the status. RLS: the parent their own, the
// principal all. Deleted 90 days after the decision (cron-daily), in the family's export, deleted on guardian erasure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { guardianExport } from '../src/domain/export.js';
import { retentionPlan, purgeRetention, PURGEABLE } from '../src/domain/retention.js';
import { COMMANDS, SLICES } from '../src/domain/commands.js';
import { contactRequestsDue } from '../src/domain/contact-requests.js';
import { href } from '../src/ui/router.js';

const NOW = new Date(Date.UTC(2026, 9, 2, 5, 0, 0));
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa';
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
const ask = { phone: '+91-90000-00871', address: '12 Fake Test Lane, Demo Nagar 560000' };

test('the seed has one open request (fake details)', () => {
  const db = buildSeed(NOW);
  const open = db.contactRequests.filter(r => r.status === 'open');
  assert.equal(open.length, 1);
  assert.match(open[0].changes.phone || open[0].changes.altPhone || '', /^\+91-90000-00\d{3}$/);
});

test('request: a parent for themself, phone / alternate phone / address only; one open at a time; checks like the correction desk', async () => {
  const api = await mkApi();
  api.session.set(G02);
  await assert.rejects(api.contacts.request({ email: 'x@example.com' }), refused('VALIDATION'));
  await assert.rejects(api.contacts.request({ firstName: 'New' }), refused('VALIDATION'));
  await assert.rejects(api.contacts.request({ phone: 'call me' }), refused('VALIDATION'));
  await assert.rejects(api.contacts.request({ address: 'x'.repeat(201) }), refused('VALIDATION'));
  await assert.rejects(api.contacts.request({}), refused('VALIDATION'));
  const g = api.getDb().guardians.find(x => x.id === 'grd-02');
  await assert.rejects(api.contacts.request({ phone: g.phone }), refused('VALIDATION'), 'no change');
  const r = await api.contacts.request({ ...ask, guardianId: undefined });
  assert.equal(r.guardianId, 'grd-02');
  assert.equal(r.status, 'open');
  await assert.rejects(api.contacts.request({ altPhone: '+91-90000-00872' }), refused('VALIDATION'), 'one open at a time');
  const mine = await api.contacts.mine();
  assert.equal(mine.requests[0].id, r.id);
  for (const who of [ADMIN, ACCOUNTANT, TEACHER]) {
    api.session.set(who);
    await assert.rejects(api.contacts.request(ask), refused('NOT_ALLOWED'), who);
  }
});

test('approve applies the change through people.updateGuardian (audit rows for both); decline needs a reason; parents see the status', async () => {
  const api = await mkApi();
  api.session.set(G02);
  const r = await api.contacts.request(ask);
  for (const who of [ACCOUNTANT, TEACHER, G02]) {
    api.session.set(who);
    await assert.rejects(api.contacts.approve(r.id), refused('NOT_ALLOWED'), who);
    await assert.rejects(api.contacts.list(), refused('NOT_ALLOWED'), who);
  }
  api.session.set(ADMIN);
  const row = (await api.contacts.list({ status: 'open' })).find(x => x.id === r.id);
  assert.ok(row.fields.every(f => 'current' in f));
  const a = await api.contacts.approve(r.id);
  assert.equal(a.status, 'approved');
  const g = api.getDb().guardians.find(x => x.id === 'grd-02');
  assert.deepEqual([g.phone, g.address], [ask.phone, ask.address]);
  const audit = api.getDb().auditLog;
  assert.ok(audit.some(x => x.entity === 'guardian' && x.entityId === 'grd-02' && x.action === 'correct'));
  assert.ok(audit.some(x => x.entity === 'contactRequest' && x.entityId === r.id && x.action === 'approve'));
  assert.ok(!audit.some(x => x.summary.includes('Fake Test Lane') || x.summary.includes('00871')), 'audit carries field names, never values');
  await assert.rejects(api.contacts.approve(r.id), refused('VALIDATION'));
  api.session.set(G02);
  const r2 = await api.contacts.request({ altPhone: '+91-90000-00873' });
  api.session.set(ADMIN);
  await assert.rejects(api.contacts.decline(r2.id, ''), refused('VALIDATION'));
  const d = await api.contacts.decline(r2.id, 'Please call the office to confirm (test).');
  assert.equal(d.status, 'declined');
  assert.ok(api.getDb().auditLog.some(x => x.entity === 'contactRequest' && x.action === 'decline'));
  api.session.set(G02);
  const mine = await api.contacts.mine();
  assert.deepEqual(mine.requests.map(x => x.status).sort(), ['approved', 'declined']);
  assert.equal(mine.current.phone, ask.phone);
  api.session.set(G01);
  assert.ok(!(await api.contacts.mine()).requests.some(x => x.guardianId === 'grd-02'), 'another family sees none of them');
});

test('retention: deleted 90 days after the decision, never while open; purge re-checks; it is purgeable', async () => {
  const api = await mkApi();
  api.session.set(G02);
  const r = await api.contacts.request(ask);
  api.session.set(ADMIN);
  await api.contacts.approve(r.id);
  const db = structuredClone(api.getDb());
  assert.ok(PURGEABLE.includes('contactRequests'));
  assert.deepEqual(contactRequestsDue(db, '2026-12-30'), []);
  assert.ok(contactRequestsDue(db, '2026-12-31').includes(r.id), '02-Oct + 90 days');
  assert.ok(!contactRequestsDue(db, '2027-12-31').some(id => db.contactRequests.find(x => x.id === id).status === 'open'));
  const plan = retentionPlan(db, '2026-12-31');
  assert.ok(plan.contactRequests.due >= 1);
  const out = purgeRetention(db, { deletes: plan.contactRequests.deletes }, { actor: { role: 'system', id: 'cron' }, now: '2026-12-31T03:00:00.000Z', today: '2026-12-31' });
  assert.ok(out.deleted.contactRequests >= 1);
  assert.ok(!db.contactRequests.some(x => x.id === r.id));
  const cron = read('supabase/functions/cron-daily/index.ts');
  assert.match(cron, /contactRequestsDue/);
});

test('export and erasure: the family export holds the requests; erasing the guardian deletes them and blanks the new fields', async () => {
  const api = await mkApi();
  api.session.set(G02);
  const r = await api.contacts.request(ask);
  const db = structuredClone(api.getDb());
  const ex = guardianExport(db, 'grd-02');
  assert.ok(ex.contactRequests.some(x => x.id === r.id));
  assert.ok(SLICES.export.reads.includes('contactRequests') && SLICES.erasure.writes.includes('contactRequests'));
  db.guardians.find(g => g.id === 'grd-02').address = ask.address;
  const ctx = { actor: { role: 'admin', id: 'stf-principal' }, now: NOW.toISOString(), today: '2026-10-02' };
  Object.assign(db, { appUsers: [], invites: [], erasureRequests: [], importRows: [] }); // server-only lists (empty in the demo)
  const out = COMMANDS['people.anonymiseGuardian'].run(db, ['grd-02'], ctx);
  assert.ok(out.erased.contactRequests >= 1);
  assert.ok(!db.contactRequests.some(x => x.guardianId === 'grd-02'));
  assert.equal(db.guardians.find(g => g.id === 'grd-02').address, '');
});

test('screens: the parent form and their requests; the principal\'s desk with Approve / Decline; every value escaped', async () => {
  const mod = await import('../src/ui/screens/contact-requests.js');
  const api = await mkApi();
  api.session.set(G02);
  await api.contacts.request({ address: `Fake ${EVIL}` });
  const p = await draw(api, G02, mod);
  assert.match(p, /Postal address/);
  assert.match(p, /Waiting for the school/);
  assert.ok(!p.includes(EVIL));
  assert.ok(!/name="email"/.test(p), 'no email field');
  const a = await draw(api, ADMIN, mod);
  assert.match(a, /data-act="approve"/);
  assert.match(a, /data-act="decline"/);
  assert.ok(!a.includes(EVIL));
});

test('privacy notice v5 (not bumped) mentions contact-detail requests; 0016 RLS: the parent their own, the principal all', () => {
  const priv = read('src/ui/privacy.js');
  assert.match(priv, /PRIVACY_VERSION = 'v6'/, 'v6 followed (Phase 7A)');
  assert.match(priv, /change your phone/i);
  const sql = read('supabase/migrations/0016_scheduled_notices_circulars_contact_requests.sql');
  const pol = sql.slice(sql.indexOf('create policy read_scoped on public.contact_requests'), sql.indexOf(';', sql.indexOf('create policy read_scoped on public.contact_requests')));
  assert.match(pol, /when 'admin' then true/);
  assert.match(pol, /when 'parent' then guardian_id = \(select app\.my_guardian_id\(\)\)/);
  assert.ok(!/teacher|accountant|driver/.test(pol));
  assert.doesNotMatch(sql, /consent_version\(\) returns text/, 'no new notice version');
});
