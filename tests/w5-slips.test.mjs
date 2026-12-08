// Phase 5, permission slips and RSVP: who asks whom (a teacher: own programmes only), the parent's answer per child
// (changeable until the reply-by date), the per-child table with tel: links for no reply (never a messaging app), the
// visibility per role, retention and export of the answers, the screens and their escaping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { RETENTION_COVERAGE } from '../src/domain/retention.js';
import { guardianExport } from '../src/domain/export.js';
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
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', TEACHER_TD = 'persona-stf-teacher-toddler', DRIVER = 'persona-stf-driver-1';
const G01 = 'persona-grd-01', G02 = 'persona-grd-02', G03 = 'persona-grd-03';
const PA = 'prog-primary-a', TD = 'prog-toddler';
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

async function mkApi(clock = () => NOW) {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock });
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
const as = (api, who) => { api.session.set(who); return api.slips; };
const refused = (code) => (e) => { assert.equal(e.code, code, `${e.code}: ${e.message}`); return true; };
const ask = { title: 'Nature walk (test)', details: '', kind: 'permission', replyBy: addDays(TODAY, 3), eventDate: addDays(TODAY, 5) };

test('create: the principal asks the whole school or programmes; a teacher only their own programmes; others never', async () => {
  const api = await mkApi();
  assert.deepEqual((await as(api, ADMIN).create({ ...ask, programIds: [] })).programIds, []);
  assert.deepEqual((await as(api, TEACHER).create({ ...ask, programIds: [PA] })).programIds, [PA]);
  await assert.rejects(as(api, TEACHER).create({ ...ask, programIds: [] }), refused('NOT_ALLOWED'), 'not the whole school');
  await assert.rejects(as(api, TEACHER).create({ ...ask, programIds: [TD] }), refused('NOT_ALLOWED'), 'not another programme');
  for (const who of [ACCOUNTANT, DRIVER, G02]) await assert.rejects(as(api, who).create({ ...ask, programIds: [] }), refused('NOT_ALLOWED'), who);
  for (const b of [{ replyBy: addDays(TODAY, -1) }, { kind: 'vote' }, { title: 'x' }, { replyBy: addDays(TODAY, 9) }, { programIds: ['prog-none'] }]) {
    await assert.rejects(as(api, ADMIN).create({ ...ask, programIds: [], ...b }), refused('VALIDATION'), JSON.stringify(b));
  }
});

test('answers: a parent answers per child the request goes to; changes until the reply-by date; not after it, not once closed; RSVP counts 0 to 10', async () => {
  const api = await mkApi();
  const sl = await as(api, TEACHER).create({ ...ask, programIds: [PA] });
  await assert.rejects(as(api, G02).reply({ slipId: sl.id, studentId: 'stu-03', answer: 'yes' }), refused('NOT_FOUND'), 'grd-02\'s toddler is not asked');
  await assert.rejects(as(api, G01).reply({ slipId: sl.id, studentId: 'stu-04', answer: 'yes' }), refused('NOT_ALLOWED'), 'not grd-01\'s child');
  await assert.rejects(as(api, G02).reply({ slipId: sl.id, studentId: 'stu-04', answer: 'maybe' }), refused('VALIDATION'));
  const a = await as(api, G02).reply({ slipId: sl.id, studentId: 'stu-04', answer: 'yes' });
  assert.equal(a.id, `slr-${sl.id}-stu-04`);
  const b = await as(api, G02).reply({ slipId: sl.id, studentId: 'stu-04', answer: 'no' });
  assert.equal(b.answer, 'no');
  assert.equal(b.changes, 1);
  assert.equal(api.getDb().slipReplies.filter((r) => r.slipId === sl.id).length, 1, 'one answer per child, the latest wins');
  await assert.rejects(as(api, TEACHER).reply({ slipId: sl.id, studentId: 'stu-04', answer: 'yes' }), refused('NOT_ALLOWED'));
  const rsvp = await as(api, ADMIN).create({ ...ask, kind: 'rsvp', programIds: [] });
  await assert.rejects(as(api, G02).reply({ slipId: rsvp.id, studentId: 'stu-03', attending: 11 }), refused('VALIDATION'));
  assert.equal((await as(api, G02).reply({ slipId: rsvp.id, studentId: 'stu-03', attending: 3, note: 'Grandparents too (test)' })).attending, 3);
  await as(api, ADMIN).close(rsvp.id);
  await assert.rejects(as(api, G02).reply({ slipId: rsvp.id, studentId: 'stu-03', attending: 1 }), refused('VALIDATION'), 'closed');
  await assert.rejects(as(api, TEACHER).close(rsvp.id), refused('NOT_ALLOWED'), 'only the principal or the teacher who asked');
  const late = await mkApi(() => new Date(NOW.getTime() + 4 * 86400e3));
  const seedSlip = (await as(late, G01).list()).find((s) => s.programIds.length === 0);
  assert.ok(seedSlip.open, 'reply by is inclusive');
  const later = await mkApi(() => new Date(NOW.getTime() + 9 * 86400e3));
  const lateSlip = (await as(later, G01).list()).find((s) => s.programIds.length === 0); // ids differ per seed build
  assert.equal(lateSlip.open, false);
  await assert.rejects(as(later, G01).reply({ slipId: lateSlip.id, studentId: 'stu-02', answer: 'yes' }), refused('VALIDATION'), 'after the reply-by date');
});

