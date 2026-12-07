// Phase 4, inventory of materials and supplies: who keeps items and who records movements (a teacher: their programmes'
// items and the whole school's), the quantity never below 0, condition checks, the low-stock and needs-repair lists,
// visibility per role, retention (kept), the screen and its escaping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { validateDb } from '../src/domain/validate.js';
import { PURGEABLE, RETENTION_COVERAGE } from '../src/domain/retention.js';
import { SLICES } from '../src/domain/commands.js';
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
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', TEACHER_PB = 'persona-stf-teacher-pb', DRIVER = 'persona-stf-driver-1', PARENT = 'persona-grd-01';
const PA = 'prog-primary-a', PB = 'prog-primary-b';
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
  return ctx.el.innerHTML;
}
const as = (api, who) => { api.session.set(who); return api.inventory; };
const refused = (code) => (e) => { assert.equal(e.code, code, `${e.code}: ${e.message}`); return true; };
const item = (over = {}) => ({ name: 'Test paper (sample)', kind: 'consumable', programId: null, quantity: 10, unit: 'packs', reorderLevel: 3, location: 'Store', note: '', ...over });

const Screen = await import('../src/ui/screens/inventory.js');

test('items: the principal adds and edits; nobody else; the quantity changes only through movements; names are unique per programme', async () => {
  const api = await mkApi();
  const i = await as(api, ADMIN).saveItem(item());
  assert.deepEqual([i.quantity, i.reorderLevel, i.condition, i.status], [10, 3, null, 'active']);
  for (const who of [TEACHER, ACCOUNTANT, DRIVER, PARENT]) await assert.rejects(as(api, who).saveItem(item({ name: 'Other' })), refused('NOT_ALLOWED'), who);
  await assert.rejects(as(api, ADMIN).saveItem({ id: i.id, quantity: 99 }), refused('VALIDATION'));
  const e = await api.inventory.saveItem({ id: i.id, location: 'Office' });
  assert.deepEqual([e.location, e.quantity], ['Office', 10]);
  await assert.rejects(api.inventory.saveItem(item()), refused('VALIDATION'), 'the same name in the same place');
  await assert.rejects(api.inventory.saveItem(item({ name: 'Bad', quantity: -1 })), refused('VALIDATION'));
  await assert.rejects(api.inventory.saveItem(item({ name: 'Bad', kind: 'toy' })), refused('VALIDATION'));
  await assert.rejects(api.inventory.saveItem(item({ name: 'Bad', programId: 'prog-none' })), refused('VALIDATION'));
  const m = await api.inventory.saveItem(item({ name: 'Test tower (sample)', kind: 'material', programId: PA, quantity: 1, unit: 'set', reorderLevel: 5 }));
  assert.deepEqual([m.condition, m.reorderLevel], ['good', null], 'a material has a condition and no reorder level');
});

test('movements: stock in and out move the quantity, never below 0; a condition check is for materials and changes the condition', async () => {
  const api = await mkApi();
  const i = await as(api, ADMIN).saveItem(item());
  const out = await as(api, TEACHER).record({ itemId: i.id, kind: 'out', reason: 'used', quantity: 4, note: 'Art' });
  assert.deepEqual([out.before, out.after, out.by, out.date], [10, 6, 'stf-teacher-pa', TODAY]);
  await assert.rejects(api.inventory.record({ itemId: i.id, kind: 'out', reason: 'lost', quantity: 7 }), refused('VALIDATION'), 'below 0');
  await assert.rejects(api.inventory.record({ itemId: i.id, kind: 'out', reason: 'purchase', quantity: 1 }), refused('VALIDATION'), 'a purchase is stock in');
  await assert.rejects(api.inventory.record({ itemId: i.id, kind: 'in', reason: 'purchase', quantity: 0 }), refused('VALIDATION'));
  await assert.rejects(api.inventory.record({ itemId: i.id, kind: 'in', reason: 'purchase', quantity: 1, date: addDays(TODAY, 1) }), refused('VALIDATION'));
  await assert.rejects(api.inventory.record({ itemId: i.id, kind: 'check', condition: 'worn' }), refused('VALIDATION'), 'not a material');
  const back = await api.inventory.record({ itemId: i.id, kind: 'in', reason: 'donation', quantity: 2 });
  assert.equal(back.after, 8);
  const all = await api.inventory.item(i.id);
  assert.equal(all.quantity, 8);
  assert.equal(all.movements.length, 2);
  assert.equal(all.quantity, 10 - all.movements.filter((x) => x.kind === 'out').reduce((s, x) => s + x.quantity, 0) + all.movements.filter((x) => x.kind === 'in').reduce((s, x) => s + x.quantity, 0),
    'the quantity reconciles with the movements');
  const mat = await as(api, ADMIN).saveItem(item({ name: 'Test cylinders (sample)', kind: 'material', programId: PA, quantity: 4, unit: 'blocks' }));
  const chk = await as(api, TEACHER).record({ itemId: mat.id, kind: 'check', condition: 'missingPieces', note: 'One missing' });
  assert.deepEqual([chk.before, chk.after], ['good', 'missingPieces']);
  await assert.rejects(api.inventory.record({ itemId: mat.id, kind: 'check', condition: 'broken' }), refused('VALIDATION'));
  await as(api, ADMIN).retire(mat.id);
  await assert.rejects(api.inventory.record({ itemId: mat.id, kind: 'check', condition: 'good' }), refused('VALIDATION'), 'a removed item');
  assert.deepEqual(validateDb(api.getDb()).filter((v) => v.severity !== 'warning'), []);
});

