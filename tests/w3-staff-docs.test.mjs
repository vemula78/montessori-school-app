// Staff documents with expiry reminders: the rules through the api (last 4 characters only, dates, remove, expiry states,
// the missing driving licence), who sees what, the audit log, the screen for the principal and for other staff, the home row.
// Clock: as tests/hr-leave-ui.test.mjs, NOW is the real date (the screens read todayISO()) and the api is pinned to that same instant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { todayISO, addDays } from '../src/domain/dates.js';
import { href } from '../src/ui/router.js';

const NOW = new Date();
const TODAY = todayISO(NOW);
const ADMIN = 'persona-stf-principal', TEACHER = 'persona-stf-teacher-pa', ACCOUNTANT = 'persona-stf-accountant';
const DRIVER = 'persona-stf-driver-1', PARENT = 'persona-grd-01';
const STAFF_OF = { [TEACHER]: 'stf-teacher-pa', [ACCOUNTANT]: 'stf-accountant', [DRIVER]: 'stf-driver-1' };
const EVIL = '"><img src=x onerror=alert(1)>';
const FULL_REF = 'CERT/KA-01/XY/4821'; // an invented reference; only "4821" may ever be kept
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
const asAdmin = async () => { const api = await mkApi(); api.session.set(ADMIN); return api; };
const doc = (over = {}) => ({ staffId: 'stf-teacher-pb', type: 'firstAid', issuedOn: addDays(TODAY, -100), expiresOn: addDays(TODAY, 200), note: '', ...over });
const rowOf = async (api, id) => (await api.staffDocs.list({})).rows.find((r) => r.id === id);

const Docs = await import('../src/ui/screens/staff-docs.js');
const Home = await import('../src/ui/screens/home.js');

test('reference number: only the last 4 characters are kept: not in the saved row, the whole database or the audit log', async () => {
  const api = await asAdmin();
  const saved = await api.staffDocs.save(doc({ reference: FULL_REF, note: 'Renewed at the camp' }));
  assert.match(saved.id, /^sdc-/);
  assert.equal(saved.refLast4, '4821');
  const stored = api.getDb().staffDocuments.find((d) => d.id === saved.id);
  assert.equal(stored.refLast4, '4821');
  assert.ok(!('reference' in stored), 'no reference field on the stored row');
  const whole = JSON.stringify(api.getDb());
  assert.ok(!whole.includes(FULL_REF) && !whole.includes('XY/4821') && !whole.includes('KA-01'), 'the full number is nowhere in the database');
  const audit = JSON.stringify(await api.audit.list({}));
  assert.ok(!audit.includes(FULL_REF) && !audit.includes('XY/4821') && !audit.includes('KA-01'), 'nor in the audit log');
  assert.ok(!JSON.stringify(await api.staffDocs.list({})).includes('KA-01'));
});

test('a short reference is kept as typed; an edit without a reference keeps the stored last 4, a new one replaces it', async () => {
  const api = await asAdmin();
  const a = await api.staffDocs.save(doc({ reference: '77' }));
  assert.equal(a.refLast4, '77');
  const b = await api.staffDocs.save(doc({ reference: FULL_REF, type: 'training' }));
  await api.staffDocs.save({ id: b.id, staffId: b.staffId, type: 'training', issuedOn: b.issuedOn, expiresOn: b.expiresOn, note: 'Checked' });
  let row = await rowOf(api, b.id);
  assert.equal(row.refLast4, '4821');
  assert.equal(row.note, 'Checked');
  await api.staffDocs.save({ id: b.id, staffId: b.staffId, type: 'training', reference: 'NEW-000-9034', issuedOn: b.issuedOn, expiresOn: b.expiresOn, note: 'Checked' });
  row = await rowOf(api, b.id);
  assert.equal(row.refLast4, '9034');
  assert.ok(!JSON.stringify(api.getDb()).includes('NEW-000'));
  assert.equal((await api.staffDocs.save(doc({ type: 'other' }))).refLast4, '', 'no reference at all is allowed');
});

