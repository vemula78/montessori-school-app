// Urgent notices with a who-has-not-read call list: sending, the parent's unread urgent list, the call list that opens
// 30 minutes after sending, marking a family as called, the push rule, the screens (tel: links only) and the home rows.
// Clock: each api gets its own movable clock that starts at the real time (the screens read todayISO(), as in
// tests/hr-leave-ui.test.mjs); a test moves it forward with clk.t to stand before and after the 30 minutes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { formatTime } from '../src/domain/dates.js';
import { href } from '../src/ui/router.js';
import { pushMessages } from '../supabase/functions/_shared/notify.js';

const NOW = new Date();
const MIN = 60 * 1000;
const ADMIN = 'persona-stf-principal', TEACHER = 'persona-stf-teacher-pa', TEACHER_PB = 'persona-stf-teacher-pb';
const ACCOUNTANT = 'persona-stf-accountant', DRIVER = 'persona-stf-driver-1', PARENT = 'persona-grd-01', ME = 'grd-01';
const PA = 'prog-primary-a', PB = 'prog-primary-b', TD = 'prog-toddler';
const EVIL = '"><img src=x onerror=alert(1)>';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const clone = (x) => JSON.parse(JSON.stringify(x));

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

/** → {api, clk}: clk.t is the api's "now" in ms; the seed is built around the real date. */
async function mk() {
  const clk = { t: NOW.getTime() };
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => new Date(clk.t) });
  await api.ready();
  api.session.set(ADMIN);
  return { api, clk };
}
async function draw(api, who, mod, { query = {}, params = {} } = {}) {
  api.session.set(who);
  const ctx = { api, persona: api.session.current(), query, params, el: fake(), get db() { return api.getDb(); },
    go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {} };
  await mod.render(ctx);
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
const notice = (over = {}) => ({ title: 'School closed tomorrow', body: 'Heavy rain. The school is closed tomorrow. Sample text.', audience: { scope: 'program', programIds: [PA] }, requiresAck: false, important: false, ...over });
const urgentTo = (api, programIds, over = {}) => api.notices.send(notice({ urgent: true, audience: { scope: 'program', programIds }, ...over }));
/** A guardian of the notice's not-read list with no child in `programId`. */
function outsider(api, notRead, programId) {
  const inProg = new Set(api.getDb().students.filter((s) => s.programId === programId).flatMap((s) => s.guardianIds));
  return notRead.find((r) => !inProg.has(r.guardianId));
}

const Notices = await import('../src/ui/screens/notices.js');
const Home = await import('../src/ui/screens/home.js');
const Docs = await import('../src/ui/screens/staff-docs.js');

test('sending urgent sets urgent and important, even when "important" was not ticked; an ordinary notice is not urgent', async () => {
  const { api } = await mk();
  const n = await urgentTo(api, [PA]);
  assert.equal(n.urgent, true);
  assert.equal(n.important, true);
  const plain = await api.notices.send(notice({ title: 'Plain one' }));
  assert.ok(!plain.urgent);
  assert.equal(plain.important, false);
  const rows = await api.notices.list();
  assert.equal(rows.find((r) => r.id === n.id).urgent, true);
  assert.equal(rows.find((r) => r.id === plain.id).urgent, false, 'list rows carry urgent as a boolean');
  assert.ok(rows.every((r) => typeof r.urgent === 'boolean'), 'older notices too');
});

test('a teacher can send urgent to the own programme, not to another programme or the whole school', async () => {
  const { api } = await mk();
  api.session.set(TEACHER);
  const n = await urgentTo(api, [PA], { title: 'Water supply off' });
  assert.equal(n.urgent, true);
  await assert.rejects(urgentTo(api, [PB]), { code: 'NOT_ALLOWED' });
  await assert.rejects(api.notices.send(notice({ urgent: true, audience: { scope: 'school' } })), { code: 'NOT_ALLOWED' });
  for (const who of [ACCOUNTANT, DRIVER, PARENT]) { api.session.set(who); await assert.rejects(urgentTo(api, [PA]), { code: 'NOT_ALLOWED' }, who); }
});

test('urgentUnread: a parent gets their unread urgent notices, newest first; one is gone once read, or withdrawn; others never appear', async () => {
  const { api, clk } = await mk();
  const a = await urgentTo(api, [PA], { title: 'First urgent' });
  clk.t += MIN;
  const b = await urgentTo(api, [PA], { title: 'Second urgent' });
  const td = await urgentTo(api, [TD], { title: 'Toddlers only' });
  const plain = await api.notices.send(notice({ title: 'Important only', important: true }));
  api.session.set(PARENT);
  let mine = await api.notices.urgentUnread();
  const ids = () => mine.map((n) => n.id);
  assert.ok(ids().indexOf(b.id) > -1 && ids().indexOf(b.id) < ids().indexOf(a.id), 'newest first');
  assert.ok(!ids().includes(td.id), 'a notice for another programme is not theirs');
  assert.ok(!ids().includes(plain.id), 'an important notice is not urgent');
  assert.ok(mine.every((n) => n.urgent && n.receipt && !n.receipt.readAt && n.receipt.guardianId === ME), 'the list() row shape, own receipt only');
  await api.notices.markRead(a.id);
  mine = await api.notices.urgentUnread();
  assert.ok(!ids().includes(a.id) && ids().includes(b.id));
  api.session.set(ADMIN);
  await api.notices.withdraw(b.id, 'Sent by mistake');
  api.session.set(PARENT);
  mine = await api.notices.urgentUnread();
  assert.ok(!ids().includes(b.id), 'a withdrawn notice is not shown as urgent');
});

test('call list: closed until 30 minutes after sending, open at exactly 30 minutes', async () => {
  const { api, clk } = await mk();
  const t0 = clk.t;
  const n = await urgentTo(api, [PA]);
  let u = await api.notices.unread(n.id);
  assert.equal(u.urgent, true);
  assert.equal(u.callListOpen, false);
  assert.equal(Date.parse(u.callListFrom) - Date.parse(n.createdAt), 30 * MIN, 'callListFrom = createdAt + 30 minutes');
  clk.t = t0 + 30 * MIN - 1000;
  assert.equal((await api.notices.unread(n.id)).callListOpen, false, 'one second before');
  clk.t = Date.parse(u.callListFrom);
  u = await api.notices.unread(n.id);
  assert.equal(u.callListOpen, true, 'at exactly 30 minutes');
  assert.ok(u.notRead.length > 0);
  assert.ok(u.notRead.every((r) => r.calledAt === null && r.calledByName === null && r.guardianName));
  clk.t = t0 + 300 * MIN;
  assert.equal((await api.notices.unread(n.id)).callListOpen, true);
});

test('an ordinary notice: unread() says not urgent and its follow-up list is open at once', async () => {
  const { api } = await mk();
  const n = await api.notices.send(notice({ title: 'Plain', important: true }));
  const u = await api.notices.unread(n.id);
  assert.equal(u.urgent, false);
  assert.equal(u.callListOpen, true);
  assert.ok(u.notRead.length > 0);
});

test('markCalled: refused before the list opens; then stamps who called and when; unmarkCalled clears it', async () => {
  const { api, clk } = await mk();
  const n = await urgentTo(api, [PA]);
  const g = (await api.notices.unread(n.id)).notRead[0].guardianId;
  await assert.rejects(api.notices.markCalled(n.id, g), { code: 'VALIDATION' }, 'before 30 minutes');
  clk.t += 31 * MIN;
  await api.notices.markCalled(n.id, g);
  let row = (await api.notices.unread(n.id)).notRead.find((r) => r.guardianId === g);
  assert.equal(Date.parse(row.calledAt), clk.t);
  assert.equal(row.calledByName, 'Kavita Exampleton');
  const others = (await api.notices.unread(n.id)).notRead.filter((r) => r.guardianId !== g);
  assert.ok(others.every((r) => r.calledAt === null), 'only that family');
  await api.notices.unmarkCalled(n.id, g);
  row = (await api.notices.unread(n.id)).notRead.find((r) => r.guardianId === g);
  assert.equal(row.calledAt, null);
  assert.equal(row.calledByName, null);
});

test('markCalled: not for an ordinary notice, not for a family that has read it, not for someone the notice was not sent to', async () => {
  const { api, clk } = await mk();
  const plain = await api.notices.send(notice({ title: 'Plain', important: true }));
  const n = await urgentTo(api, [PA]);
  clk.t += 45 * MIN;
  const g = (await api.notices.unread(plain.id)).notRead[0].guardianId;
  await assert.rejects(api.notices.markCalled(plain.id, g), { code: 'VALIDATION' }, 'not urgent');
  api.session.set(PARENT);
  await api.notices.markRead(n.id);
  api.session.set(ADMIN);
  assert.ok(!(await api.notices.unread(n.id)).notRead.some((r) => r.guardianId === ME), 'a family that read it leaves the call list');
  await assert.rejects(api.notices.markCalled(n.id, ME), { code: 'VALIDATION' }, 'already read');
  const td = await urgentTo(api, [TD]);
  clk.t += 45 * MIN;
  const stranger = outsider(api, (await api.notices.unread(td.id)).notRead, PA);
  await assert.rejects(api.notices.markCalled(n.id, stranger.guardianId), (e) => ['VALIDATION', 'NOT_FOUND'].includes(e.code), 'no receipt for this guardian');
  await assert.rejects(api.notices.markCalled('ntc-nothing', g), (e) => ['VALIDATION', 'NOT_FOUND'].includes(e.code));
});

test('markCalled: the teacher of the programme may; a teacher of another programme, a parent, the accountant and a driver may not', async () => {
  const { api, clk } = await mk();
  const n = await urgentTo(api, [TD]);
  clk.t += 31 * MIN;
  const target = outsider(api, (await api.notices.unread(n.id)).notRead, PB);
  assert.ok(target, 'a toddler family with no child in Primary B');
  for (const who of [TEACHER_PB, PARENT, ACCOUNTANT, DRIVER]) {
    api.session.set(who);
    await assert.rejects(api.notices.markCalled(n.id, target.guardianId), { code: 'NOT_ALLOWED' }, `${who} markCalled`);
    await assert.rejects(api.notices.unmarkCalled(n.id, target.guardianId), { code: 'NOT_ALLOWED' }, `${who} unmarkCalled`);
  }
  api.session.set('persona-stf-teacher-toddler');
  await api.notices.markCalled(n.id, target.guardianId);
  const row = (await api.notices.unread(n.id)).notRead.find((r) => r.guardianId === target.guardianId);
  assert.equal(row.calledByName, 'Rekha Mockrishnan');
  api.session.set(PARENT);
  await assert.rejects(api.notices.unread(n.id), { code: 'NOT_ALLOWED' }, 'a parent never reads the call list');
});

test('the sample data: one urgent notice to Primary A, its call list already open, read by some and one family marked called', async () => {
  const { api } = await mk();
  const seeded = (await api.notices.list()).filter((n) => n.urgent);
  assert.equal(seeded.length, 1);
  assert.deepEqual(seeded[0].audience, { scope: 'program', programIds: [PA] });
  const u = await api.notices.unread(seeded[0].id);
  assert.equal(u.callListOpen, true);
  assert.ok(u.counts.read > 0 && u.notRead.length > 0);
  assert.equal(u.notRead.filter((r) => r.calledAt).length, 1);
});

test('push rule: an urgent notice is pushed with "Urgent" in the title even when important was not ticked; a plain notice is not pushed', async () => {
  const { api } = await mk();
  let before = clone(api.getDb());
  const n = await api.notices.send(notice({ urgent: true, important: false }));
  const out = pushMessages('notices.send', before, api.getDb(), n);
  assert.equal(out.length, 1);
  assert.match(out[0].payload.title, /Urgent/);
  assert.equal(out[0].payload.url, `#/notices/${n.id}`);
  assert.ok(out[0].guardianIds.includes(ME));
  assert.deepEqual(out[0].purposes, ['push']);
  assert.ok(!JSON.stringify(out).includes('Heavy rain'), 'the body of the notice is never in a push');
  before = clone(api.getDb());
  const imp = await api.notices.send(notice({ title: 'Important only', important: true }));
  const out2 = pushMessages('notices.send', before, api.getDb(), imp);
  assert.equal(out2.length, 1);
  assert.ok(!/Urgent/.test(out2[0].payload.title));
  before = clone(api.getDb());
  const plain = await api.notices.send(notice({ title: 'Plain' }));
  assert.deepEqual(pushMessages('notices.send', before, api.getDb(), plain), []);
});

test("sender's notice: before 30 minutes the screen says when the call list opens and lists nobody", async () => {
  const { api, clk } = await mk();
  const n = await urgentTo(api, [PA]);
  clk.t += 10 * MIN;
  const from = (await api.notices.unread(n.id)).callListFrom;
  const html = await draw(api, ADMIN, Notices, { params: { id: n.id } });
  assert.match(html, /<h2[^>]*>Call list<\/h2>/);
  assert.ok(html.includes(`The call list opens at ${formatTime(from)}, 30 minutes after sending`));
  assert.ok(!/data-called=|href="tel:/.test(html), 'nobody to call yet');
  assert.match(html, /class="badge urgent">Urgent/);
  assert.ok(!/class="badge bad">Important/.test(html), 'Urgent replaces the Important badge');
});

test("sender's notice: after 30 minutes the call list has each unread family with children, a tel: link and Mark called; then 'Called by' with Undo", async () => {
  const { api, clk } = await mk();
  const n = await urgentTo(api, [PA]);
  clk.t += 30 * MIN;
  const u = await api.notices.unread(n.id);
  const first = u.notRead.find((r) => r.phone);
  let html = await draw(api, ADMIN, Notices, { params: { id: n.id } });
  assert.ok(html.includes(`Call list: not read yet (${u.notRead.length})`));
  for (const r of u.notRead) assert.ok(html.includes(`data-called="${r.guardianId}"`), r.guardianId);
  assert.ok(html.includes(first.guardianName) && html.includes(first.studentNames[0]));
  assert.ok(html.includes(`href="tel:${first.phone.replace(/[^\d+]/g, '')}"`), 'a tel: link with digits only');
  assert.ok(!html.includes('data-uncalled='));
  await api.notices.markCalled(n.id, first.guardianId);
  html = await until(async () => { const h = await draw(api, ADMIN, Notices, { params: { id: n.id } }); return h.includes('Called by') && h; });
  assert.ok(html.includes(`Called by Kavita Exampleton at ${formatTime(new Date(clk.t).toISOString())}`));
  assert.ok(html.includes(`data-uncalled="${first.guardianId}"`) && !html.includes(`data-called="${first.guardianId}"`));
  assert.match(html, />Undo</);
  // the class teacher gets the same list for the own programme
  const t = await draw(api, TEACHER, Notices, { params: { id: n.id } });
  assert.match(t, /Call list: not read yet/);
  assert.match(t, /data-called=/);
  // once everyone has read it
  for (const r of u.notRead) { api.session.set(`persona-${r.guardianId}`); await api.notices.markRead(n.id); }
  html = await until(async () => { const h = await draw(api, ADMIN, Notices, { params: { id: n.id } }); return h.includes('Nobody needs a call') && h; });
  assert.ok(!html.includes('data-called='));
});

test('an ordinary notice keeps the plain "Not read yet" list: Call links, no Mark called', async () => {
  const { api } = await mk();
  const n = await api.notices.send(notice({ title: 'Plain', important: true }));
  const html = await draw(api, ADMIN, Notices, { params: { id: n.id } });
  assert.match(html, /Not read yet \(\d+\)/);
  assert.match(html, /href="tel:\+?\d+"/);
  assert.ok(!/data-called=|Call list/.test(html));
  assert.match(html, /class="badge bad">Important/);
});

test('Urgent badge: on the list and the notice for staff and for parents; not on a withdrawn notice', async () => {
  const { api } = await mk();
  const n = await urgentTo(api, [PA], { title: 'Gate closed today' });
  const row = (h) => h.split('<li').find((x) => x.includes(`#/notices/${n.id}`)) || '';
  assert.match(row(await draw(api, ADMIN, Notices)), /class="badge urgent">Urgent<\/span> Gate closed today/);
  assert.match(row(await draw(api, PARENT, Notices)), /class="badge urgent">Urgent<\/span> Gate closed today/);
  assert.match(await draw(api, PARENT, Notices, { params: { id: n.id } }), /class="badge urgent">Urgent/);
  api.session.set(ADMIN);
  await api.notices.withdraw(n.id, 'Sent by mistake');
  assert.ok(!row(await until(async () => { const h = await draw(api, PARENT, Notices); return h.includes('Withdrawn') && h; })).includes('badge urgent'));
});

test("parent's home: unread urgent notices sit above everything, link to the notice, escape the title, and go once the notice is opened", async () => {
  const { api } = await mk();
  const n = await urgentTo(api, [PA], { title: `Closed ${EVIL}` });
  let html = await draw(api, PARENT, Home);
  const link = `<a class="urgent-note" href="#/notices/${n.id}">`;
  assert.ok(html.includes(link));
  assert.ok(html.indexOf(link) < html.indexOf('<h1>'), 'above the greeting');
  assert.ok(html.includes('Closed &quot;&gt;&lt;img src=x'));
  assert.ok(!html.includes('<img src=x'), 'the title is escaped');
  // opening the notice marks it read (the screen does that itself)
  await draw(api, PARENT, Notices, { params: { id: n.id } });
  html = await until(async () => { const h = await draw(api, PARENT, Home); return !h.includes(link) && h; });
  assert.ok(!html.includes('Closed &quot;'));
  // staff homes never carry it
  for (const who of [ADMIN, TEACHER]) assert.ok(!(await draw(api, who, Home)).includes('urgent-note'), who);
});

test("parent's home survives when the urgent list cannot be read (the rest of the page is still drawn)", async () => {
  const { api } = await mk();
  await urgentTo(api, [PA]);
  api.session.set(PARENT);
  const real = api.notices.urgentUnread;
  api.notices.urgentUnread = async () => { throw new Error('offline'); };
  try {
    const html = await draw(api, PARENT, Home);
    assert.match(html, /<h1>Hello/);
    assert.ok(!html.includes('urgent-note'));
  } finally { api.notices.urgentUnread = real; }
});

test('phone links are tel: only: no chat-app link or wording in the screen sources or in any rendered page', async () => {
  const banned = /wa\.me|whatsapp/i;
  for (const f of ['src/ui/screens/notices.js', 'src/ui/screens/home.js', 'src/ui/screens/staff-docs.js']) assert.ok(!banned.test(read(f)), f);
  const { api, clk } = await mk();
  const n = await urgentTo(api, [PA]);
  clk.t += 31 * MIN;
  const pages = [
    await draw(api, ADMIN, Notices), await draw(api, ADMIN, Notices, { params: { id: n.id } }), await draw(api, TEACHER, Notices, { params: { id: n.id } }),
    await draw(api, ADMIN, Home), await draw(api, TEACHER, Home), await draw(api, PARENT, Home),
    await draw(api, PARENT, Notices), await draw(api, PARENT, Notices, { params: { id: n.id } }),
    await draw(api, ADMIN, Docs), await draw(api, ADMIN, Docs, { query: { filter: 'missing' } }), await draw(api, TEACHER, Docs),
  ];
  for (const [i, h] of pages.entries()) assert.ok(!banned.test(h), `page ${i}`);
  assert.ok(pages[1].includes('href="tel:'), 'the call list uses tel: links');
});

test('compose form (source): an Urgent tick with its warning, sent as urgent: true', () => {
  const s = read('src/ui/screens/notices.js');
  assert.match(s, /<input type="checkbox" name="urgent"> Urgent<\/label>/);
  assert.ok(s.includes('Sent as a phone alert at once and shown at the top of every family’s home until read. Use for closures and safety messages only.'));
  assert.match(s, /v\.urgent === 'on' \? \{ urgent: true \} : \{\}/);
  assert.match(read('app.css'), /\.urgent-note \{[^}]*var\(--berry-soft\)[^}]*var\(--berry\)/);
  assert.ok(!/\.urgent-note[^}]*#[0-9a-fA-F]{3,8}/.test(read('app.css')), 'tokens only');
});

test('home rows for medicines: the teacher sees how many doses are due today; the parent has a "Medicines at school" link', async () => {
  const { api } = await mk();
  api.session.set(TEACHER);
  const due = (await api.medication.today()).due;
  const html = await draw(api, TEACHER, Home);
  if (due > 0) {
    assert.ok(html.includes(`${due} medicine dose${due === 1 ? '' : 's'} due today.`));
    assert.ok(html.includes('href="#/medication"'));
  } else assert.ok(!html.includes('due today'));
  api.session.set(TEACHER);
  const real = api.medication.today;
  api.medication.today = async () => ({ due: 3, recorded: 0, rows: [] });
  try { assert.ok((await draw(api, TEACHER, Home)).includes('3 medicine doses due today.')); } finally { api.medication.today = real; }
  api.medication.today = async () => { throw new Error('offline'); };
  try { assert.ok(!(await draw(api, TEACHER, Home)).includes('medicine dose')); } finally { api.medication.today = real; }
  assert.match(await draw(api, PARENT, Home), /<a class="btn sm" href="#\/medication">Medicines at school<\/a>/);
});
