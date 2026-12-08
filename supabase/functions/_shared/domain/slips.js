// Permission slips and event RSVP (schema v9, slice 'slips'). The principal (any audience) or a teacher (their own
// programmes only) asks: a title, details, an optional event date (optionally the calendar event it belongs to), the
// audience (the whole school, or programmes), the kind (permission: Yes/No per child, an answer is required; RSVP: how
// many will attend, an optional note) and a reply-by date. A parent answers per child and may change the answer until the
// reply-by date (inclusive). Staff read a per-child table (yes / no / no reply, the family's phone for no reply: a tel:
// link, never a messaging app) and print it. Parents read only requests that target their children, and their own answers.
// slipReplies ids are `slr-<slipId>-<studentId>`: one answer per child, the latest wins.

import { fail, newId } from './ids.js';
import { isISODate, compareISO } from './dates.js';
import { byId, mustGet, fullName } from './people.js';
import { appendAudit } from './audit.js';

export const SLIP_KINDS = [{ key: 'permission', label: 'Permission (Yes / No)' }, { key: 'rsvp', label: 'RSVP (how many will attend)' }];
export const SLIP_ANSWERS = [{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }];
export const RSVP_MAX = 10;
export const SLIP_NOTE_MAX = 200;

export const slipKindLabel = key => SLIP_KINDS.find(k => k.key === key)?.label ?? key;
const text = (v, label, min, max) => {
  const t = String(v ?? '').trim().replace(/[ \t]+/g, ' ');
  if (t.length < min) fail('VALIDATION', min <= 1 ? `${label} is required` : `${label} must be at least ${min} characters`);
  if (t.length > max) fail('VALIDATION', `${label} must be at most ${max} characters`);
  return t;
};
export const replyId = (slipId, studentId) => `slr-${slipId}-${studentId}`;
/** Does this request go to this child (whole school, or the child's programme)? */
export const slipTargets = (slip, student) => !slip.programIds.length || slip.programIds.includes(student.programId);
/** Active children a request goes to. */
export const slipStudents = (db, slip) => db.students.filter(s => s.status === 'active' && slipTargets(slip, s));
export const isOpen = (slip, today) => slip.status === 'open' && compareISO(today, slip.replyBy) <= 0;

/**
 * create({title, details?, eventDate?, calendarEventId?, programIds ([] = whole school), kind, replyBy}) → the request.
 * `teacherProgramIds`: a teacher's programmes (the audience must be some of them); null for the principal.
 */
export function createSlip(db, input = {}, ctx, teacherProgramIds = null) {
  const title = text(input.title, 'The title', 3, 120);
  const details = text(input.details, 'The details', 0, 1000);
  if (!SLIP_KINDS.some(k => k.key === input.kind)) fail('VALIDATION', 'Choose permission or RSVP');
  const programIds = [...new Set(Array.isArray(input.programIds) ? input.programIds : [])];
  for (const id of programIds) if (!byId(db.programs, id)) fail('VALIDATION', 'Choose programmes from the list');
  if (teacherProgramIds) {
    if (!programIds.length) fail('NOT_ALLOWED', 'A teacher asks the families of their own programmes, not the whole school');
    if (programIds.some(id => !teacherProgramIds.includes(id))) fail('NOT_ALLOWED', 'Not your programme');
  }
  const eventDate = input.eventDate ? input.eventDate : null;
  if (eventDate !== null && !isISODate(eventDate)) fail('VALIDATION', 'The event date is not a date');
  let calendarEventId = null;
  if (input.calendarEventId) {
    const ev = byId(db.calendarEvents || [], input.calendarEventId);
    if (!ev) fail('VALIDATION', 'That calendar event was not found');
    calendarEventId = ev.id;
  }
  if (!isISODate(input.replyBy)) fail('VALIDATION', 'Choose the reply-by date');
  if (compareISO(input.replyBy, ctx.today) < 0) fail('VALIDATION', 'The reply-by date cannot be in the past');
  if (eventDate && compareISO(input.replyBy, eventDate) > 0) fail('VALIDATION', 'The reply-by date is after the event');
  const slip = { id: newId('slp'), title, details, eventDate, calendarEventId, programIds, kind: input.kind, replyBy: input.replyBy, status: 'open',
    createdBy: ctx.actor.id, createdByRole: ctx.actor.role, createdAt: ctx.now, closedAt: null };
  db.slips.push(slip);
  appendAudit(db, ctx, { entity: 'slip', entityId: slip.id, action: 'create', summary: `${slip.kind} request "${title}" to ${programIds.length ? programIds.join(', ') : 'the whole school'}, reply by ${slip.replyBy}` });
  return slip;
}