test('dates and fields are checked: issued in the future, expiry before issue, a long note, an unknown type or person', async () => {
  const api = await asAdmin();
  await assert.rejects(api.staffDocs.save(doc({ issuedOn: addDays(TODAY, 1) })), { code: 'VALIDATION' }, 'issued tomorrow');
  await assert.rejects(api.staffDocs.save(doc({ issuedOn: addDays(TODAY, -10), expiresOn: addDays(TODAY, -11) })), { code: 'VALIDATION' }, 'expires before it was issued');
  await assert.rejects(api.staffDocs.save(doc({ issuedOn: 'yesterday' })), { code: 'VALIDATION' });
  await assert.rejects(api.staffDocs.save(doc({ note: 'x'.repeat(201) })), { code: 'VALIDATION' });
  await assert.rejects(api.staffDocs.save(doc({ type: 'passport' })), { code: 'VALIDATION' });
  await assert.rejects(api.staffDocs.save(doc({ staffId: 'stf-nobody' })), (e) => ['VALIDATION', 'NOT_FOUND'].includes(e.code));
  // the edges that are allowed: issued today, expiring on the day of issue, no dates at all
  await api.staffDocs.save(doc({ issuedOn: TODAY, expiresOn: TODAY }));
  const bare = await api.staffDocs.save(doc({ issuedOn: null, expiresOn: null, type: 'other' }));
  assert.equal((await rowOf(api, bare.id)).state, 'noExpiry');
  assert.equal((await rowOf(api, bare.id)).daysLeft, null);
});

test('remove keeps the row, marked removed, and takes it off every list', async () => {
  const api = await asAdmin();
  const before = api.getDb().staffDocuments.length;
  const d = await api.staffDocs.save(doc({ reference: FULL_REF }));
  await api.staffDocs.remove(d.id);
  const stored = api.getDb().staffDocuments.find((x) => x.id === d.id);
  assert.equal(api.getDb().staffDocuments.length, before + 1, 'the row is still there');
  assert.equal(stored.status, 'removed');
  assert.ok(stored.removedAt && stored.removedBy);
  assert.equal(await rowOf(api, d.id), undefined);
  api.session.set('persona-stf-teacher-pb');
  assert.ok(!(await api.staffDocs.mine()).rows.some((r) => r.id === d.id), 'nor on the person\'s own list');
  api.session.set(ADMIN);
  await assert.rejects(api.staffDocs.remove('sdc-nothing'), (e) => ['NOT_FOUND', 'VALIDATION'].includes(e.code));
});

test('expiry states at the boundaries: yesterday expired; today, +1 and +30 expiring; +31 valid', async () => {
  const api = await asAdmin();
  const mk = async (n) => (await api.staffDocs.save(doc({ expiresOn: addDays(TODAY, n), type: 'training' }))).id;
  const ids = { y: await mk(-1), t: await mk(0), one: await mk(1), d30: await mk(30), d31: await mk(31) };
  const { rows, today } = await api.staffDocs.list({});
  assert.equal(today, TODAY);
  const st = (id) => { const r = rows.find((x) => x.id === id); return [r.state, r.daysLeft]; };
  assert.deepEqual(st(ids.y), ['expired', -1]);
  assert.deepEqual(st(ids.t), ['expiring', 0], 'a document that expires today is still valid today');
  assert.deepEqual(st(ids.one), ['expiring', 1]);
  assert.deepEqual(st(ids.d30), ['expiring', 30]);
  assert.deepEqual(st(ids.d31), ['valid', 31]);
  const expiring = (await api.staffDocs.list({ filter: 'expiring' })).rows.map((r) => r.id);
  const expired = (await api.staffDocs.list({ filter: 'expired' })).rows.map((r) => r.id);
  assert.ok([ids.t, ids.one, ids.d30].every((id) => expiring.includes(id)) && !expiring.includes(ids.y) && !expiring.includes(ids.d31));
  assert.ok(expired.includes(ids.y) && !expired.includes(ids.t));
});