test('who records: a teacher their programmes\' items and the whole school\'s, not another programme\'s; the accountant, drivers and parents never', async () => {
  const api = await mkApi();
  const pb = await as(api, ADMIN).saveItem(item({ name: 'PB beads (sample)', kind: 'material', programId: PB, quantity: 1, unit: 'set' }));
  const school = await api.inventory.saveItem(item());
  await assert.rejects(as(api, TEACHER).record({ itemId: pb.id, kind: 'check', condition: 'worn' }), refused('NOT_ALLOWED'));
  await as(api, TEACHER).record({ itemId: school.id, kind: 'out', reason: 'used', quantity: 1 });
  await as(api, TEACHER_PB).record({ itemId: pb.id, kind: 'check', condition: 'worn' });
  for (const who of [ACCOUNTANT, DRIVER, PARENT]) await assert.rejects(as(api, who).record({ itemId: school.id, kind: 'out', reason: 'used', quantity: 1 }), refused('NOT_ALLOWED'), who);
});

test('reads: the principal and the accountant every item; a teacher their programmes\' and the school\'s; drivers and parents nothing', async () => {
  const api = await mkApi();
  const total = api.getDb().inventoryItems.filter((i) => i.status === 'active').length;
  assert.equal((await as(api, ADMIN).list()).counts.all, total);
  assert.equal((await as(api, ACCOUNTANT).list()).counts.all, total);
  const t = await as(api, TEACHER).list();
  assert.ok(t.rows.length > 0 && t.rows.every((i) => !i.programId || i.programId === PA), 'own programme or whole school');
  assert.ok(t.rows.some((i) => !i.programId) && t.rows.some((i) => i.programId === PA));
  const other = api.getDb().inventoryItems.find((i) => i.programId === PB);
  await assert.rejects(as(api, TEACHER).item(other.id), refused('NOT_FOUND'));
  assert.ok(!(await as(api, ACCOUNTANT).list()).rows.some((i) => i.canRecord), 'the accountant only reads');
  for (const who of [DRIVER, PARENT]) {
    await assert.rejects(as(api, who).list(), refused('NOT_ALLOWED'), who);
    await assert.rejects(as(api, who).item(other.id), refused('NOT_ALLOWED'), who);
  }
});

