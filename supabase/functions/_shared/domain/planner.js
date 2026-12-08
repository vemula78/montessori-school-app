// Weekly lesson planner (schema v11, slice learning; staff only). A teacher plans, for a week (Monday to Saturday) and one
// of their programmes, which presentations to give which children, starting from the next-lessons suggestions. One row per
// child, presentation and week (id `pln-<week>-<studentId>-<presentationId>`, so the same lesson is never planned twice in a
// week). "Given" is recorded by the command `planner.give`, which runs the existing `progress.record` command (the one way to
// record progress) and then stamps the item done with that event's id (markGiven). Items not given are offered on the next
// week's plan as "not yet given" (never copied automatically). Removing a planned item deletes the row; a given item stays.
// Plans are staff working notes: parents never read them (RLS and the api), they are not in a family's export, and they are
// deleted with the child's progress records under the observations retention period.

import { fail } from './ids.js';
import { isISODate, compareISO, addDays, dayOfWeek, diffDays } from './dates.js';
import { byId, mustGet } from './people.js';
import { appendAudit } from './audit.js';
import { PROGRESS_STATUSES } from './progress.js';

export const PLAN_WEEKS_BACK = 2; // a plan can be edited from two weeks back ...
export const PLAN_WEEKS_AHEAD = 4; // ... to four weeks ahead (reads are not limited)
export const PLAN_ADD_MAX = 200; // items in one add
export const PLAN_STATUSES = ['planned', 'given'];

export const planId = (week, studentId, presentationId) => `pln-${week}-${studentId}-${presentationId}`;
/** The Monday of the week holding `iso` (a Sunday belongs to the week before it). */
export const mondayOf = (iso) => addDays(iso, -((dayOfWeek(iso) + 6) % 7));
/** Monday to Saturday of the week starting `week`. */
export const weekDays = (week) => [0, 1, 2, 3, 4, 5].map((i) => addDays(week, i));

function editableWeek(week, today) {
  if (!isISODate(week) || dayOfWeek(week) !== 1) fail('VALIDATION', 'The week must start on a Monday');
  const d = diffDays(mondayOf(today), week);
  if (d < -7 * PLAN_WEEKS_BACK || d > 7 * PLAN_WEEKS_AHEAD) fail('VALIDATION', `Plans can be changed from ${PLAN_WEEKS_BACK} weeks back to ${PLAN_WEEKS_AHEAD} weeks ahead`);
}

/**
 * addPlanItems(db, {programId, week, items:[{studentId, presentationId, day?, carriedFrom?}]}, ctx) → {inputRows, added,
 * alreadyPlanned, items}: inputRows = added + alreadyPlanned (an item already in this week's plan is not added twice).
 * Every child must be an active child of the programme; every presentation active; a day, when given, inside the week.
 */
export function addPlanItems(db, { programId, week, items } = {}, ctx) {
  mustGet(db, 'programs', programId, 'Program');
  editableWeek(week, ctx.today);
  if (!Array.isArray(items) || !items.length) fail('VALIDATION', 'Choose at least one lesson to plan');
  if (items.length > PLAN_ADD_MAX) fail('VALIDATION', `At most ${PLAN_ADD_MAX} lessons at once`);
  const days = weekDays(week);
  const rows = items.map((it = {}) => {
    const s = mustGet(db, 'students', it.studentId, 'Student');
    if (s.status !== 'active' || s.programId !== programId) fail('VALIDATION', 'Plan lessons only for active children of this programme');
    const pr = mustGet(db, 'presentations', it.presentationId, 'Presentation');
    if (!pr.active) fail('VALIDATION', 'That presentation is retired');
    const day = it.day === undefined || it.day === null || it.day === '' ? null : it.day;
    if (day !== null && !days.includes(day)) fail('VALIDATION', 'The day must be Monday to Saturday of this week');
    let carriedFrom = null;
    if (it.carriedFrom) {
      const from = byId(db.lessonPlans, it.carriedFrom);
      if (!from || from.studentId !== s.id || from.presentationId !== pr.id || compareISO(from.week, week) >= 0) fail('VALIDATION', 'Only an earlier week\'s item for the same child and lesson can be carried');
      carriedFrom = from.id;
    }
    return { id: planId(week, s.id, pr.id), week, programId, studentId: s.id, presentationId: pr.id, day, status: 'planned', carriedFrom,
      addedBy: ctx.actor.id, addedAt: ctx.now, givenAt: null, givenBy: null, progressEventId: null };
  });
  const added = [];
  let alreadyPlanned = 0;
  const seen = new Set();
  for (const r of rows) {
    if (seen.has(r.id) || byId(db.lessonPlans, r.id)) { alreadyPlanned++; continue; }
    seen.add(r.id);
    db.lessonPlans.push(r);
    added.push(r);
  }
  if (added.length) appendAudit(db, ctx, { entity: 'lessonPlan', entityId: `${programId}|${week}`, action: 'add', summary: `${added.length} lesson(s) planned for ${programId}, week of ${week}` });
  return { inputRows: items.length, added: added.length, alreadyPlanned, items: added };
}