test('the list is soonest expiry first, the counts match the filters, and attention() adds them up', async () => {
  const api = await asAdmin();
  const all = await api.staffDocs.list({});
  assert.ok(all.rows.length >= 3, 'sample documents');
  assert.ok(all.rows.every((r) => r.status === 'active' && r.staffName && r.typeLabel));
  const dated = all.rows.filter((r) => r.expiresOn).map((r) => r.expiresOn);
  assert.deepEqual(dated, [...dated].sort(), 'soonest expiry first');
  assert.equal(all.counts.all, all.rows.length);
  assert.equal(all.counts.expired, all.rows.filter((r) => r.state === 'expired').length);
  assert.equal(all.counts.expiring, all.rows.filter((r) => r.state === 'expiring').length);
  assert.equal(all.counts.missing, all.missing.length);
  assert.ok(all.counts.expired >= 1 && all.counts.expiring >= 1 && all.counts.missing >= 1, 'the sample data has one of each');
  for (const f of ['expired', 'expiring']) assert.equal((await api.staffDocs.list({ filter: f })).rows.length, all.counts[f], f);
  const miss = await api.staffDocs.list({ filter: 'missing' });
  assert.deepEqual(miss.rows, []);
  assert.equal(miss.missing.length, all.counts.missing);
  const one = await api.staffDocs.list({ staffId: all.rows[0].staffId });
  assert.ok(one.rows.length && one.rows.every((r) => r.staffId === all.rows[0].staffId));
  const att = await api.staffDocs.attention();
  assert.deepEqual(att, { expired: all.counts.expired, expiring: all.counts.expiring, missing: all.counts.missing, total: all.counts.expired + all.counts.expiring + all.counts.missing });
});

test('missing driving licence: an active driver with none (or only an expired one) is listed, and is gone once a valid licence is saved', async () => {
  const api = await asAdmin();
  const { missing } = await api.staffDocs.list({ filter: 'missing' });
  assert.ok(missing.length >= 1);
  const m = missing[0];
  assert.equal(m.typeKey, 'drivingLicence');
  assert.equal(m.typeLabel, 'Driving licence');
  assert.equal(api.getDb().staff.find((s) => s.id === m.staffId).role, 'driver');
  assert.ok(m.staffName);
  const stillMissing = async () => (await api.staffDocs.list({ filter: 'missing' })).missing.some((x) => x.staffId === m.staffId);
  await api.staffDocs.save(doc({ staffId: m.staffId, type: 'firstAid' }));
  assert.ok(await stillMissing(), 'another kind of document does not count');
  const old = await api.staffDocs.save(doc({ staffId: m.staffId, type: 'drivingLicence', issuedOn: addDays(TODAY, -800), expiresOn: addDays(TODAY, -1) }));
  assert.ok(await stillMissing(), 'an expired licence does not count');
  const good = await api.staffDocs.save(doc({ staffId: m.staffId, type: 'drivingLicence', expiresOn: TODAY }));
  assert.ok(!(await stillMissing()), 'a licence valid today counts');
  await api.staffDocs.remove(good.id);
  assert.ok(await stillMissing(), 'a removed licence does not count');
  await api.staffDocs.remove(old.id);
  // teachers are never "missing" a driving licence
  assert.ok((await api.staffDocs.list({ filter: 'missing' })).missing.every((x) => x.staffRole === 'driver'));
});

test('types() and staffChoices(): the six kinds with their labels; active staff with their role', async () => {
  const api = await asAdmin();
  assert.deepEqual((await api.staffDocs.types()).map((t) => t.key), ['firstAid', 'policeVerification', 'drivingLicence', 'medicalFitness', 'training', 'other']);
  assert.equal((await api.staffDocs.types()).find((t) => t.key === 'policeVerification').label, 'Police verification');
  const people = await api.staffDocs.staffChoices();
  assert.ok(people.some((p) => p.id === 'stf-driver-1' && p.role === 'driver' && p.name));
  assert.ok(people.every((p) => api.getDb().staff.find((s) => s.id === p.id).active !== false));
});

