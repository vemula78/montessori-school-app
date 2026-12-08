// Phase 4, admissions enquiries and the waitlist: the schema v8 migration, who may record and read enquiries (the office
// only), the pipeline and its activity log, waitlist positions and seats, Needs attention, "Admit" through the existing
// people.addStudent, retention of closed and idle enquiries (counts that add up), the screen and its escaping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend, migrate } from '../src/store/storage.js';
import { SCHEMA_VERSION, COLLECTIONS, V8_COLLECTIONS } from '../src/store/schema.js';
import { validateDb } from '../src/domain/validate.js';
import { retentionPlan, PURGEABLE, RETENTION_COVERAGE } from '../src/domain/retention.js';
import { SLICES, COMMANDS, execute, systemPersona } from '../src/domain/commands.js';
import { ENQUIRY_CLOSED_DAYS, KEEP_NOTE } from '../src/domain/admissions.js';
import { todayISO, addDays } from '../src/domain/dates.js';
import { href } from '../src/ui/router.js';

// The clock is pinned as tests/w3-medication.test.mjs pins it: the screens' todayISO() is Friday 02-Oct-2026.
const NOW = new Date(2026, 9, 2, 10, 0, 0);
{
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const TODAY = todayISO(NOW);
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', DRIVER = 'persona-stf-driver-1', PARENT = 'persona-grd-01';
const PA = 'prog-primary-a';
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
const as = (api, who) => { api.session.set(who); return api.admissions; };
const base = (over = {}) => ({ enquirerName: 'Meera Notrealsen', relationship: 'Mother', phone: '+91-90000-00591', email: 'meera.notrealsen@example.com', childFirstName: 'Tara',
  childDob: addDays(TODAY, -900), programId: PA, startMonth: '2027-06', source: 'phone', notes: 'Prefers mornings', ...over });
const refused = (code) => (e) => { assert.equal(e.code, code, `${e.code}: ${e.message}`); return true; };

const Screen = await import('../src/ui/screens/admissions.js');

test('schema v8: migrate v7 → v8 adds enquiries and the two inventory lists empty and changes nothing else; the seed is valid; no family export reads enquiries', () => {
  assert.equal(SCHEMA_VERSION, 11);
  assert.deepEqual(V8_COLLECTIONS, ['enquiries', 'inventoryItems', 'inventoryMovements']);
  for (const c of V8_COLLECTIONS) assert.ok(COLLECTIONS.includes(c));
  const v7 = buildSeed(NOW);
  for (const c of V8_COLLECTIONS) delete v7[c];
  v7.schemaVersion = 7;
  const before = JSON.stringify({ ...v7, schemaVersion: SCHEMA_VERSION });
  const m = migrate(structuredClone(v7));
  for (const c of V8_COLLECTIONS) { assert.deepEqual(m[c], [], c); delete m[c]; }
  assert.equal(JSON.stringify(m), before);
  assert.deepEqual(validateDb(buildSeed(NOW)).filter((v) => v.severity !== 'warning'), []);
  assert.deepEqual(SLICES.admissions.writes, ['enquiries']);
  assert.ok(!SLICES.export.reads.includes('enquiries'), 'enquirers are not app users: nothing a family exports');
  assert.ok(!SLICES.erasure.reads.includes('enquiries'));
});

test('record: the principal and the accountant add an enquiry; teachers, drivers and parents are refused every call', async () => {
  const api = await mkApi();
  const e = await as(api, ACCOUNTANT).save(base());
  assert.deepEqual([e.status, e.enquiredOn, e.phone, e.studentId], ['new', TODAY, '+91-90000-00591', null]);
  assert.equal((await as(api, ADMIN).get(e.id)).programName, 'Primary A');
  for (const who of [TEACHER, DRIVER, PARENT]) {
    await assert.rejects(as(api, who).save(base()), refused('NOT_ALLOWED'), who);
    await assert.rejects(as(api, who).list(), refused('NOT_ALLOWED'), who);
    await assert.rejects(as(api, who).get(e.id), refused('NOT_ALLOWED'), who);
    await assert.rejects(as(api, who).setStatus(e.id, { status: 'contacted' }), refused('NOT_ALLOWED'), who);
  }
  // the audit row names no one: ids, programme and source only
  api.session.set(ACCOUNTANT);
  const row = (await api.audit.list({ entity: 'enquiry' })).find((r) => r.entityId === e.id);
  assert.ok(row, 'the accountant reads enquiry audit rows');
  assert.ok(!/Meera|Notrealsen|Tara|00591/.test(row.summary), row.summary);
});

test('record: the phone, date of birth, programme, start month and source are checked; an enquiry date cannot be in the future', async () => {
  const api = await mkApi();
  const a = as(api, ADMIN);
  for (const [over, what] of [[{ phone: '12345' }, 'phone'], [{ childDob: addDays(TODAY, 1) }, 'dob'], [{ programId: 'prog-none' }, 'programme'], [{ startMonth: '2027-13' }, 'month'],
    [{ source: 'billboard' }, 'source'], [{ email: 'not-an-email' }, 'email'], [{ enquirerName: 'X' }, 'name'], [{ enquiredOn: addDays(TODAY, 1) }, 'future date'], [{ extra: 1 }, 'unknown field']]) {
    await assert.rejects(a.save(base(over)), refused('VALIDATION'), what);
  }
});

test('pipeline: a first call moves a new enquiry to contacted; a visit needs its date and time; "admitted" only through Admit; a declined one can be reopened', async () => {
  const api = await mkApi();
  const a = as(api, ADMIN);
  const e = await a.save(base());
  const c = await a.addActivity(e.id, { kind: 'call', text: 'Called back' });
  assert.equal(c.status, 'contacted');
  assert.deepEqual(c.activity.map((x) => x.kind), ['call', 'status']);
  await assert.rejects(a.setStatus(e.id, { status: 'visitBooked' }), refused('VALIDATION'));
  const v = await a.setStatus(e.id, { status: 'visitBooked', visitDate: TODAY, visitTime: '11:30' });
  assert.deepEqual([v.status, v.visitDate, v.visitTime], ['visitBooked', TODAY, '11:30']);
  await assert.rejects(a.setStatus(e.id, { status: 'admitted' }), refused('VALIDATION'));
  await assert.rejects(a.setStatus(e.id, { status: 'enrolled' }), refused('VALIDATION'));
  await assert.rejects(a.addActivity(e.id, { kind: 'email', text: 'x' }), refused('VALIDATION'));
  const d = await a.setStatus(e.id, { status: 'declined', note: 'Moving away' });
  assert.equal(d.closedOn, TODAY);
  const r = await a.setStatus(e.id, { status: 'contacted' });
  assert.equal(r.closedOn, null, 'reopened before it was deleted');
});

test('waitlist and seats: positions follow the enquiry date; seats = capacity − children − seats offered; the capacity is set on the programme', async () => {
  const api = await mkApi();
  const a = as(api, ADMIN);
  const late = await a.save(base({ childFirstName: 'Late', enquiredOn: addDays(TODAY, -1), startMonth: '2027-07' }));
  const early = await a.save(base({ childFirstName: 'Early', enquiredOn: addDays(TODAY, -40), startMonth: '2027-07' }));
  for (const e of [late, early]) await a.setStatus(e.id, { status: 'waitlisted' });
  const w = await a.waitlist({ programId: PA, startMonth: '2027-07' });
  assert.deepEqual(w.map((x) => [x.position, x.childFirstName]), [[1, 'Early'], [2, 'Late']]);
  const seed = (await a.waitlist({ programId: PA })).length;
  assert.ok(seed >= 4, 'every month: the seed\'s two plus these two');
  api.session.set(ADMIN);
  await api.setup.saveProgram({ id: PA, capacity: 30 });
  const s = (await a.seats()).find((x) => x.programId === PA);
  const kids = api.getDb().students.filter((x) => x.programId === PA && x.status === 'active').length;
  const offered = api.getDb().enquiries.filter((x) => x.programId === PA && x.status === 'offered').length;
  assert.deepEqual([s.capacity, s.active, s.offered, s.free], [30, kids, offered, 30 - kids - offered]);
  assert.equal(s.waitlisted, seed);
  await assert.rejects(api.setup.saveProgram({ id: PA, capacity: 0 }), refused('VALIDATION'));
  await api.setup.saveProgram({ id: PA, capacity: '' });
  assert.equal((await a.seats()).find((x) => x.programId === PA).free, null, 'seats not set');
});

test('attention: visits booked for today, and new enquiries not contacted within 2 days', async () => {
  const api = await mkApi();
  const a = as(api, ADMIN);
  const before = await a.attention();
  await a.save(base({ enquiredOn: addDays(TODAY, -2) }));
  await a.save(base({ enquiredOn: addDays(TODAY, -1) })); // not yet two days
  const v = await a.save(base());
  await a.setStatus(v.id, { status: 'visitBooked', visitDate: TODAY, visitTime: '15:00' });
  const after = await a.attention();
  assert.deepEqual([after.notContacted - before.notContacted, after.visitsToday - before.visitsToday], [1, 1]);
  assert.equal(after.total, after.visitsToday + after.notContacted);
  await assert.rejects(as(api, TEACHER).attention(), refused('NOT_ALLOWED'));
});

test('admit: the existing people.addStudent adds the child and parent; the enquiry keeps only the link; the accountant cannot admit', async () => {
  const api = await mkApi();
  const e = await as(api, ADMIN).save(base());
  const nKids = api.getDb().students.length, nG = api.getDb().guardians.length;
  const draft = await api.admissions.admitDraft(e.id);
  assert.deepEqual([draft.firstName, draft.program, draft.guardian1Name, draft.guardian1Phone], ['Tara', PA, 'Meera Notrealsen', '+91-90000-00591']);
  await assert.rejects(as(api, ACCOUNTANT).admit(e.id, { ...draft, admissionNo: 'ADM-W4-1', lastName: 'Notrealsen' }), refused('NOT_ALLOWED'));
  const r = await as(api, ADMIN).admit(e.id, { ...draft, admissionNo: 'ADM-W4-1', lastName: 'Notrealsen' });
  const d = api.getDb();
  assert.equal(d.students.length, nKids + 1);
  assert.equal(d.guardians.length, nG + 1);
  assert.ok(d.auditLog.some((x) => x.entity === 'student' && x.action === 'admit' && x.entityId === r.student.id), 'the people command\'s own audit row');
  const kept = d.enquiries.find((x) => x.id === e.id);
  assert.deepEqual([kept.status, kept.studentId, kept.enquirerName, kept.phone, kept.email, kept.childFirstName, kept.notes, kept.activity.length], ['admitted', r.student.id, '', '', '', '', '', 0]);
  assert.deepEqual(validateDb(d).filter((v) => v.severity !== 'warning'), []);
  await assert.rejects(api.admissions.admit(e.id, { ...draft, admissionNo: 'ADM-W4-2', lastName: 'Notrealsen' }), refused('VALIDATION'));
  await assert.rejects(api.admissions.setStatus(e.id, { status: 'contacted' }), refused('VALIDATION'));
  // admitting goes through the people command (not a copy of its rules): a duplicate admission number is refused by it
  const e2 = await api.admissions.save(base({ childFirstName: 'Other' }));
  await assert.rejects(api.admissions.admit(e2.id, { ...draft, firstName: 'Other', admissionNo: 'ADM-W4-1', lastName: 'Notrealsen' }), refused('VALIDATION'));
  assert.equal(api.getDb().enquiries.find((x) => x.id === e2.id).status, 'new');
  assert.equal(COMMANDS['admissions.markAdmitted'].slice, 'admissions');
});

test('retention: declined or withdrawn 30 days after closing, or untouched for 12 months; admitted ones are kept; requested = deleted + skipped', () => {
  const db = buildSeed(NOW);
  const ctxAt = (role, id, today) => ({ actor: { role, id }, now: `${today}T05:00:00.000Z`, today });
  const ids = db.enquiries.map((e) => e.id);
  const declined = db.enquiries.find((e) => e.status === 'declined');
  const idle = db.enquiries.find((e) => e.status === 'waitlisted');
  idle.updatedOn = addDays(TODAY, -400);
  const admitted = db.enquiries.find((e) => e.status === 'offered');
  Object.assign(admitted, { status: 'admitted', studentId: db.students[0].id, enquirerName: '', relationship: '', phone: '', email: '', childFirstName: '', notes: '', activity: [], updatedOn: addDays(TODAY, -800) });
  const due = (t) => retentionPlan(db, t).enquiries.deletes.enquiries || [];
  assert.deepEqual(due(TODAY), [idle.id], 'the idle one at once; the declined one is not yet 30 days closed');
  const later = addDays(declined.closedOn, ENQUIRY_CLOSED_DAYS);
  assert.deepEqual([...due(later)].sort(), [declined.id, idle.id].sort());
  assert.ok(!due(addDays(TODAY, 900)).includes(admitted.id), 'an admitted enquiry keeps its link');
  assert.ok(PURGEABLE.includes('enquiries') && SLICES.retention.reads.includes('enquiries'));
  assert.match(RETENTION_COVERAGE.enquiries, /30 days.*12 months/);
  // the nightly step asks for both and one that is not due; the command re-checks each
  const keep = ids.find((id) => id !== declined.id && id !== idle.id && id !== admitted.id);
  const sys = systemPersona('cron');
  const r = execute('retention.purge', db, [{ deletes: { enquiries: [declined.id, idle.id, keep] } }], ctxAt('system', 'cron', later), sys);
  assert.deepEqual([r.requested, r.deleted.enquiries, r.skipped], [3, 2, 1]);
  assert.equal(r.requested, r.expired + r.deleted.enquiries + r.skipped);
  assert.equal(db.enquiries.length, ids.length - 2);
  assert.ok(db.enquiries.some((e) => e.id === keep) && db.enquiries.some((e) => e.id === admitted.id));
  const preview = execute('retention.preview', db, [], ctxAt('admin', 'stf-principal', later), { role: 'admin', staffId: 'stf-principal', studentIds: [], programIds: [] });
  assert.equal(preview.enquiries.due, 0);
});

test('screen: the list with filters, the detail with the log, the status actions and the "what we keep" note; the waitlist with seats', async () => {
  const api = await mkApi();
  const e = await as(api, ADMIN).save(base());
  await api.admissions.addActivity(e.id, { kind: 'call', text: 'Spoke to the mother' });
  const listHtml = await draw(api, ADMIN, Screen);
  assert.match(listHtml, /Add an enquiry/);
  assert.match(listHtml, /data-filter="status"/);
  assert.match(listHtml, /Tara/);
  const detail = await draw(api, ACCOUNTANT, Screen, { id: e.id });
  assert.match(detail, /What we keep, and for how long/);
  assert.ok(detail.includes('30 days later'), 'the note says how long');
  assert.match(detail, /Spoke to the mother/);
  assert.match(detail, /data-act="status"/);
  assert.doesNotMatch(detail, /data-act="admit"/, 'the accountant has no Admit button');
  assert.match(await draw(api, ADMIN, Screen, { id: e.id }), /data-act="admit"/);
  const wl = await draw(api, ADMIN, Screen, { view: 'waitlist' });
  assert.match(wl, /Waitlist and seats/);
  assert.match(wl, /Position 1/);
  assert.match(wl, /Seats not set/);
  assert.ok(KEEP_NOTE.length > 50);
});

test('escaping: an enquirer name, child name, note and log entry with markup never reach the page unescaped', async () => {
  const api = await mkApi();
  const e = await as(api, ADMIN).save(base({ enquirerName: `A ${EVIL}`, childFirstName: `B${EVIL}`.slice(0, 40), notes: EVIL, relationship: `R ${EVIL}`.slice(0, 40) }));
  await api.admissions.addActivity(e.id, { kind: 'note', text: EVIL });
  await api.admissions.setStatus(e.id, { status: 'waitlisted' });
  for (const html of [await draw(api, ADMIN, Screen), await draw(api, ADMIN, Screen, { id: e.id }), await draw(api, ADMIN, Screen, { view: 'waitlist' })]) {
    assert.ok(!html.includes('<img'), 'no raw markup');
    assert.match(html, /&lt;img|&quot;&gt;/);
  }
});

test('UI source, route and menu: the screen imports only the shared helpers; Admissions is for the principal and the accountant only', async () => {
  const s = read('src/ui/screens/admissions.js');
  assert.ok(!/__APP_CONFIG__|remote\.js|supabase|fetch\(|localStorage|#[0-9a-fA-F]{3,8}\b/i.test(s));
  for (const i of [...s.matchAll(/from '([^']+)'/g)].map((m) => m[1])) assert.ok(/(^|\/)components\.js$/.test(i), `imports ${i}`);
  assert.match(read('src/ui/app.js'), /pattern: '\/admissions', roles: \['admin', 'accountant'\]/);
  const { navFor } = await import('../src/ui/shell.js');
  for (const r of ['admin', 'accountant']) assert.ok(navFor(r).some((i) => i.path === '/admissions'), r);
  for (const r of ['teacher', 'driver', 'parent']) assert.ok(!navFor(r).some((i) => i.path === '/admissions'), r);
});

test('home: the principal\'s Needs attention lists visits today and enquiries not contacted within 2 days', async () => {
  const api = await mkApi();
  await as(api, ADMIN).save(base({ enquiredOn: addDays(TODAY, -3) }));
  const v = await api.admissions.save(base());
  await api.admissions.setStatus(v.id, { status: 'visitBooked', visitDate: TODAY, visitTime: '12:00' });
  const Home = await import('../src/ui/screens/home.js');
  const html = await draw(api, ADMIN, Home);
  assert.match(html, /admissions visits? booked for today/);
  assert.match(html, /enquir(y|ies) not contacted within 2 days/);
});
