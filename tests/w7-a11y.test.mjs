// Phase 7B accessibility pass over the Phase 5/6 screens (incidents, slips, menu, staff attendance, contact requests,
// Today at school, notices with "Send later"). Each screen is rendered for each role that reaches it, and the forms it
// opens are captured: every visible input, select and textarea has a label (a wrapping label, label for/id, aria-label
// or aria-labelledby), every button has text or an aria-label, every table has header cells and each has a scope.
// The check works on the HTML text (no DOM library): it is a floor, not a full audit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { href } from '../src/ui/router.js';

const NOW = new Date(2026, 9, 2, 10, 0, 0);
{
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', G01 = 'persona-grd-01';

const dialogs = []; // every modal a screen opens: its HTML is audited
function fake(dialog = false) {
  const children = new Map();
  let html = '';
  const el = {
    value: '', checked: false, disabled: false, textContent: '', className: '', files: [], dataset: {}, handlers: {}, children, isConnected: true,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(t, f) { (el.handlers[t] ||= []).push(f); },
    querySelector(sel) { if (!children.has(sel)) children.set(sel, fake()); return children.get(sel); },
    querySelectorAll() { return []; },
    closest: () => null, appendChild() {}, remove() {}, focus() {}, close() {}, showModal() {}, insertAdjacentHTML(_w, h) { html += h; },
  };
  Object.defineProperty(el, 'innerHTML', { get: () => html, set: (v) => { html = v; children.clear(); } });
  if (dialog) dialogs.push(el);
  return el;
}
globalThis.document = { createElement: (tag) => fake(tag === 'dialog'), body: { appendChild() {} }, head: { appendChild() {} }, getElementById: () => null, addEventListener() {}, visibilityState: 'visible' };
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
  return ctx;
}
/** Click as the screen's delegated handler sees it: `closest(sel)` answers for the selector that mentions `token`. */
async function click(ctx, token, dataset = {}) {
  const e = { target: { closest: (sel) => (sel.includes(token) ? { dataset } : null) }, preventDefault() {} };
  for (const h of ctx.el.handlers.click || []) await h(e);
}
/** Open a form from a button with its own handler (found by selector) and return the dialog's HTML. */
async function openByHandler(ctx, selector) {
  const before = dialogs.length;
  const btn = ctx.el.children.get(selector);
  assert.ok(btn?.handlers.click, `${selector} has a click handler`);
  btn.handlers.click[0]({ preventDefault() {} }).catch(() => {});
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(dialogs.length > before, `${selector} opened a form`);
  return dialogs[dialogs.length - 1].innerHTML;
}
async function openByClick(ctx, token, dataset = {}) {
  const before = dialogs.length;
  await Promise.race([click(ctx, token, dataset), new Promise((r) => setTimeout(r, 40))]);
  assert.ok(dialogs.length > before, `${token} opened a form`);
  return dialogs[dialogs.length - 1].innerHTML;
}