/** Remove a planned item (a given one stays: it names the progress record it made). */
export function removePlanItem(db, id, ctx) {
  const r = mustGet(db, 'lessonPlans', id, 'Planned lesson');
  if (r.status !== 'planned') fail('VALIDATION', 'This lesson was given; it stays on the plan');
  editableWeek(r.week, ctx.today);
  db.lessonPlans = db.lessonPlans.filter(x => x.id !== id);
  appendAudit(db, ctx, { entity: 'lessonPlan', entityId: id, action: 'remove', summary: `planned lesson removed for ${r.studentId}, week of ${r.week}` });
  return { id, removed: true };
}

/** The status "Given" records when none is chosen: the next one after the child's latest record (introduced when none). */
export function nextStatusFor(db, studentId, presentationId) {
  const prev = (db.progressEvents || []).filter(e => e.studentId === studentId && e.presentationId === presentationId).reduce((a, e) => (!a || e.seq > a.seq ? e : a), null);
  if (!prev) return 'introduced';
  const i = PROGRESS_STATUSES.indexOf(prev.status);
  return i >= 0 && i < PROGRESS_STATUSES.length - 1 ? PROGRESS_STATUSES[i + 1] : null;
}

/** The checks before "Given" runs progress.record: the item is still planned and the date falls in its week, not ahead. */
export function checkGive(db, id, { date } = {}, ctx) {
  const r = mustGet(db, 'lessonPlans', id, 'Planned lesson');
  if (r.status !== 'planned') fail('VALIDATION', 'This lesson is already recorded as given');
  const d = date || ctx.today;
  if (!isISODate(d) || compareISO(d, r.week) < 0 || compareISO(d, addDays(r.week, 6)) > 0) fail('VALIDATION', 'Record it as given on a day of its week');
  if (compareISO(d, ctx.today) > 0) fail('VALIDATION', 'A lesson cannot be recorded as given ahead of time');
  return { item: r, date: d };
}

/** Stamp the item given with the progress event progress.record made. */
export function markGiven(db, id, ev, ctx) {
  const r = mustGet(db, 'lessonPlans', id, 'Planned lesson');
  Object.assign(r, { status: 'given', givenAt: ctx.now, givenBy: ctx.actor.id, progressEventId: ev.id });
  appendAudit(db, ctx, { entity: 'lessonPlan', entityId: id, action: 'give', summary: `planned lesson given to ${r.studentId} (progress ${ev.id})` });
  return r;
}

/**
 * weekPlan(db, {programId, week}) → {programId, week, days, items, notYetGiven}: this week's items (oldest first) and the
 * previous week's items still planned that are not on this week's plan (offered, never copied).
 */
export function weekPlan(db, { programId, week }) {
  if (!isISODate(week) || dayOfWeek(week) !== 1) fail('VALIDATION', 'The week must start on a Monday');
  const view = (r) => {
    const s = byId(db.students, r.studentId), pr = byId(db.presentations || [], r.presentationId);
    return { ...r, studentName: s ? `${s.firstName} ${s.lastName}`.trim() : r.studentId, presentationName: pr ? pr.name : r.presentationId, area: pr ? pr.area : null };
  };
  const mine = (db.lessonPlans || []).filter(r => r.programId === programId);
  const items = mine.filter(r => r.week === week).map(view).sort((a, b) => (a.addedAt < b.addedAt ? -1 : a.addedAt > b.addedAt ? 1 : a.id < b.id ? -1 : 1));
  const onPlan = new Set(items.map(r => `${r.studentId}|${r.presentationId}`));
  const prev = addDays(week, -7);
  const notYetGiven = mine.filter(r => r.week === prev && r.status === 'planned' && !onPlan.has(`${r.studentId}|${r.presentationId}`)
    && byId(db.students, r.studentId)?.status === 'active').map(view);
  return { programId, week, days: weekDays(week), items, notYetGiven };
}