test('visibility: a teacher, the accountant and a driver read only their own documents and are refused the list and every write', async () => {
  const api = await asAdmin();
  const target = (await api.staffDocs.list({})).rows[0];
  for (const [who, staffId] of Object.entries(STAFF_OF)) {
    api.session.set(ADMIN);
    const own = await api.staffDocs.save(doc({ staffId, type: 'medicalFitness', reference: FULL_REF, note: `Own row ${staffId}` }));
    api.session.set(who);
    const mine = await api.staffDocs.mine();
    assert.equal(mine.today, TODAY);
    assert.ok(mine.rows.some((r) => r.id === own.id && r.refLast4 === '4821' && r.state === 'valid'), `${who} sees the own row`);
    assert.ok(mine.rows.every((r) => r.staffId === staffId), `${who} never sees a colleague's row`);
    await assert.rejects(api.staffDocs.list({}), { code: 'NOT_ALLOWED' }, `${who} list`);
    await assert.rejects(api.staffDocs.list({ staffId }), { code: 'NOT_ALLOWED' }, `${who} list of own id`);
    await assert.rejects(api.staffDocs.attention(), { code: 'NOT_ALLOWED' }, `${who} attention`);
    await assert.rejects(api.staffDocs.staffChoices(), { code: 'NOT_ALLOWED' }, `${who} staffChoices`);
    await assert.rejects(api.staffDocs.save(doc({ staffId })), { code: 'NOT_ALLOWED' }, `${who} save`);
    await assert.rejects(api.staffDocs.save({ id: own.id, ...doc({ staffId, note: 'mine now' }) }), { code: 'NOT_ALLOWED' }, `${who} edit`);
    await assert.rejects(api.staffDocs.remove(own.id), { code: 'NOT_ALLOWED' }, `${who} remove`);
    await assert.rejects(api.staffDocs.remove(target.id), { code: 'NOT_ALLOWED' }, `${who} remove another`);
  }
  // the principal's own documents are on mine() too
  api.session.set(ADMIN);
  assert.ok((await api.staffDocs.mine()).rows.every((r) => r.staffId === 'stf-principal'));
});

test('a parent is refused everything', async () => {
  const api = await asAdmin();
  const id = (await api.staffDocs.list({})).rows[0].id;
  api.session.set(PARENT);
  for (const f of ['mine', 'attention', 'staffChoices']) await assert.rejects(api.staffDocs[f](), { code: 'NOT_ALLOWED' }, f);
  await assert.rejects(api.staffDocs.list({}), { code: 'NOT_ALLOWED' });
  await assert.rejects(api.staffDocs.save(doc()), { code: 'NOT_ALLOWED' });
  await assert.rejects(api.staffDocs.remove(id), { code: 'NOT_ALLOWED' });
});

test('audit log: every save and remove is recorded for the principal; the accountant does not read staffDocument rows', async () => {
  const api = await asAdmin();
  const d = await api.staffDocs.save(doc({ reference: FULL_REF, note: 'A private note' }));
  await api.staffDocs.remove(d.id);
  const rows = (await api.audit.list({})).filter((r) => r.entity === 'staffDocument');
  assert.ok(rows.filter((r) => r.entityId === d.id).length >= 2, 'save and remove are both audited');
  assert.ok(!JSON.stringify(rows).includes('A private note'), 'the note is not copied into the audit summary');
  api.session.set(ACCOUNTANT);
  const acc = await api.audit.list({});
  assert.ok(acc.length > 0, 'the accountant still reads the rest of the log');
  assert.ok(!acc.some((r) => r.entity === 'staffDocument'));
  assert.deepEqual(await api.audit.list({ entity: 'staffDocument' }), []);
});

