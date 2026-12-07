// Medication at school (schema v7, slice 'medication'): a parent authorises a medicine for their own child (what, how
// much, how, at which times or only when needed, from/to, where it is kept, and a declaration); the principal or the
// child's teacher records each dose given or not given. A dose outside an active authorisation is refused; a scheduled
// time is recorded at most once a day. Staff never authorise or stop a medicine; only the family stops it early.
// Audit summaries carry ids and outcomes, never the medicine, dose or notes (the audit entity 'medication' is the
// principal's: the accountant does not read it).

import { fail, newId } from './ids.js';
import { isISODate, compareISO, diffDays, isHHMM, tsToMs, nowHHMM, formatDate } from './dates.js';
import { byId, mustGet } from './people.js';
import { appendAudit } from './audit.js';

export const MED_ROUTES = [
  { key: 'mouth', label: 'By mouth' }, { key: 'skin', label: 'On the skin' }, { key: 'eye', label: 'In the eye' },
  { key: 'ear', label: 'In the ear' }, { key: 'nose', label: 'In the nose' }, { key: 'inhaler', label: 'Inhaler' }, { key: 'other', label: 'Other' },
];
export const MED_NOT_GIVEN = [
  { key: 'refused', label: 'The child refused it' }, { key: 'absent', label: 'The child was absent' },
  { key: 'outOfStock', label: 'None left at school' }, { key: 'other', label: 'Other reason (see the note)' },
];
export const MED_MAX_DAYS = 92;
export const MED_MAX_TIMES = 6;
export const MED_MAX_LIVE = 10; // live (upcoming or current) authorisations per child
export const MED_NOTE_MAX = 200;

const text = (v, label, min, max) => {
  const t = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (t.length < min) fail('VALIDATION', min <= 1 ? `${label} is required` : `${label} must be at least ${min} characters`);
  if (t.length > max) fail('VALIDATION', `${label} must be at most ${max} characters`);
  return t;
};
export const routeLabel = key => MED_ROUTES.find(r => r.key === key)?.label ?? key;
export const reasonLabel = key => MED_NOT_GIVEN.find(r => r.key === key)?.label ?? null;

/** 'stopped' | 'upcoming' (starts later) | 'ended' (last day passed) | 'current' */
export function authState(a, today) {
  if (a.status === 'stopped') return 'stopped';
  if (compareISO(today, a.fromDate) < 0) return 'upcoming';
  if (compareISO(today, a.toDate) > 0) return 'ended';
  return 'current';
}
export const isLive = (a, today) => ['upcoming', 'current'].includes(authState(a, today));

/** "At 09:30 and 13:00, 02-Oct-2026 to 06-Oct-2026" / "Only when needed: <reason>, …" */
export function scheduleText(a) {
  const when = a.schedule.kind === 'times' ? `At ${a.schedule.times.join(', ').replace(/, ([^,]*)$/, ' and $1')}` : `Only when needed: ${a.schedule.reason}`;
  const span = a.fromDate === a.toDate ? `on ${formatDate(a.fromDate)}` : `${formatDate(a.fromDate)} to ${formatDate(a.toDate)}`;
  return `${when}, ${span}`;
}

/**
 * authorise({studentId, medicine, dose, route, times?, asNeeded?, asNeededReason?, fromDate, toDate, storage?, declared}) by
 * guardianId (a parent of the child; the command checks that) → the authorisation.
 */
export function authorise(db, input = {}, ctx, guardianId) {
  const s = mustGet(db, 'students', input.studentId, 'Child');
  if (s.status !== 'active') fail('VALIDATION', 'This child is no longer at the school');
  if (input.declared !== true) fail('VALIDATION', 'Tick the declaration to authorise the school to give this medicine');
  const medicine = text(input.medicine, 'The medicine', 2, 80);
  const dose = text(input.dose, 'The dose', 1, 80);
  if (!MED_ROUTES.some(r => r.key === input.route)) fail('VALIDATION', 'Choose how the medicine is given');
  let schedule;
  if (input.asNeeded === true) {
    schedule = { kind: 'asNeeded', reason: text(input.asNeededReason, 'When it is needed', 2, 120) };
  } else {
    const times = Array.isArray(input.times) ? input.times : [];
    if (!times.length) fail('VALIDATION', 'Give at least one time, or choose "only when needed"');
    if (times.length > MED_MAX_TIMES) fail('VALIDATION', `At most ${MED_MAX_TIMES} times a day`);
    if (!times.every(isHHMM)) fail('VALIDATION', 'Times are written HH:MM');
    if (new Set(times).size !== times.length) fail('VALIDATION', 'The same time is given twice');
    schedule = { kind: 'times', times: [...times].sort() };
  }
  if (!isISODate(input.fromDate) || !isISODate(input.toDate)) fail('VALIDATION', 'Choose the first and last day');
  if (compareISO(input.fromDate, ctx.today) < 0) fail('VALIDATION', 'The first day cannot be in the past');
  if (compareISO(input.toDate, input.fromDate) < 0) fail('VALIDATION', 'The last day is before the first day');
  if (diffDays(input.fromDate, input.toDate) + 1 > MED_MAX_DAYS) fail('VALIDATION', `One authorisation covers at most ${MED_MAX_DAYS} days; authorise again after that`);
  const storage = text(input.storage, 'The storage note', 0, 120);
  const live = (db.medAuthorisations || []).filter(a => a.studentId === s.id && isLive(a, ctx.today)).length;
  if (live >= MED_MAX_LIVE) fail('VALIDATION', `At most ${MED_MAX_LIVE} medicines can be authorised for one child at a time; stop one first`);
  const a = { id: newId('med'), studentId: s.id, guardianId, medicine, dose, route: input.route, schedule, fromDate: input.fromDate, toDate: input.toDate,
    storage, declaredAt: ctx.now, status: 'active', createdAt: ctx.now, stoppedAt: null, stoppedBy: null };
  db.medAuthorisations.push(a);
  appendAudit(db, ctx, { entity: 'medication', entityId: a.id, action: 'authorise', summary: `Medicine authorised for ${s.id}, ${a.fromDate} to ${a.toDate}` });
  return a;
}

