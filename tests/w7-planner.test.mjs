// Phase 7A: the weekly lesson planner (slice learning, staff only). A teacher plans, for a week (Monday to Saturday) and their
// own programme, which presentations to give which children, starting from the next-lessons suggestions. "Given" records
// through the existing progress.record command (one progress event, once) and marks the item done. Items not given are
// offered on the next week's plan, never copied. Parents, the accountant and drivers never read a plan. Retention: with the
// child's progress records (observations period); never in a family export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { guardianExport } from '../src/domain/export.js';
import { retentionPlan, purgeRetention, PURGEABLE, RETENTION_COVERAGE } from '../src/domain/retention.js';
import { COMMANDS, SLICES } from '../src/domain/commands.js';
import { mondayOf, planId, weekDays } from '../src/domain/planner.js';
import { addDays } from '../src/domain/dates.js';
import { diffChanges } from '../supabase/functions/_shared/slices.js';
import { href } from '../src/ui/router.js';

const NOW = new Date(Date.UTC(2026, 9, 2, 5, 0, 0)); // Friday 02-Oct-2026
{
  // The clock is pinned as tests/w3-medication.test.mjs pins it: the screens' todayISO() is Friday 02-Oct-2026.
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const TODAY = '2026-10-02';
const WEEK = '2026-09-28';
const PA = 'prog-primary-a', PB = 'prog-primary-b';
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant', TEACHER = 'persona-stf-teacher-pa', TEACHER_PB = 'persona-stf-teacher-pb';
const DRIVER = 'persona-stf-driver-1', G02 = 'persona-grd-02';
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
async function draw(api, who, mod, query = {}, params = {}) {
  api.session.set(who);
  const ctx = { api, persona: api.session.current(), query, params, el: fake(), get db() { return api.getDb(); },
    go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {} };
  await mod.render(ctx);
  return ctx.el.innerHTML;
}
const unseen = (db, sid) => db.presentations.find(p => p.active && !db.progressEvents.some(e => e.studentId === sid && e.presentationId === p.id) && !db.lessonPlans.some(i => i.studentId === sid && i.presentationId === p.id));

test('weeks: Monday to Saturday; a Sunday belongs to the week before; ids name the week, child and presentation', () => {
  assert.equal(mondayOf(TODAY), WEEK);
  assert.equal(mondayOf('2026-10-04'), WEEK, 'Sunday');
  assert.equal(mondayOf('2026-10-05'), '2026-10-05');
  assert.deepEqual(weekDays(WEEK), ['2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03']);
  assert.equal(planId(WEEK, 'stu-04', 'pres-001'), 'pln-2026-09-28-stu-04-pres-001');
});

test('the seed: this week\'s Primary A plan with some lessons given (each with its progress record); last week\'s lesson not given is offered', async () => {
  const api = await mkApi();
  api.session.set(TEACHER);
  const w = await api.planner.week({ programId: PA });
  assert.equal(w.week, WEEK);
  assert.deepEqual(w.days.length, 6);
  const given = w.items.filter(i => i.status === 'given');
  assert.ok(given.length >= 2 && w.items.some(i => i.status === 'planned'));
  const db = api.getDb();
  for (const i of given) assert.ok(db.progressEvents.some(e => e.id === i.progressEventId && e.studentId === i.studentId && e.presentationId === i.presentationId));
  assert.equal(w.notYetGiven.length, 1, 'last week\'s lesson not given is offered, not copied');
  assert.ok(!w.items.some(i => i.studentId === w.notYetGiven[0].studentId && i.presentationId === w.notYetGiven[0].presentationId));
});

test('add: the programme\'s teachers and the principal; active children of the programme, active presentations, a day inside the week; counts add up', async () => {
  const api = await mkApi();
  const db = api.getDb();
  const p1 = unseen(db, 'stu-06');
  api.session.set(TEACHER);
  await assert.rejects(api.planner.add({ programId: PB, week: WEEK, items: [{ studentId: 'stu-06', presentationId: p1.id }] }), refused('NOT_ALLOWED'), 'not their programme');
  await assert.rejects(api.planner.add({ programId: PA, week: '2026-09-29', items: [{ studentId: 'stu-06', presentationId: p1.id }] }), refused('VALIDATION'), 'a Monday');
  await assert.rejects(api.planner.add({ programId: PA, week: '2026-11-30', items: [{ studentId: 'stu-06', presentationId: p1.id }] }), refused('VALIDATION'), 'at most four weeks ahead');
  await assert.rejects(api.planner.add({ programId: PA, week: WEEK, items: [] }), refused('VALIDATION'));
  const pbChild = db.students.find(s => s.programId === PB && s.status === 'active');
  await assert.rejects(api.planner.add({ programId: PA, week: WEEK, items: [{ studentId: pbChild.id, presentationId: p1.id }] }), refused('VALIDATION'), 'a child of this programme');
  await assert.rejects(api.planner.add({ programId: PA, week: WEEK, items: [{ studentId: 'stu-06', presentationId: p1.id, day: '2026-10-04' }] }), refused('VALIDATION'), 'Sunday is outside Mon–Sat');
  const r = await api.planner.add({ programId: PA, week: WEEK, items: [{ studentId: 'stu-06', presentationId: p1.id, day: '2026-10-02' }, { studentId: 'stu-06', presentationId: p1.id }] });
  assert.deepEqual([r.inputRows, r.added, r.alreadyPlanned], [2, 1, 1]);
  const again = await api.planner.add({ programId: PA, week: WEEK, items: [{ studentId: 'stu-06', presentationId: p1.id }] });
  assert.deepEqual([again.added, again.alreadyPlanned], [0, 1], 'never twice in a week');
  for (const who of [ACCOUNTANT, DRIVER, G02]) {
    api.session.set(who);
    await assert.rejects(api.planner.add({ programId: PA, week: WEEK, items: [{ studentId: 'stu-06', presentationId: p1.id }] }), refused('NOT_ALLOWED'), who);
  }
  api.session.set(ADMIN);
  const a = await api.planner.add({ programId: PB, week: WEEK, items: [{ studentId: pbChild.id, presentationId: unseen(db, pbChild.id).id }] });
  assert.equal(a.added, 1, 'the principal plans any room');
});

test('Given: one progress event through progress.record (status: the next after the child\'s latest), the item marked done; never twice; not ahead', async () => {
  const api = await mkApi();
  const db = api.getDb();
  const item = db.lessonPlans.find(i => i.week === WEEK && i.status === 'planned');
  const before = db.progressEvents.filter(e => e.studentId === item.studentId && e.presentationId === item.presentationId).length;
  api.session.set(TEACHER_PB);
  await assert.rejects(api.planner.give(item.id), refused('NOT_ALLOWED'), 'another programme');
  api.session.set(TEACHER);
  await assert.rejects(api.planner.give(item.id, { date: '2026-10-05' }), refused('VALIDATION'), 'not ahead / inside the week');
  await assert.rejects(api.planner.give(item.id, { date: '2026-09-21' }), refused('VALIDATION'), 'inside its week');
  const out = await api.planner.give(item.id, { note: 'Worked with it for ten minutes (test).' });
  assert.equal(out.item.status, 'given');
  assert.equal(out.item.progressEventId, out.event.id);
  assert.equal(out.event.status, 'introduced');
  assert.equal(out.event.date, TODAY);
  const after = api.getDb().progressEvents.filter(e => e.studentId === item.studentId && e.presentationId === item.presentationId);
  assert.equal(after.length, before + 1, 'one progress event');
  assert.ok(api.getDb().auditLog.some(x => x.entity === 'progress' && x.entityId === out.event.id && x.action === 'record'), 'progress.record\'s own audit row');
  await assert.rejects(api.planner.give(item.id), refused('VALIDATION'), 'never twice');
  assert.equal(api.getDb().progressEvents.filter(e => e.studentId === item.studentId && e.presentationId === item.presentationId).length, before + 1);
  // the command is progress.record's: its authorize and run, not a second way to write progress
  const src = read('src/domain/commands.js');
  const give = src.slice(src.indexOf("'planner.give'"), src.indexOf("// ---- enrolment and retention"));
  assert.match(give, /COMMANDS\['progress\.record'\]\.authorize/);
  assert.match(give, /COMMANDS\['progress\.record'\]\.run/);
  assert.ok(!/recordProgress|progressEvents\.push/.test(give));
});

test('remove: a planned item (deleted); a given one stays; the server diff deletes it', async () => {
  const api = await mkApi();
  const db = api.getDb();
  const planned = db.lessonPlans.find(i => i.week === WEEK && i.status === 'planned');
  const given = db.lessonPlans.find(i => i.week === WEEK && i.status === 'given');
  api.session.set(TEACHER);
  await assert.rejects(api.planner.remove(given.id), refused('VALIDATION'));
  const before = structuredClone(api.getDb());
  await api.planner.remove(planned.id);
  assert.ok(!api.getDb().lessonPlans.some(i => i.id === planned.id));
  const ch = diffChanges(before, api.getDb(), SLICES.learning.writes);
  assert.deepEqual(ch.deletes.lessonPlans, [planned.id]);
});

test('carry over: last week\'s lesson not given is offered and added to this week only when the teacher chooses', async () => {
  const api = await mkApi();
  api.session.set(TEACHER);
  const w = await api.planner.week({ programId: PA, week: WEEK });
  const off = w.notYetGiven[0];
  const r = await api.planner.add({ programId: PA, week: WEEK, items: [{ studentId: off.studentId, presentationId: off.presentationId, carriedFrom: off.id }] });
  assert.equal(r.items[0].carriedFrom, off.id);
  const w2 = await api.planner.week({ programId: PA, week: WEEK });
  assert.equal(w2.notYetGiven.length, 0);
  assert.equal(api.getDb().lessonPlans.find(i => i.id === off.id).status, 'planned', 'the old item is left as it was');
  const next = await api.planner.week({ programId: PA, week: addDays(WEEK, 7) });
  assert.ok(next.notYetGiven.length >= 1, 'this week\'s lessons not given are offered next week');
});

test('reads: never a parent, the accountant or a driver; another programme\'s teacher only their own programme', async () => {
  const api = await mkApi();
  for (const who of [G02, ACCOUNTANT, DRIVER]) {
    api.session.set(who);
    await assert.rejects(api.planner.week({ programId: PA }), refused('NOT_ALLOWED'), who);
  }
  api.session.set(TEACHER_PB);
  await assert.rejects(api.planner.week({ programId: PA }), refused('NOT_ALLOWED'));
  api.session.set(ADMIN);
  assert.ok((await api.planner.week({ programId: PA })).items.length > 0, 'the principal sees every room');
  const perms = read('src/domain/permissions.js');
  assert.match(perms, /key: 'lesson_plans'.*row\(Y, N, Y, N, N, N, N\)/);
  const mig = read('supabase/migrations/0017_pickup_changes_lesson_planner.sql');
  const pol = mig.slice(mig.indexOf('create policy read_scoped on public.lesson_plans'), mig.indexOf(';', mig.indexOf('create policy read_scoped on public.lesson_plans')));
  assert.ok(!/parent|accountant|driver/.test(pol), 'no parent, accountant or driver branch');
});

test('retention with the progress records (observations period); never in a family export', async () => {
  const api = await mkApi();
  const db = structuredClone(api.getDb());
  assert.ok(PURGEABLE.includes('lessonPlans'));
  assert.match(RETENTION_COVERAGE.lessonPlans, /^observations/);
  const ex = guardianExport(db, 'grd-02', { full: true });
  assert.ok(!('lessonPlans' in ex) && !JSON.stringify(ex).includes('pln-'), 'not in the export, even the principal\'s full one');
  const kid = db.lessonPlans[0].studentId;
  Object.assign(db.students.find(s => s.id === kid), { status: 'left', leftOn: '2026-10-03' });
  db.school.retention.observationsMonthsAfterLeaving = 1;
  const plan = retentionPlan(db, '2026-11-03');
  assert.ok(plan.categories.observations.deletes.lessonPlans.length >= 1);
  purgeRetention(db, { deletes: plan.categories.observations.deletes, expire: plan.categories.observations.expire }, { actor: { role: 'system', id: 'cron' }, now: '2026-11-03T03:00:00.000Z', today: '2026-11-03' });
  assert.ok(!db.lessonPlans.some(i => i.studentId === kid));
  assert.ok(COMMANDS['planner.give'] && COMMANDS['planner.give'].slice === 'learning');
});

test('screen #/planner: the week grid, suggestions, Given and Remove, the not-yet-given offer; a printable grid; escaped; parents refused', async () => {
  const api = await mkApi();
  const db = api.getDb();
  db.presentations.find(p => p.id === db.lessonPlans.find(i => i.week === WEEK).presentationId).name = `Fake ${EVIL}`;
  const mod = await import('../src/ui/screens/planner.js');
  const t = await draw(api, TEACHER, mod, { program: PA });
  assert.match(t, /Lesson planner/);
  assert.match(t, /data-give=/);
  assert.match(t, /data-remove=/);
  assert.match(t, /Not yet given/);
  assert.match(t, /Suggested/);
  assert.ok(!t.includes(EVIL));
  const pr = await draw(api, TEACHER, mod, { program: PA, week: WEEK, print: '1' });
  assert.match(pr, /class="planner-grid/);
  assert.ok(!pr.includes(EVIL));
  const g = await draw(api, G02, mod, { program: PA });
  assert.match(g, /Not available/);
  const app = read('src/ui/app.js');
  assert.match(app, /pattern: '\/planner', roles: \['admin', 'teacher'\]/);
  assert.match(read('src/ui/print.css'), /planner-grid/);
});

test('the principal opens on the first programme with lessons planned for the week (the Toddler room has none), an explicit ?program= wins', async () => {
  const api = await mkApi();
  const mod = await import('../src/ui/screens/planner.js');
  assert.match(await draw(api, ADMIN, mod, {}), /Primary A, week of/);
  assert.match(await draw(api, ADMIN, mod, { program: 'prog-toddler' }), /Toddler Community, week of/);
  assert.match(await draw(api, TEACHER_PB, mod, {}), /Primary B, week of/, 'a teacher opens on their own programme');
  const db = api.getDb();
  db.lessonPlans.length = 0;
  assert.match(await draw(api, ADMIN, mod, {}), /Toddler Community, week of/, 'nothing planned anywhere: the first programme');
});

test('the seed: a given lesson is dated its planned day, never before it and never after today', () => {
  for (const now of [NOW, new Date(Date.UTC(2026, 9, 5, 5)), new Date(Date.UTC(2026, 9, 4, 5)), new Date(Date.UTC(2026, 9, 6, 5))]) {
    const db = buildSeed(now);
    const today = now.toISOString().slice(0, 10);
    const given = db.lessonPlans.filter(i => i.status === 'given');
    assert.ok(given.length >= 1);
    for (const i of given) {
      const d = i.givenAt.slice(0, 10);
      if (i.day) assert.equal(d, i.day, `${i.id} given on its planned day`);
      assert.ok(d <= today, `${i.id} not given in the future`);
    }
    for (const i of db.lessonPlans.filter(x => x.status === 'planned')) assert.ok(!i.givenAt);
  }
});