test('screen, principal: filter chips with counts, every row with name, role, type, masked number, dates, state, Edit and Remove', async () => {
  const api = await asAdmin();
  const d = await api.staffDocs.save(doc({ reference: FULL_REF, expiresOn: addDays(TODAY, 12), note: 'Booked the refresher' }));
  const { counts } = await api.staffDocs.list({});
  const html = await until(async () => { const h = await draw(api, ADMIN, Docs); return h.includes('Booked the refresher') && h; });
  assert.match(html, /<h1>Staff documents<\/h1>/);
  for (const [k, label] of [['all', 'All'], ['expiring', 'Expiring in 30 days'], ['expired', 'Expired'], ['missing', 'Missing']]) {
    assert.ok(html.includes(`href="#/staff-documents?filter=${k}"`), `chip link ${k}`);
    assert.ok(html.includes(`${label} (${counts[k]})`), `chip count ${k}`);
  }
  assert.match(html, /aria-current="page">All \(/);
  assert.match(html, /Sameer Testwala <small>Teacher<\/small> &middot; First aid/);
  assert.match(html, /Number ends in &bull;&bull;&bull;&bull;4821/);
  assert.ok(!html.includes('KA-01'));
  assert.match(html, /Expires in 12 days/);
  assert.match(html, /Expired \d+ days? ago/);
  assert.match(html, /class="badge ok">Valid/);
  assert.match(html, new RegExp(`data-act="edit" data-id="${d.id}"`));
  assert.match(html, new RegExp(`data-act="remove" data-id="${d.id}"`));
  assert.match(html, /data-act="add">Add a document/);
  assert.ok(!/type="file"/.test(html), 'no file input');
});

test('screen, principal: the Expired and Expiring filters show only those rows; Missing lists the driver with no valid licence', async () => {
  const api = await asAdmin();
  const expired = await draw(api, ADMIN, Docs, { filter: 'expired' });
  assert.match(expired, /aria-current="page">Expired \(/);
  assert.match(expired, /class="badge bad">Expired/);
  assert.ok(!/class="badge ok">Valid/.test(expired) && !/Expires in/.test(expired));
  const expiring = await draw(api, ADMIN, Docs, { filter: 'expiring' });
  assert.match(expiring, /Expires (in \d+ days?|today)/);
  assert.ok(!/class="badge bad">Expired/.test(expiring) && !/class="badge ok">Valid/.test(expiring));
  const m = (await api.staffDocs.list({ filter: 'missing' })).missing[0];
  const missing = await draw(api, ADMIN, Docs, { filter: 'missing' });
  assert.ok(missing.includes(m.staffName));
  assert.match(missing, /No valid driving licence on record/);
  assert.match(missing, new RegExp(`data-act="add" data-staff="${m.staffId}" data-type="drivingLicence"`));
  api.session.set(ADMIN);
  for (const x of (await api.staffDocs.list({ filter: 'missing' })).missing) await api.staffDocs.save(doc({ staffId: x.staffId, type: 'drivingLicence' }));
  const none = await until(async () => { const h = await draw(api, ADMIN, Docs, { filter: 'missing' }); return h.includes('Nothing missing') && h; });
  assert.match(none, /Missing \(0\)/);
  // an unknown filter in the address falls back to All
  assert.match(await draw(api, ADMIN, Docs, { filter: 'everything' }), /aria-current="page">All \(/);
});

test('screen, other staff: "My documents" is read-only (no Edit, Remove or Add), says the principal keeps the list, shows only own rows', async () => {
  const api = await asAdmin();
  await api.staffDocs.save(doc({ staffId: 'stf-teacher-pa', type: 'policeVerification', reference: FULL_REF, note: 'Teacher PA own note' }));
  await api.staffDocs.save(doc({ staffId: 'stf-teacher-pb', type: 'training', note: 'Colleague only note' }));
  const html = await until(async () => { const h = await draw(api, TEACHER, Docs); return h.includes('Teacher PA own note') && h; });
  assert.match(html, /<h1>My documents<\/h1>/);
  assert.match(html, /The principal keeps this list/);
  assert.match(html, /Police verification/);
  assert.match(html, /&bull;&bull;&bull;&bull;4821/);
  assert.ok(!html.includes('Colleague only note'), 'never a colleague\'s row');
  assert.ok(!/data-act=|>Edit<|>Remove<|Add a document|<select|<input/.test(html), 'no buttons or form');
  assert.ok(!html.includes('filter='), 'no filter chips');
  for (const who of [ACCOUNTANT, DRIVER]) assert.match(await draw(api, who, Docs), /<h1>My documents<\/h1>/, who);
  // someone with nothing on record
  api.session.set(ADMIN);
  for (const r of (await api.staffDocs.list({ staffId: 'stf-accountant' })).rows) await api.staffDocs.remove(r.id);
  assert.match(await until(async () => { const h = await draw(api, ACCOUNTANT, Docs); return h.includes('No documents on record') && h; }), /The principal has not added any document for you yet/);
});

test('escaping: a note with markup is shown as text on both views', async () => {
  const api = await asAdmin();
  await api.staffDocs.save(doc({ staffId: 'stf-teacher-pa', note: `Note ${EVIL}`, reference: '<b>9' }));
  for (const who of [ADMIN, TEACHER]) {
    const html = await until(async () => { const h = await draw(api, who, Docs); return h.includes('Note &quot;&gt;&lt;img') && h; });
    assert.ok(!html.includes('<img src=x'), who);
    assert.ok(!html.includes('<b>9'), who);
  }
});

test("principal's home: one Needs attention row with the count (and the missing ones), linking to the expiring filter; gone when nothing is due", async () => {
  const api = await asAdmin();
  const att = await api.staffDocs.attention();
  assert.ok(att.total > 0 && att.missing > 0 && att.expired + att.expiring > 0);
  const n = att.expired + att.expiring;
  let html = await draw(api, ADMIN, Home);
  assert.ok(html.includes(`${n} staff document${n === 1 ? '' : 's'} expired or expiring within 30 days, ${att.missing} missing`), 'the row text');
  assert.ok(html.includes('href="#/staff-documents?filter=expiring"'));
  // clear everything: remove the due documents, give each driver a licence
  const all = await api.staffDocs.list({});
  for (const r of all.rows.filter((x) => x.state === 'expired' || x.state === 'expiring')) await api.staffDocs.remove(r.id);
  for (const m of (await api.staffDocs.list({ filter: 'missing' })).missing) await api.staffDocs.save(doc({ staffId: m.staffId, type: 'drivingLicence' }));
  assert.equal((await api.staffDocs.attention()).total, 0);
  html = await until(async () => { const h = await draw(api, ADMIN, Home); return !h.includes('staff-documents') && h; });
  assert.ok(!/staff documents? expired/.test(html));
  // only a missing licence: the row says so without "0 staff documents"
  const lic = (await api.staffDocs.list({})).rows.find((r) => r.type === 'drivingLicence');
  await api.staffDocs.remove(lic.id);
  html = await until(async () => { const h = await draw(api, ADMIN, Home); return h.includes('staff-documents') && h; });
  assert.ok(!html.includes('0 staff documents'));
  assert.match(html, /1 driver with no valid driving licence on record/);
  // other roles' homes never ask for it
  for (const who of [TEACHER, ACCOUNTANT, DRIVER]) assert.ok(!(await draw(api, who, Home)).includes('staff-documents'), who);
});

test('route and menu: /staff-documents is for the four staff roles, never for parents', async () => {
  assert.match(read('src/ui/app.js'), /pattern: '\/staff-documents', roles: \['admin', 'teacher', 'accountant', 'driver'\]/);
  const { navFor } = await import('../src/ui/shell.js');
  for (const r of ['admin', 'teacher', 'accountant', 'driver']) assert.ok(navFor(r).some((i) => i.path === '/staff-documents'), r);
  assert.ok(!navFor('parent').some((i) => i.path === '/staff-documents'));
});

test('UI source: the screen imports only the components, has no file input, no network and no colour literal', () => {
  const s = read('src/ui/screens/staff-docs.js');
  assert.ok(!/__APP_CONFIG__|remote\.js|supabase|fetch\(|#[0-9a-fA-F]{3,8}\b/i.test(s));
  assert.ok(!/type="file"|FileReader|uploadFile/.test(s), 'no file is ever taken');
  for (const m of s.matchAll(/from '([^']+)'/g)) assert.ok(/(^|\/)(components|dates)\.js$/.test(m[1]), `imports ${m[1]}`);
  assert.match(s, /Only the last 4 characters are kept/);
});
