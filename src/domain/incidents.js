// Incident and accident reports (schema v9, slice 'incidents'). A teacher (a child of their programme) or the principal
// records what happened: when, where, what (free text), the injury (none, graze, bump, bite, other), first aid and who
// gave it, staff witnesses, whether a parent was phoned and when, a follow-up note. Kinds: accident or incident (e.g.
// bitten by / bit another child). The report is about ONE child: the form warns never to name another child, and a parent
// reads only their own child's report. The principal reviews it ("reviewed by, at"); the child's parents (either guardian
// with live app_account consent) read it once reviewed, or at once when there is an injury (sharedAt; the command function
// pushes). A parent acknowledges it ("I have read this", optional comment); unacknowledged after 24 hours it is on the
// principal's Needs attention. Audit summaries carry ids, never the text (entity 'incident': the accountant does not read it).

import { fail, newId } from './ids.js';
import { isISODate, compareISO, isHHMM, tsToMs } from './dates.js';
import { byId, mustGet } from './people.js';
import { appendAudit } from './audit.js';

export const INCIDENT_KINDS = [{ key: 'accident', label: 'Accident' }, { key: 'incident', label: 'Incident' }];
export const INJURIES = [
  { key: 'none', label: 'No injury' }, { key: 'graze', label: 'Graze' }, { key: 'bump', label: 'Bump' }, { key: 'bite', label: 'Bite' }, { key: 'other', label: 'Other injury' },
];
export const OTHER_CHILD_WARNING = 'Write only about this child. Never name another child: say "another child" (the report goes to this child\'s parents).';
export const ACK_HOURS = 24;
export const INCIDENT_TEXT_MAX = 1000;
export const INCIDENT_NOTE_MAX = 300;
const MAX_WITNESSES = 5;

export const kindLabel = key => INCIDENT_KINDS.find(k => k.key === key)?.label ?? key;
export const injuryLabel = key => INJURIES.find(k => k.key === key)?.label ?? key;
const text = (v, label, min, max) => {
  const t = String(v ?? '').trim().replace(/[ \t]+/g, ' ');
  if (t.length < min) fail('VALIDATION', min <= 1 ? `${label} is required` : `${label} must be at least ${min} characters`);
  if (t.length > max) fail('VALIDATION', `${label} must be at most ${max} characters`);
  return t;
};
const activeStaff = (db, id, label) => {
  const s = byId(db.staff, id);
  if (!s || s.active === false) fail('VALIDATION', `${label} must be a member of staff`);
  return s.id;
};

/** 'unreviewed' | 'shared' (parents can read it, not yet acknowledged) | 'acknowledged'. A report with an injury is shared before review. */
export function incidentState(r) {
  if (r.ackAt) return 'acknowledged';
  if (r.sharedAt) return 'shared';
  return 'unreviewed';
}
/** Shared with the parents and not acknowledged for ACK_HOURS or more. */
export const awaitingAckTooLong = (r, nowIso) => Boolean(r.sharedAt && !r.ackAt && tsToMs(nowIso) - tsToMs(r.sharedAt) >= ACK_HOURS * 3600 * 1000);

/**
 * record({studentId, kind, date, time, where, what, injury, firstAid?, firstAidBy?, witnessIds?, parentPhoned?, phonedAt?,
 * followUp?}) by staffId → the report. Shared with the parents at once when the injury is not 'none'.
 */
