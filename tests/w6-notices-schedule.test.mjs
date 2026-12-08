// Phase 6B: scheduled notices. sendAt is an IST date and time on a quarter hour, in the future; urgent notices are never
// scheduled. Until it goes out a draft is its author's and the principals' alone (no receipts, so no family sees it; other
// staff do not list it). The author or a principal edits or cancels it. notices.sendDue sends every due draft exactly once
// (receipts, sentAt, an audit row); a rerun sends nothing. The demo runs sendDue on load and from the notices screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend, migrate, DB_KEY, OLD_DB_KEYS } from '../src/store/storage.js';
import { SCHEMA_VERSION, V10_COLLECTIONS, COLLECTIONS } from '../src/store/schema.js';
import { validateDb } from '../src/domain/validate.js';
import { COMMANDS, systemPersona } from '../src/domain/commands.js';
import { scheduleInstant, sendDueNotices, isScheduledDraft } from '../src/domain/messaging.js';
import { pushMessages } from '../supabase/functions/_shared/notify.js';
import { href } from '../src/ui/router.js';

const NOW = new Date(Date.UTC(2026, 9, 2, 5, 0, 0)); // 10:30 IST, Friday 02-Oct-2026
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', TEACHER_PB = 'persona-stf-teacher-pb', DRIVER = 'persona-stf-driver-1';
const G02 = 'persona-grd-02';
const PA = 'prog-primary-a', PB = 'prog-primary-b';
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

function clockAt(d) { let t = d.getTime(); const c = () => new Date(t); c.set = (x) => { t = x.getTime(); }; return c; }
async function mkApi(clock = clockAt(NOW)) {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock });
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
const later = { title: 'Fake test: sports day kit', body: 'Bring a water bottle (test).', audience: { scope: 'program', programIds: [PA] }, sendAt: '2026-10-02T16:15' };

test('schema v10: migrate v9 → v10 adds noticeStaffReceipts and contactRequests empty, nothing else; the seed is valid; demo key v11', () => {
  assert.equal(SCHEMA_VERSION, 11);
  assert.deepEqual(V10_COLLECTIONS, ['noticeStaffReceipts', 'contactRequests']);
  for (const c of V10_COLLECTIONS) assert.ok(COLLECTIONS.includes(c), c);
  assert.equal(DB_KEY, 'montessori.db.v12', 'v12 followed (Phase 7A)');
  assert.ok(OLD_DB_KEYS.includes('montessori.db.v10'));
  const seed = buildSeed(NOW);
  assert.deepEqual(validateDb(seed), []);
  const v9 = structuredClone(seed);
  for (const c of V10_COLLECTIONS) delete v9[c];
  v9.schemaVersion = 9;
  const m = migrate(structuredClone(v9));
  assert.equal(m.schemaVersion, 11, 'and on to v11 (its lists are already in the seed)');
  for (const c of V10_COLLECTIONS) { assert.deepEqual(m[c], [], c); delete m[c]; }
  m.schemaVersion = 9;
  assert.deepEqual(m, v9, 'nothing else changed');
});

test('the seed: one scheduled notice (a future time, no receipts) for the demo', () => {
  const seed = buildSeed(NOW);
  const drafts = seed.notices.filter(isScheduledDraft);
  assert.equal(drafts.length, 1);
  assert.ok(Date.parse(drafts[0].sendAt) > NOW.getTime());
  assert.equal(seed.noticeReceipts.filter(r => r.noticeId === drafts[0].id).length, 0);
});

test('sendAt: IST wall time on a quarter hour, in the future; urgent notices are never scheduled', () => {
  assert.equal(scheduleInstant('2026-10-02T16:15', NOW.toISOString()), '2026-10-02T10:45:00.000Z');
  for (const [v, re] of [['2026-10-02T16:10', /quarter hour/], ['2026-10-02T10:30', /future/], ['2026-10-02T10:15', /future/], ['tomorrow', /date and time/], ['2026-02-30T09:00', /real date/]]) {
    assert.throws(() => scheduleInstant(v, NOW.toISOString()), re, v);
  }
});