const tags = (html, re) => [...html.matchAll(re)];
/** The problems found in a chunk of HTML, as readable strings; [] when clean. */
function audit(html, where) {
  const bad = [];
  const labels = tags(html, /<label\b[^>]*>[\s\S]*?<\/label>/g).map((m) => [m.index, m.index + m[0].length]);
  const forIds = new Set(tags(html, /<label\b[^>]*\bfor="([^"]+)"/g).map((m) => m[1]));
  for (const m of tags(html, /<(input|select|textarea)\b[^>]*>/g)) {
    const t = m[0];
    if (/type="hidden"/.test(t)) continue;
    const id = /\bid="([^"]+)"/.exec(t)?.[1];
    const ok = /aria-label="[^"]+"/.test(t) || /aria-labelledby="[^"]+"/.test(t) || (id && forIds.has(id)) || labels.some(([a, b]) => m.index > a && m.index < b);
    if (!ok) bad.push(`${where}: unlabelled ${t.slice(0, 80)}`);
  }
  for (const m of tags(html, /<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const text = m[2].replace(/<[^>]*>/g, '').replace(/&[a-z]+;|&#\d+;/gi, '').trim();
    if (!text && !/aria-label="[^"]+"/.test(m[1])) bad.push(`${where}: button without text ${m[0].slice(0, 80)}`);
  }
  for (const m of tags(html, /<table\b[\s\S]*?<\/table>/g)) {
    if (!/<th\b/.test(m[0])) bad.push(`${where}: table without th`);
    for (const th of tags(m[0], /<th\b([^>]*)>/g)) if (!/scope="(col|row)"/.test(th[1])) bad.push(`${where}: th without scope`);
  }
  for (const m of tags(html, /<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    const text = m[2].replace(/<[^>]*>/g, '').trim();
    if (!text && !/aria-label="[^"]+"/.test(m[1])) bad.push(`${where}: link without text`);
  }
  return bad;
}
const clean = (html, where) => assert.deepEqual(audit(html, where), [], where);

test('incidents: the list for the principal, a teacher and a parent, and the record form', async () => {
  const api = await mkApi();
  const mod = await import('../src/ui/screens/incidents.js');
  for (const who of [ADMIN, TEACHER, G01]) clean((await draw(api, who, mod)).el.innerHTML, `incidents ${who}`);
  const ctx = await draw(api, ADMIN, mod);
  clean(await openByClick(ctx, 'data-act="record"'), 'incidents record form');
});

test('permission slips: the staff list, a request\'s table, the parent list, and the ask form', async () => {
  const api = await mkApi();
  const mod = await import('../src/ui/screens/slips.js');
  api.session.set(ADMIN);
  const list = await api.slips.list();
  assert.ok(list.length, 'the seed has a request');
  for (const who of [ADMIN, TEACHER, G01]) clean((await draw(api, who, mod)).el.innerHTML, `slips ${who}`);
  const table = (await draw(api, ADMIN, mod, { id: list[0].id })).el.innerHTML;
  assert.match(table, /<table/);
  clean(table, 'slips table');
  clean(await openByClick(await draw(api, ADMIN, mod), 'data-act="new"'), 'slips ask form');
});

test('menu: the week for staff and parents, and the editor', async () => {
  const api = await mkApi();
  const mod = await import('../src/ui/screens/menu.js');
  for (const who of [ADMIN, TEACHER, ACCOUNTANT, G01]) clean((await draw(api, who, mod)).el.innerHTML, `menu ${who}`);
  clean(await openByClick(await draw(api, ADMIN, mod), 'data-act="edit"'), 'menu editor');
});

test('staff attendance: the day, the monthly sheet, My attendance, and the mark and cover forms', async () => {
  const api = await mkApi();
  const mod = await import('../src/ui/screens/staff-attendance.js');
  const day = await draw(api, ADMIN, mod);
  clean(day.el.innerHTML, 'staff attendance day');
  clean(await openByClick(day, '[data-mark]', { mark: '0' }), 'mark form');
  clean(await openByClick(day, '[data-cover]', { cover: '0' }), 'cover form');
  clean((await draw(api, ADMIN, mod, { view: 'month' })).el.innerHTML, 'staff attendance month');
  clean((await draw(api, ACCOUNTANT, mod, { view: 'month' })).el.innerHTML, 'staff attendance month (accountant)');
  clean((await draw(api, TEACHER, mod)).el.innerHTML, 'my attendance');
});

test('contact-detail requests: the parent page and form, the principal\'s queue and decline form', async () => {
  const api = await mkApi();
  const mod = await import('../src/ui/screens/contact-requests.js');
  const parent = await draw(api, G01, mod);
  clean(parent.el.innerHTML, 'contact requests parent');
  clean(await openByHandler(parent, '#cr-new'), 'contact request form');
  api.session.set(G01);
  await api.contacts.request({ phone: '+91-90000-00999' });
  clean((await draw(api, G01, mod)).el.innerHTML, 'contact requests parent (waiting)');
  const admin = await draw(api, ADMIN, mod);
  assert.match(admin.el.innerHTML, /<table/);
  clean(admin.el.innerHTML, 'contact requests principal');
  const id = (await api.contacts.list({ status: 'open' }))[0].id;
  clean(await openByClick(admin, 'data-act="decline"', { act: 'decline', id }), 'decline form');
});

test('Today at school (parent)', async () => {
  const api = await mkApi();
  const mod = await import('../src/ui/screens/today.js');
  clean((await draw(api, G01, mod)).el.innerHTML, 'today');
});

test('notices: the list with scheduled notices, "Send later" and "New notice"', async () => {
  const api = await mkApi();
  const mod = await import('../src/ui/screens/notices.js');
  const ctx = await draw(api, ADMIN, mod);
  assert.match(ctx.el.innerHTML, /Scheduled \(/, 'the seed has a scheduled notice');
  clean(ctx.el.innerHTML, 'notices principal');
  clean(await openByHandler(ctx, '#n-later'), 'send later form');
  clean(await openByHandler(ctx, '#n-new'), 'new notice form');
  clean((await draw(api, TEACHER, mod)).el.innerHTML, 'notices teacher');
  clean((await draw(api, G01, mod)).el.innerHTML, 'notices parent');
});

test('the checker itself catches an unlabelled field, an empty button and a table without headers', () => {
  assert.equal(audit('<input name="a"><select name="b"></select><button class="btn"></button><button><span class="ic"></span></button><table><tr><td>1</td></tr></table>', 'x').length, 5);
  assert.equal(audit('<table><thead><tr><th>A</th></tr></thead></table>', 'x').length, 1);
  assert.deepEqual(audit('<label>Name <input name="a"></label><label for="q">Q</label><input id="q"><input aria-label="Z"><input type="hidden" name="h"><button aria-label="Close">&times;</button><table><tr><th scope="col">A</th></tr></table>', 'x'), []);
});