/** close(id): no more answers (the creator or the principal). */
export function closeSlip(db, id, ctx) {
  const slip = mustGet(db, 'slips', id, 'Request');
  if (slip.status !== 'open') fail('VALIDATION', 'This request is already closed');
  Object.assign(slip, { status: 'closed', closedAt: ctx.now });
  appendAudit(db, ctx, { entity: 'slip', entityId: slip.id, action: 'close', summary: `request "${slip.title}" closed` });
  return slip;
}

/** reply({slipId, studentId, answer? (permission), attending? (rsvp), note?}) by guardianId → the reply (the latest wins). */
export function replySlip(db, input = {}, ctx, guardianId) {
  const slip = mustGet(db, 'slips', input.slipId, 'Request');
  const s = mustGet(db, 'students', input.studentId, 'Child');
  if (!slipTargets(slip, s) || s.status !== 'active') fail('NOT_FOUND', 'Request not found');
  if (!isOpen(slip, ctx.today)) fail('VALIDATION', slip.status === 'open' ? 'The reply-by date has passed' : 'This request is closed');
  let answer = null, attending = null;
  if (slip.kind === 'permission') {
    if (!SLIP_ANSWERS.some(a => a.key === input.answer)) fail('VALIDATION', 'Answer Yes or No');
    answer = input.answer;
  } else {
    const n = typeof input.attending === 'string' && input.attending.trim() !== '' ? Number(input.attending) : input.attending;
    if (!Number.isSafeInteger(n) || n < 0 || n > RSVP_MAX) fail('VALIDATION', `Say how many will attend (0 to ${RSVP_MAX})`);
    attending = n;
  }
  const note = text(input.note, 'The note', 0, SLIP_NOTE_MAX);
  const id = replyId(slip.id, s.id);
  const old = byId(db.slipReplies, id);
  const r = { id, slipId: slip.id, studentId: s.id, guardianId, answer, attending, note, at: ctx.now, changes: old ? (old.changes || 0) + 1 : 0 };
  if (old) Object.assign(old, r); else db.slipReplies.push(r);
  appendAudit(db, ctx, { entity: 'slip', entityId: slip.id, action: old ? 'replyChanged' : 'reply', summary: `reply for ${s.id} recorded` }); // never the answer: the accountant reads slip audit rows, not the answers
  return old || r;
}

/**
 * The per-child table of a request for the children a member of staff sees (studentIds; null = all):
 * {rows:[{studentId, studentName, programId, answer, attending, note, at, guardianName, phones:[{name, phone}]}], counts}.
 */
export function slipTable(db, slip, studentIds = null) {
  const ids = studentIds ? new Set(studentIds) : null;
  const rows = slipStudents(db, slip).filter(s => !ids || ids.has(s.id)).map(s => {
    const r = byId(db.slipReplies, replyId(slip.id, s.id));
    const g = r ? byId(db.guardians, r.guardianId) : null;
    return { studentId: s.id, studentName: fullName(s), programId: s.programId, programName: byId(db.programs, s.programId)?.name ?? '',
      answer: r ? r.answer : null, attending: r ? r.attending : null, note: r ? r.note : '', at: r ? r.at : null, guardianName: g ? fullName(g) : null,
      phones: r ? [] : (s.guardianIds || []).map(gid => byId(db.guardians, gid)).filter(x => x && x.phone).map(x => ({ name: fullName(x), phone: x.phone })) };
  }).sort((a, b) => a.programName.localeCompare(b.programName) || a.studentName.localeCompare(b.studentName));
  const replied = rows.filter(r => r.at);
  return { rows, counts: { children: rows.length, replied: replied.length, noReply: rows.length - replied.length,
    yes: replied.filter(r => r.answer === 'yes').length, no: replied.filter(r => r.answer === 'no').length,
    attending: replied.reduce((n, r) => n + (r.attending || 0), 0) } };
}