test('schedule: the principal any audience, a teacher their own programme only; urgent refused; no receipts until it goes out', async () => {
  const api = await mkApi();
  api.session.set(TEACHER);
  const n = await api.notices.send(later);
  assert.equal(n.sendAt, '2026-10-02T10:45:00.000Z');
  assert.equal(n.sentAt, null);
  assert.equal(api.getDb().noticeReceipts.filter(r => r.noticeId === n.id).length, 0);
  await assert.rejects(api.notices.send({ ...later, audience: { scope: 'program', programIds: [PB] } }), refused('NOT_ALLOWED'));
  await assert.rejects(api.notices.send({ ...later, audience: { scope: 'school' } }), refused('NOT_ALLOWED'));
  api.session.set(ADMIN);
  await assert.rejects(api.notices.send({ ...later, urgent: true }), refused('VALIDATION'));
  const s = await api.notices.send({ ...later, audience: { scope: 'school' }, sendAt: '2026-10-03T08:00' });
  assert.equal(s.sendAt, '2026-10-03T02:30:00.000Z');
  api.session.set(ACCOUNTANT);
  await assert.rejects(api.notices.send({ ...later, audience: { scope: 'school' } }), refused('NOT_ALLOWED'));
});

test('a draft is visible only to its author and the principals: not in any list of parents, other teachers or the accountant', async () => {
  const api = await mkApi();
  api.session.set(TEACHER);
  const n = await api.notices.send(later);
  assert.ok((await api.notices.scheduled()).some(x => x.id === n.id), 'author');
  assert.ok(!(await api.notices.list()).some(x => x.id === n.id), 'drafts are not in the sent list');
  api.session.set(ADMIN);
  assert.ok((await api.notices.scheduled()).some(x => x.id === n.id), 'principal');
  for (const who of [TEACHER_PB, ACCOUNTANT, G02, DRIVER]) {
    api.session.set(who);
    assert.ok(!(await api.notices.list()).some(x => x.id === n.id), who);
  }
  api.session.set(TEACHER_PB);
  assert.ok(!(await api.notices.scheduled()).some(x => x.id === n.id));
  await assert.rejects(api.notices.cancelScheduled(n.id), refused('NOT_FOUND'));
  await assert.rejects(api.notices.recipients(n.id), refused('NOT_FOUND'));
  api.session.set(G02);
  await assert.rejects(api.notices.scheduled(), refused('NOT_ALLOWED'));
  // the audit row of a draft is its own entity (principal-only in SQL, 0016)
  assert.ok(api.getDb().auditLog.some(a => a.entity === 'scheduledNotice' && a.entityId === n.id && a.action === 'schedule'));
});

test('edit and cancel: the author or a principal, before it goes out; a draft is never corrected or withdrawn', async () => {
  const api = await mkApi();
  api.session.set(TEACHER);
  const n = await api.notices.send(later);
  const e = await api.notices.editScheduled(n.id, { title: 'Fake test: changed', sendAt: '2026-10-02T17:00' });
  assert.deepEqual([e.title, e.sendAt], ['Fake test: changed', '2026-10-02T11:30:00.000Z']);
  await assert.rejects(api.notices.editScheduled(n.id, { audience: { scope: 'program', programIds: [PB] } }), refused('NOT_ALLOWED'));
  await assert.rejects(api.notices.editScheduled(n.id, { sendAt: '2026-10-02T09:00' }), refused('VALIDATION'));
  await assert.rejects(api.notices.correct(n.id, { body: 'x', reason: 'typo' }), refused('VALIDATION'));
  await assert.rejects(api.notices.withdraw(n.id, 'no'), refused('VALIDATION'));
  api.session.set(ADMIN);
  const c = await api.notices.cancelScheduled(n.id);
  assert.ok(c.cancelledAt);
  await assert.rejects(api.notices.cancelScheduled(n.id), refused('VALIDATION'));
  await assert.rejects(api.notices.editScheduled(n.id, { title: 'again' }), refused('VALIDATION'));
  assert.ok(!(await api.notices.scheduled()).some(x => x.id === n.id));
});