test('lists: low on stock (quantity at or below the reorder level) and needs repair (damaged or missing pieces); the principal\'s attention count', async () => {
  const api = await mkApi();
  const a = as(api, ADMIN);
  const before = await a.attention();
  const i = await a.saveItem(item({ quantity: 4, reorderLevel: 3 }));
  assert.ok(!(await a.list({ filter: 'low' })).rows.some((x) => x.id === i.id));
  await api.inventory.record({ itemId: i.id, kind: 'out', reason: 'used', quantity: 1 });
  assert.ok((await a.list({ filter: 'low' })).rows.some((x) => x.id === i.id), 'equal to the reorder level is low');
  const m = await a.saveItem(item({ name: 'Test frames (sample)', kind: 'material', programId: PA, quantity: 1, unit: 'set' }));
  await api.inventory.record({ itemId: m.id, kind: 'check', condition: 'damaged' });
  const r = await a.list({ filter: 'repair' });
  assert.ok(r.rows.some((x) => x.id === m.id) && r.rows.every((x) => x.needsRepair));
  const after = await a.attention();
  assert.deepEqual([after.low - before.low, after.repair - before.repair], [1, 1]);
  assert.equal(after.total, after.low + after.repair);
  const seed = buildSeed(NOW);
  assert.equal(seed.inventoryItems.filter((x) => x.kind === 'consumable' && x.quantity <= x.reorderLevel).length, before.low, 'the seed has its own low-stock items');
  await assert.rejects(as(api, TEACHER).attention(), refused('NOT_ALLOWED'));
});

test('retention and export: inventory is school property, kept; no family export reads it', () => {
  assert.ok(!PURGEABLE.includes('inventoryItems') && !PURGEABLE.includes('inventoryMovements'));
  assert.match(RETENTION_COVERAGE.inventoryItems, /^kept/);
  assert.ok(!SLICES.export.reads.includes('inventoryItems'));
  assert.deepEqual(SLICES.inventory.writes, ['inventoryItems', 'inventoryMovements']);
});

test('screen: filters with counts, an item\'s history, the Record button only where allowed, Add only for the principal', async () => {
  const api = await mkApi();
  const admin = await draw(api, ADMIN, Screen);
  assert.match(admin, /Add an item/);
  assert.match(admin, /Low on stock \(\d+\)/);
  assert.match(admin, /Needs repair \(\d+\)/);
  const teacher = await draw(api, TEACHER, Screen);
  assert.doesNotMatch(teacher, /Add an item/);
  assert.doesNotMatch(teacher, /Golden bead material/, 'another programme\'s material');
  const paper = api.getDb().inventoryItems.find((i) => i.name.startsWith('Drawing paper'));
  const d = await draw(api, TEACHER, Screen, { id: paper.id });
  assert.match(d, /data-act="record"/);
  assert.doesNotMatch(d, /data-act="edit"/);
  assert.match(d, /Used up/);
  const acc = await draw(api, ACCOUNTANT, Screen, { id: paper.id });
  assert.doesNotMatch(acc, /data-act="record"|data-act="edit"/);
  assert.match(await draw(api, ADMIN, Screen, { filter: 'repair' }), /Missing pieces|Damaged/);
});

test('escaping: an item name, location, note and movement note with markup never reach the page unescaped', async () => {
  const api = await mkApi();
  const i = await as(api, ADMIN).saveItem(item({ name: `N ${EVIL}`.slice(0, 80), location: `L ${EVIL}`.slice(0, 80), note: EVIL, unit: 'u<b>' }));
  await api.inventory.record({ itemId: i.id, kind: 'out', reason: 'used', quantity: 1, note: EVIL });
  for (const html of [await draw(api, ADMIN, Screen), await draw(api, ADMIN, Screen, { id: i.id })]) {
    assert.ok(!html.includes('<img') && !html.includes('<b>'), 'no raw markup');
    assert.match(html, /&lt;img/);
  }
});

test('UI source, route and menu: the screen imports only the shared helpers; Inventory is for the principal, teachers and the accountant', async () => {
  const s = read('src/ui/screens/inventory.js');
  assert.ok(!/__APP_CONFIG__|remote\.js|supabase|fetch\(|localStorage|#[0-9a-fA-F]{3,8}\b/i.test(s));
  for (const i of [...s.matchAll(/from '([^']+)'/g)].map((m) => m[1])) assert.ok(/(^|\/)components\.js$/.test(i), `imports ${i}`);
  assert.match(read('src/ui/app.js'), /pattern: '\/inventory', roles: \['admin', 'teacher', 'accountant'\]/);
  const { navFor } = await import('../src/ui/shell.js');
  for (const r of ['admin', 'teacher', 'accountant']) assert.ok(navFor(r).some((i) => i.path === '/inventory'), r);
  for (const r of ['driver', 'parent']) assert.ok(!navFor(r).some((i) => i.path === '/inventory'), r);
});