/** stop(id) by guardianId: the family ends it early (from now on no dose can be recorded). */
export function stopAuthorisation(db, id, ctx, guardianId) {
  const a = mustGet(db, 'medAuthorisations', id, 'Medicine');
  const st = authState(a, ctx.today);
  if (st === 'stopped') fail('VALIDATION', 'This medicine was already stopped');
  if (st === 'ended') fail('VALIDATION', 'This authorisation has already ended');
  Object.assign(a, { status: 'stopped', stoppedAt: ctx.now, stoppedBy: guardianId });
  appendAudit(db, ctx, { entity: 'medication', entityId: a.id, action: 'stop', summary: `Medicine for ${a.studentId} stopped by the family` });
  return a;
}

/**
 * recordDose({authId, outcome:'given'|'notGiven', slot?, time?, dose?, reason?, witnessId?, note?}) by staffId → the dose row,
 * always dated today. given: dose defaults to the authorised one; notGiven: a reason from MED_NOT_GIVEN, no dose.
 */
export function recordDose(db, input = {}, ctx, staffId) {
  const a = mustGet(db, 'medAuthorisations', input.authId, 'Medicine');
  if (authState(a, ctx.today) !== 'current') fail('VALIDATION', 'A dose outside an active authorisation cannot be recorded (not started, ended or stopped)');
  if (input.outcome !== 'given' && input.outcome !== 'notGiven') fail('VALIDATION', 'Choose given or not given');
  let slot = null;
  if (input.slot !== undefined && input.slot !== null && input.slot !== '') {
    if (a.schedule.kind !== 'times' || !a.schedule.times.includes(input.slot)) fail('VALIDATION', 'That is not one of the authorised times');
    if ((db.medDoses || []).some(d => d.authId === a.id && d.date === ctx.today && d.slot === input.slot)) fail('VALIDATION', `The ${input.slot} dose is already recorded today`);
    slot = input.slot;
  }
  const time = input.time === undefined || input.time === null || input.time === '' ? nowHHMM(new Date(tsToMs(ctx.now))) : input.time;
  if (!isHHMM(time)) fail('VALIDATION', 'The time is written HH:MM');
  let dose = null, reason = null;
  if (input.outcome === 'given') {
    dose = input.dose === undefined || input.dose === null || String(input.dose).trim() === '' ? a.dose : text(input.dose, 'The dose', 1, 80);
  } else {
    if (!MED_NOT_GIVEN.some(r => r.key === input.reason)) fail('VALIDATION', 'Say why it was not given');
    reason = input.reason;
  }
  let witnessId = null;
  if (input.witnessId) {
    const w = byId(db.staff, input.witnessId);
    if (!w || w.active === false) fail('VALIDATION', 'The witness must be a member of staff');
    if (w.id === staffId) fail('VALIDATION', 'The witness is someone other than the person giving it');
    witnessId = w.id;
  }
  const note = text(input.note, 'The note', 0, MED_NOTE_MAX);
  const d = { id: newId('mdd'), authId: a.id, studentId: a.studentId, date: ctx.today, time, slot, outcome: input.outcome, dose, reason,
    givenBy: staffId, witnessId, note, recordedAt: ctx.now };
  db.medDoses.push(d);
  appendAudit(db, ctx, { entity: 'medication', entityId: d.id, action: input.outcome === 'given' ? 'doseGiven' : 'doseNotGiven',
    summary: `Dose of ${a.id} for ${a.studentId} on ${d.date}${slot ? ` (${slot})` : ''}: ${input.outcome === 'given' ? 'given' : `not given (${reason})`}` });
  return d;
}