test('the per-child table: yes / no / no reply with the family\'s phones (tel:) for no reply; a teacher sees only their own children', async () => {
  const api = await mkApi();
  const school = (await as(api, ADMIN).list()).find((s) => s.programIds.length === 0);
  const t = await as(api, ADMIN).table(school.id);
  assert.equal(t.counts.children, api.getDb().students.filter((s) => s.status === 'active').length);
  assert.deepEqual([t.counts.yes, t.counts.no, t.counts.replied], [2, 1, 3]);
  assert.equal(t.counts.replied + t.counts.noReply, t.counts.children, 'the counts add up');
  const none = t.rows.find((r) => !r.at);
  assert.ok(none.phones.length > 0 && none.phones.every((p) => /^\+91-90000-00\d{3}$/.test(p.phone)));
  assert.ok(t.rows.filter((r) => r.at).every((r) => r.phones.length === 0), 'a family that answered is not listed to call');
  const tt = await as(api, TEACHER).table(school.id);
  assert.ok(tt.rows.every((r) => r.programId === PA));
  const mod = await import('../src/ui/screens/slips.js');
  const html = await draw(api, ADMIN, mod, { id: school.id });
  assert.match(html, /href="tel:\+919000000\d{3}"/);
  assert.doesNotMatch(html, /wa\.me|whatsapp/i);
  for (const f of ['src/ui/screens/slips.js', 'src/domain/slips.js']) assert.doesNotMatch(read(f), /wa\.me|whatsapp/i, f);
  assert.match(html, /data-act="print"/);
});

test('visibility: a parent reads only requests that go to their children, and their own answers; the accountant and drivers nothing', async () => {
  const api = await mkApi();
  const td = await as(api, TEACHER_TD).create({ ...ask, programIds: [TD] });
  assert.ok(!(await as(api, G01).list()).some((s) => s.id === td.id), 'grd-01 has no toddler');
  const g2 = (await as(api, G02).list()).find((s) => s.id === td.id);
  assert.deepEqual(g2.children.map((c) => c.studentId), ['stu-03'], 'only the asked child');
  const school = (await as(api, G01).list()).find((s) => s.programIds.length === 0);
  const mine = school.children.find((c) => c.studentId === 'stu-01').reply;
  assert.equal(mine.answer, 'no');
  assert.ok(!JSON.stringify(await as(api, G01).list()).includes('grd-02'), 'no other family\'s answer');
  assert.ok((await as(api, TEACHER_TD).list()).every((s) => !s.programIds.length || s.programIds.includes(TD)));
  for (const who of [ACCOUNTANT, DRIVER]) await assert.rejects(as(api, who).list(), refused('NOT_ALLOWED'), who);
  assert.ok((await as(api, G01).awaitingMe()).length >= 0);
  assert.ok((await as(api, G03).awaitingMe()).some((s) => s.id === school.id), 'grd-03 has not answered the whole-school request');
});

test('retention and export: answers follow the attendance period (requests are kept: no child data); the family export holds the family\'s answers with the request', () => {
  assert.equal(RETENTION_COVERAGE.slipReplies, 'attendance');
  assert.match(RETENTION_COVERAGE.slips, /^kept/);
  const db = buildSeed(NOW);
  const ex = guardianExport(db, 'grd-02');
  assert.equal(ex.permissionSlipAnswers.length, 3);
  assert.ok(ex.permissionSlipAnswers.every((a) => a.request && a.request.title));
  assert.deepEqual(guardianExport(db, 'grd-04').permissionSlipAnswers, []);
});

test('screens: every value escaped; a parent gets Yes/No or an RSVP button per child; staff see the counts', async () => {
  const api = await mkApi();
  const sl = await as(api, ADMIN).create({ ...ask, title: `${EVIL} walk`, details: EVIL, programIds: [] });
  await as(api, G02).reply({ slipId: sl.id, studentId: 'stu-04', answer: 'yes' });
  const mod = await import('../src/ui/screens/slips.js');
  for (const [who, q] of [[ADMIN, {}], [ADMIN, { id: sl.id }], [TEACHER, {}], [G02, {}]]) {
    const html = await draw(api, who, mod, q);
    assert.doesNotMatch(html, /<img src=x/, who);
    assert.match(html, /&lt;img src=x/, who);
  }
  const parent = await draw(api, G02, mod);
  assert.match(parent, /data-answer="yes"/);
  assert.match(parent, /data-rsvp="1"/);
  assert.ok(read('src/ui/app.js').includes("pattern: '/slips'"));
});

test('audit: a reply\'s audit row never carries the answer or the RSVP count (the accountant reads slip audit rows, not the answers)', async () => {
  const api = await mkApi();
  const sl = await as(api, TEACHER).create({ ...ask, programIds: [PA] });
  await as(api, G02).reply({ slipId: sl.id, studentId: 'stu-04', answer: 'yes' });
  await as(api, G02).reply({ slipId: sl.id, studentId: 'stu-04', answer: 'no' });
  const rsvp = await as(api, ADMIN).create({ ...ask, kind: 'rsvp', programIds: [] });
  await as(api, G02).reply({ slipId: rsvp.id, studentId: 'stu-03', attending: 3 });
  const rows = api.getDb().auditLog.filter((a) => a.entity === 'slip' && /^reply/.test(a.action));
  assert.equal(rows.filter((a) => a.entityId === sl.id || a.entityId === rsvp.id).length, 3);
  for (const a of rows) assert.doesNotMatch(a.summary, /\byes\b|\bno\b|attending|\b3\b/i, a.summary);
});
