// "Next lessons": a read-only suggestion of what to present next, per child and per class, from the curriculum
// (presentations: area, sequence, age range) and the current progress state (progress.deriveState / api.progress.state:
// the latest status per child and presentation). Nothing here writes; the teacher records the lesson as usual.
// Rules:
// - working on now: the child's presentations whose latest status is introduced or practising (newest first);
// - next: presentations the child has no record of at all, active only, in classroom order — sequence ascending, then
//   name; a blank sequence (0, the curriculum's default when none is given) comes after the numbered ones, by name;
// - an age range is applied only when both the child's date of birth and the range (from and/or to) are stated; an
//   out-of-range presentation is listed under "later" with the reason (too young / past the range), never hidden;
// - not seen recently: no progress record in the area for more than N days (default 30), or none at all. Measured
//   from the latest record of each presentation in the area, the only date the progress state keeps.

import { isISODate, diffDays } from './dates.js';
import { OBSERVATION_AREAS } from './diary.js';

export const NOT_SEEN_DAYS = 30;
export const NEXT_LIMIT = 3;
const WORKING = ['introduced', 'practising'];

/** Whole months from dob to today (null when either date is missing or invalid, or dob is after today). */
export function ageInMonths(dob, today) {
  if (!isISODate(dob) || !isISODate(today) || dob > today) return null;
  const [y1, m1, d1] = dob.split('-').map(Number), [y2, m2, d2] = today.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
}

const numbered = (p) => Number.isSafeInteger(p.sequence) && p.sequence > 0;

/** Classroom order within an area: numbered sequences ascending, then blank sequences; ties by name. */
export function compareSequence(a, b) {
  const na = numbered(a), nb = numbered(b);
  if (na !== nb) return na ? -1 : 1;
  if (na && a.sequence !== b.sequence) return a.sequence - b.sequence;
  return String(a.name).localeCompare(String(b.name)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** null when the presentation suits the child's age (or nothing to compare), else 'tooYoung' | 'pastRange'. */
export function ageProblem(p, ageMonths) {
  if (ageMonths === null || ageMonths === undefined) return null;
  if (p.ageFromMonths !== null && p.ageFromMonths !== undefined && ageMonths < p.ageFromMonths) return 'tooYoung';
  if (p.ageToMonths !== null && p.ageToMonths !== undefined && ageMonths > p.ageToMonths) return 'pastRange';
  return null;
}

/**
 * One child: {ageMonths, areas:[{area, current, next, nextCount, later, laterCount, lastSeen, daysSince, notSeen}]}.
 * state: the progress state rows (other children's rows are ignored). current: [{presentationId, name, status, date}];
 * next / later: presentations (later rows carry `why`), at most `limit` each, with the full counts beside them.
 */
export function nextLessonsForChild({ presentations = [], state = [], student, today, limit = NEXT_LIMIT, notSeenDays = NOT_SEEN_DAYS }) {
  const ageMonths = ageInMonths(student && student.dob, today);
  const mine = state.filter((x) => x.studentId === student.id);
  const seen = new Set(mine.map((x) => x.presentationId));
  const byId = new Map(presentations.map((p) => [p.id, p]));
  const areas = OBSERVATION_AREAS.map((area) => {
    const inArea = mine.filter((x) => (byId.get(x.presentationId)?.area ?? x.area) === area);
    const current = inArea.filter((x) => WORKING.includes(x.status))
      .map((x) => ({ presentationId: x.presentationId, name: byId.get(x.presentationId)?.name ?? x.name ?? null, status: x.status, date: x.date }))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : String(a.name).localeCompare(String(b.name))));
    const open = presentations.filter((p) => p.area === area && p.active && !seen.has(p.id)).sort(compareSequence);
    const next = [], later = [];
    for (const p of open) { const why = ageProblem(p, ageMonths); if (why) later.push({ ...p, why }); else next.push(p); }
    const lastSeen = inArea.reduce((m, x) => (isISODate(x.date) && (!m || x.date > m) ? x.date : m), null);
    const daysSince = lastSeen && isISODate(today) ? diffDays(lastSeen, today) : null;
    return { area, current, next: next.slice(0, limit), nextCount: next.length, later: later.slice(0, limit), laterCount: later.length,
      lastSeen, daysSince, notSeen: lastSeen === null || daysSince > notSeenDays };
  });
  return { studentId: student.id, ageMonths, areas };
}

/**
 * A class: {groups, notSeen, children}. groups: per area, each presentation that is the very next one (in age range)
 * for at least one child, with those children — a small-group lesson — ordered by area, then most children, then
 * classroom order. notSeen: [{studentId, area, lastSeen, daysSince}] (never seen first, then longest ago).
 */
export function nextLessonsForClass({ presentations = [], state = [], students = [], today, notSeenDays = NOT_SEEN_DAYS }) {
  const children = students.map((s) => nextLessonsForChild({ presentations, state, student: s, today, limit: 1, notSeenDays }));
  const groups = new Map();
  const notSeen = [];
  for (const c of children) {
    for (const a of c.areas) {
      const p = a.next[0];
      if (p) {
        if (!groups.has(p.id)) groups.set(p.id, { area: a.area, presentation: p, studentIds: [] });
        groups.get(p.id).studentIds.push(c.studentId);
      }
      if (a.notSeen) notSeen.push({ studentId: c.studentId, area: a.area, lastSeen: a.lastSeen, daysSince: a.daysSince });
    }
  }
  const order = (a) => OBSERVATION_AREAS.indexOf(a);
  return {
    children,
    groups: [...groups.values()].sort((x, y) => order(x.area) - order(y.area) || y.studentIds.length - x.studentIds.length || compareSequence(x.presentation, y.presentation)),
    notSeen: notSeen.sort((x, y) => order(x.area) - order(y.area) || (x.lastSeen === null ? -1 : 0) - (y.lastSeen === null ? -1 : 0) || (y.daysSince ?? 0) - (x.daysSince ?? 0)),
  };
}