export function recordIncident(db, input = {}, ctx, staffId) {
  const s = mustGet(db, 'students', input.studentId, 'Child');
  if (s.status !== 'active') fail('VALIDATION', 'This child is no longer at the school');
  if (!INCIDENT_KINDS.some(k => k.key === input.kind)) fail('VALIDATION', 'Choose accident or incident');
  if (!isISODate(input.date)) fail('VALIDATION', 'Choose the date');
  if (compareISO(input.date, ctx.today) > 0) fail('VALIDATION', 'The date cannot be in the future');
  if (!isHHMM(input.time)) fail('VALIDATION', 'The time is written HH:MM');
  if (!INJURIES.some(k => k.key === input.injury)) fail('VALIDATION', 'Choose the injury, or "No injury"');
  const where = text(input.where, 'Where it happened', 2, 120);
  const what = text(input.what, 'What happened', 5, INCIDENT_TEXT_MAX);
  const firstAid = text(input.firstAid, 'The first aid', 0, INCIDENT_NOTE_MAX);
  const firstAidBy = input.firstAidBy ? activeStaff(db, input.firstAidBy, 'Who gave first aid') : null;
  if (firstAid && !firstAidBy) fail('VALIDATION', 'Say who gave the first aid');
  const witnessIds = [...new Set(Array.isArray(input.witnessIds) ? input.witnessIds : [])];
  if (witnessIds.length > MAX_WITNESSES) fail('VALIDATION', `At most ${MAX_WITNESSES} witnesses`);
  for (const w of witnessIds) activeStaff(db, w, 'A witness');
  const parentPhoned = input.parentPhoned === true;
  const phonedAt = parentPhoned ? input.phonedAt : null;
  if (parentPhoned && !isHHMM(phonedAt)) fail('VALIDATION', 'Give the time the parent was phoned (HH:MM)');
  const followUp = text(input.followUp, 'The follow-up note', 0, INCIDENT_NOTE_MAX);
  const r = { id: newId('inc'), studentId: s.id, programId: s.programId, kind: input.kind, date: input.date, time: input.time, where, what, injury: input.injury,
    firstAid, firstAidBy, witnessIds, parentPhoned, phonedAt, followUp, recordedBy: staffId, recordedAt: ctx.now,
    reviewedBy: null, reviewedAt: null, sharedAt: input.injury !== 'none' ? ctx.now : null, ackBy: null, ackAt: null, ackComment: '' };
  db.incidents.push(r);
  appendAudit(db, ctx, { entity: 'incident', entityId: r.id, action: 'record', summary: `${r.kind} report for ${s.id} on ${r.date}${r.sharedAt ? ' (injury: shared with the parents at once)' : ''}` });
  return r;
}

/** review(id, {followUp?}) by the principal → the report, now shared with the parents (if it was not already). */
export function reviewIncident(db, id, input = {}, ctx, staffId) {
  const r = mustGet(db, 'incidents', id, 'Report');
  if (r.reviewedAt) fail('VALIDATION', 'This report was already reviewed');
  if (input.followUp !== undefined) r.followUp = text(input.followUp, 'The follow-up note', 0, INCIDENT_NOTE_MAX);
  Object.assign(r, { reviewedBy: staffId, reviewedAt: ctx.now, sharedAt: r.sharedAt || ctx.now });
  appendAudit(db, ctx, { entity: 'incident', entityId: r.id, action: 'review', summary: `report for ${r.studentId} reviewed and shared with the parents` });
  return r;
}

/** acknowledge(id, {comment?}) by guardianId → the report. Once, by either guardian, only after it was shared. */
export function acknowledgeIncident(db, id, input = {}, ctx, guardianId) {
  const r = mustGet(db, 'incidents', id, 'Report');
  if (!r.sharedAt) fail('NOT_FOUND', 'Report not found');
  if (r.ackAt) fail('VALIDATION', 'This report was already acknowledged');
  Object.assign(r, { ackBy: guardianId, ackAt: ctx.now, ackComment: text(input.comment, 'The comment', 0, INCIDENT_NOTE_MAX) });
  appendAudit(db, ctx, { entity: 'incident', entityId: r.id, action: 'acknowledge', summary: `report for ${r.studentId} acknowledged by a parent` });
  return r;
}

/** Needs attention (principal): reports not yet reviewed, and shared ones unacknowledged for 24 hours. */
export function incidentAttention(db, nowIso) {
  const rows = db.incidents || [];
  const unreviewed = rows.filter(r => !r.reviewedAt).length;
  const unacknowledged = rows.filter(r => awaitingAckTooLong(r, nowIso)).length;
  return { unreviewed, unacknowledged, total: unreviewed + unacknowledged };
}