test('sendDue: every due draft exactly once (receipts, sentAt, createdAt = sent); a rerun sends nothing; a cancelled one never goes', async () => {
  const clock = clockAt(NOW);
  const api = await mkApi(clock);
  api.session.set(ADMIN);
  const a = await api.notices.send({ ...later, important: true });
  const b = await api.notices.send({ ...later, title: 'Fake test: later still', sendAt: '2026-10-02T18:00' });
  const c = await api.notices.send({ ...later, title: 'Fake test: cancelled', sendAt: '2026-10-02T16:15' });
  await api.notices.cancelScheduled(c.id);
  assert.deepEqual(await api.notices.sendDue(), { count: 0 }, 'nothing due yet');
  clock.set(new Date(Date.UTC(2026, 9, 2, 10, 50)));
  assert.deepEqual(await api.notices.sendDue(), { count: 1 });
  const db = api.getDb();
  const sent = db.notices.find(x => x.id === a.id);
  assert.equal(sent.sentAt, '2026-10-02T10:50:00.000Z');
  assert.equal(sent.createdAt, sent.sentAt);
  assert.ok(sent.draftedAt < sent.sentAt);
  const receipts = db.noticeReceipts.filter(r => r.noticeId === a.id).length;
  assert.ok(receipts > 0);
  assert.deepEqual(await api.notices.sendDue(), { count: 0 }, 'a rerun sends nothing');
  assert.equal(api.getDb().noticeReceipts.filter(r => r.noticeId === a.id).length, receipts, 'no second set of receipts');
  assert.ok(!api.getDb().notices.find(x => x.id === c.id).sentAt, 'cancelled stays unsent');
  assert.ok(isScheduledDraft(api.getDb().notices.find(x => x.id === b.id)));
  api.session.set(G02);
  assert.ok((await api.notices.list()).some(x => x.id === a.id), 'the family now has it');
  assert.equal(api.getDb().auditLog.filter(x => x.entity === 'notice' && x.entityId === a.id && x.action === 'send').length, 1);
});

test('sendDue is the system\'s alone; the push for an important scheduled notice is the normal one', () => {
  const db = buildSeed(NOW);
  for (const role of ['admin', 'teacher', 'parent']) assert.throws(() => COMMANDS['notices.sendDue'].authorize({ role, studentIds: [], programIds: [] }, db, []), { code: 'NOT_ALLOWED' });
  COMMANDS['notices.sendDue'].authorize(systemPersona('cron'), db, []);
  const n = { id: 'ntc-t-push', title: 'Fake test push', body: 'x', audience: { scope: 'school' }, requiresAck: false, important: true, createdBy: 'stf-principal',
    createdAt: NOW.toISOString(), sendAt: NOW.toISOString(), sentAt: null };
  db.notices.push(n);
  const before = structuredClone(db);
  const r = sendDueNotices(db, { actor: { role: 'system', id: 'cron' }, now: new Date(NOW.getTime() + 60000).toISOString(), today: '2026-10-02' });
  const msgs = pushMessages('notices.sendDue', before, db, r);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].payload.tag, 'notice-ntc-t-push');
  assert.ok(msgs[0].guardianIds.length > 0);
  assert.deepEqual(sendDueNotices(db, { actor: { role: 'system', id: 'cron' }, now: new Date(NOW.getTime() + 120000).toISOString(), today: '2026-10-02' }).count, 0);
});

test('the demo sends due drafts on load', async () => {
  const be = memoryBackend();
  const clock = clockAt(NOW);
  const api = createApi({ backend: be, sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock });
  await api.ready();
  api.session.set(ADMIN);
  const n = await api.notices.send(later);
  clock.set(new Date(Date.UTC(2026, 9, 2, 11, 0)));
  const again = createApi({ backend: be, sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock });
  await again.ready();
  assert.ok(again.getDb().notices.find(x => x.id === n.id).sentAt);
});

test('screen: "Send later" on the compose form; the Scheduled list with Edit and Cancel for the author; every value escaped', async () => {
  const mod = await import('../src/ui/screens/notices.js');
  const api = await mkApi();
  api.session.set(TEACHER);
  await api.notices.send({ ...later, title: `Fake ${EVIL}` });
  const html = await draw(api, TEACHER, mod);
  assert.match(html, /Send later/);
  assert.match(html, /Scheduled/);
  assert.match(html, /data-act="edit-scheduled"/);
  assert.match(html, /data-act="cancel-scheduled"/);
  assert.ok(!html.includes(EVIL), 'escaped');
  const other = await draw(api, TEACHER_PB, mod);
  assert.ok(!other.includes('Fake &quot;'), 'another teacher does not see it');
  assert.ok(!read('src/ui/screens/notices.js').includes('wa.me'), 'no messaging-app links');
});

test('0016 and cron-trips: drafts are hidden by RLS, cron-trips runs noticesDue every 15 minutes', () => {
  const sql = read('supabase/migrations/0016_scheduled_notices_circulars_contact_requests.sql');
  assert.match(sql, /'cron-trips'/);
  assert.match(sql, /"steps":\["trips","photosCleanup","noticesDue"\]/);
  assert.match(sql, /doc->>'sendAt' is null or doc->>'sentAt' is not null/);
  const cron = read('supabase/functions/cron-daily/index.ts');
  assert.match(cron, /'noticesDue'/);
  assert.match(cron, /runCommand\('notices\.sendDue'/);
  assert.match(cron, /fanOut\('notices\.sendDue'/);
});
