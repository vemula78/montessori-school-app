// Admissions enquiries and the waitlist (schema v8, slice 'admissions'). The office (the principal and the accountant)
// records phone calls and walk-ins; there is no public form. Enquirers are not app users: nothing here is in any family's
// export, and teachers, drivers and parents never read it (RLS, 0014).
// Pipeline: new → contacted → visitBooked (date and time) → visited → offered → admitted | declined | withdrawn | waitlisted,
// with a dated activity log (call, visit, note). "Admit" is done by the existing people.addStudent command; the enquiry then
// keeps only the link to the new child (markAdmitted blanks the enquirer's details: they now live in the child's record).
// Data minimisation (DPDP): an enquiry closed as declined or withdrawn is deleted ENQUIRY_CLOSED_DAYS after it was closed,
// and one untouched for ENQUIRY_IDLE_MONTHS is deleted whatever its status (except admitted ones, already minimised), by
// the nightly retention step (src/domain/retention.js enquiriesDue). Audit summaries carry ids and statuses, never names.

import { fail, newId } from './ids.js';
import { isISODate, compareISO, diffDays, isHHMM, addDays } from './dates.js';
import { byId, mustGet, activeStudents } from './people.js';
import { appendAudit } from './audit.js';
import { contactPhone } from './care.js';

export const ENQUIRY_STATUSES = [
  { key: 'new', label: 'New' }, { key: 'contacted', label: 'Contacted' }, { key: 'visitBooked', label: 'Visit booked' },
  { key: 'visited', label: 'Visited' }, { key: 'offered', label: 'Seat offered' }, { key: 'waitlisted', label: 'Waitlisted' },
  { key: 'admitted', label: 'Admitted' }, { key: 'declined', label: 'Declined' }, { key: 'withdrawn', label: 'Withdrawn' },
];
export const OPEN_STATUSES = ['new', 'contacted', 'visitBooked', 'visited', 'offered', 'waitlisted'];
export const CLOSED_STATUSES = ['declined', 'withdrawn'];
export const ENQUIRY_SOURCES = [
  { key: 'walkIn', label: 'Walk-in' }, { key: 'phone', label: 'Phone call' }, { key: 'referral', label: 'Referral' },
  { key: 'website', label: 'Website' }, { key: 'other', label: 'Other' },
];
export const ACTIVITY_KINDS = [{ key: 'call', label: 'Call' }, { key: 'visit', label: 'Visit' }, { key: 'note', label: 'Note' }];
export const ENQUIRY_CLOSED_DAYS = 30; // a declined or withdrawn enquiry is kept this long (a mistaken close can be undone)
export const ENQUIRY_IDLE_MONTHS = 12; // an enquiry nobody touched for this long is deleted
export const NOT_CONTACTED_DAYS = 2; // a new enquiry not contacted within this many days shows under Needs attention
export const ENQUIRY_NOTE_MAX = 500;
export const ACTIVITY_MAX = 200;
/** What the office can read out to an enquirer (shown on the enquiry screen). */
export const KEEP_NOTE = `We keep your name, phone number, email and your child's first name and date of birth only to answer this enquiry. `
  + `If you decline or withdraw, we delete them ${ENQUIRY_CLOSED_DAYS} days later; if nothing happens on the enquiry for ${ENQUIRY_IDLE_MONTHS} months, we delete it. `
  + `If your child joins the school, these details move into the school's admission record and the enquiry keeps only a link to it.`;

export const statusLabel = key => ENQUIRY_STATUSES.find(s => s.key === key)?.label ?? key;
export const sourceLabel = key => ENQUIRY_SOURCES.find(s => s.key === key)?.label ?? key;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const text = (v, label, min, max) => {
  const t = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (t.length < min) fail('VALIDATION', min <= 1 ? `${label} is required` : `${label} must be at least ${min} characters`);
  if (t.length > max) fail('VALIDATION', `${label} must be at most ${max} characters`);
  return t;
};
const program = (db, id) => {
  const p = byId(db.programs, String(id ?? ''));
  if (!p) fail('VALIDATION', 'Choose the programme wanted');
  return p.id;
};

/** The enquiry's fields as typed → cleaned values (create: every required field; edit: only those given). */
function clean(db, input, ctx, existing) {
  const has = k => !existing || k in input;
  const out = {};
  if (has('enquirerName')) out.enquirerName = text(input.enquirerName, "The enquirer's name", 2, 80);
  if (has('relationship')) out.relationship = text(input.relationship, 'The relationship to the child', 2, 40);
  if (has('phone')) {
    const ph = contactPhone(input.phone);
    if (!ph) fail('VALIDATION', 'Enter a 10-digit Indian mobile number');
    out.phone = ph;
  }
  if (has('email')) {
    const e = String(input.email ?? '').trim();
    if (e && (!EMAIL_RE.test(e) || e.length > 120)) fail('VALIDATION', 'The email address is not valid');
    out.email = e;
  }
  if (has('childFirstName')) out.childFirstName = text(input.childFirstName, "The child's first name", 1, 40);
  if (has('childDob')) {
    if (!isISODate(input.childDob)) fail('VALIDATION', "Give the child's date of birth");
    if (compareISO(input.childDob, ctx.today) > 0) fail('VALIDATION', 'The date of birth is in the future');
    out.childDob = input.childDob;
  }
  if (has('programId')) out.programId = program(db, input.programId);
  if (has('startMonth')) {
    if (!MONTH_RE.test(String(input.startMonth ?? ''))) fail('VALIDATION', 'Give the month the family wants to start (YYYY-MM)');
    out.startMonth = input.startMonth;
  }
  if (has('source')) {
    if (!ENQUIRY_SOURCES.some(s => s.key === input.source)) fail('VALIDATION', 'Choose how the family heard of the school');
    out.source = input.source;
  }
  if (has('notes')) out.notes = text(input.notes, 'The notes', 0, ENQUIRY_NOTE_MAX);
  return out;
}

const FIELDS = ['id', 'enquirerName', 'relationship', 'phone', 'email', 'childFirstName', 'childDob', 'programId', 'startMonth', 'source', 'notes', 'enquiredOn'];
const only = input => { for (const k of Object.keys(input)) if (!FIELDS.includes(k)) fail('VALIDATION', `Unknown field: ${k}`); };

/** save({id?, enquirerName, relationship, phone, email?, childFirstName, childDob, programId, startMonth, source, notes?, enquiredOn?}) → the enquiry. */
export function saveEnquiry(db, input = {}, ctx) {
  only(input);
  if (input.id) {
    const e = mustGet(db, 'enquiries', input.id, 'Enquiry');
    if (e.status === 'admitted') fail('VALIDATION', 'This child was admitted: the enquiry keeps only the link');
    const changes = clean(db, input, ctx, e);
    const changed = Object.keys(changes).filter(k => JSON.stringify(changes[k]) !== JSON.stringify(e[k]));
    if (!changed.length) return e;
    Object.assign(e, changes, { updatedAt: ctx.now, updatedOn: ctx.today });
    appendAudit(db, ctx, { entity: 'enquiry', entityId: e.id, action: 'update', summary: `enquiry changed: ${changed.join(', ')}` });
    return e;
  }
  const v = clean(db, input, ctx, null);
  const enquiredOn = input.enquiredOn === undefined || input.enquiredOn === null || input.enquiredOn === '' ? ctx.today : input.enquiredOn;
  if (!isISODate(enquiredOn) || compareISO(enquiredOn, ctx.today) > 0) fail('VALIDATION', 'The enquiry date cannot be in the future');
  const e = { id: newId('enq'), ...v, email: v.email ?? '', notes: v.notes ?? '', enquiredOn, status: 'new', visitDate: null, visitTime: null,
    studentId: null, activity: [], createdBy: ctx.actor.id, createdAt: ctx.now, updatedAt: ctx.now, updatedOn: ctx.today, closedOn: null };
  db.enquiries.push(e);
  appendAudit(db, ctx, { entity: 'enquiry', entityId: e.id, action: 'add', summary: `enquiry for ${e.programId}, start ${e.startMonth}, source ${e.source}` });
  return e;
}

/** addActivity(id, {kind:'call'|'visit'|'note', text, on?}) → the enquiry (newest activity last). */
export function addActivity(db, id, input = {}, ctx) {
  const e = mustGet(db, 'enquiries', id, 'Enquiry');
  if (e.status === 'admitted') fail('VALIDATION', 'This child was admitted: the enquiry keeps only the link');
  if (!ACTIVITY_KINDS.some(k => k.key === input.kind)) fail('VALIDATION', 'Choose call, visit or note');
  const on = input.on === undefined || input.on === null || input.on === '' ? ctx.today : input.on;
  if (!isISODate(on) || compareISO(on, ctx.today) > 0) fail('VALIDATION', 'The date cannot be in the future');
  if (e.activity.length >= ACTIVITY_MAX) fail('VALIDATION', `At most ${ACTIVITY_MAX} entries in one enquiry's log`);
  const a = { id: newId('eqa'), kind: input.kind, on, text: text(input.text, 'What happened', 1, ENQUIRY_NOTE_MAX), by: ctx.actor.id, at: ctx.now };
  e.activity.push(a);
  // a first call moves a new enquiry on: it has been contacted
  if (e.status === 'new' && input.kind === 'call') { e.status = 'contacted'; e.activity.push(statusRow('contacted', ctx)); }
  Object.assign(e, { updatedAt: ctx.now, updatedOn: ctx.today });
  appendAudit(db, ctx, { entity: 'enquiry', entityId: e.id, action: 'activity', summary: `${input.kind} logged${e.status === 'contacted' && input.kind === 'call' ? '; status contacted' : ''}` });
  return e;
}
const statusRow = (status, ctx, extra = '') => ({ id: newId('eqa'), kind: 'status', on: ctx.today, text: `Status: ${statusLabel(status)}${extra}`, by: ctx.actor.id, at: ctx.now });

/**
 * setStatus(id, {status, visitDate?, visitTime?, note?}) → the enquiry. Any open status may move to any other open or
 * closed status (a declined or withdrawn one may be reopened until it is deleted); 'admitted' only through markAdmitted.
 * visitBooked needs the visit's date and time.
 */
export function setEnquiryStatus(db, id, input = {}, ctx) {
  const e = mustGet(db, 'enquiries', id, 'Enquiry');
  const to = input.status;
  if (e.status === 'admitted') fail('VALIDATION', 'This child was admitted: the enquiry keeps only the link');
  if (to === 'admitted') fail('VALIDATION', 'Use "Admit" to add the child to the school');
  if (![...OPEN_STATUSES, ...CLOSED_STATUSES].includes(to)) fail('VALIDATION', 'Choose a status');
  let extra = '';
  if (to === 'visitBooked') {
    if (!isISODate(input.visitDate) || !isHHMM(input.visitTime)) fail('VALIDATION', 'Give the date and time of the visit');
    e.visitDate = input.visitDate; e.visitTime = input.visitTime;
    extra = ` on ${input.visitDate} at ${input.visitTime}`;
  }
  if (to === e.status && to !== 'visitBooked') return e;
  const note = text(input.note, 'The note', 0, ENQUIRY_NOTE_MAX);
  e.status = to;
  e.closedOn = CLOSED_STATUSES.includes(to) ? ctx.today : null;
  e.activity.push({ ...statusRow(to, ctx, extra), ...(note ? { text: `Status: ${statusLabel(to)}${extra}. ${note}` } : {}) });
  Object.assign(e, { updatedAt: ctx.now, updatedOn: ctx.today });
  appendAudit(db, ctx, { entity: 'enquiry', entityId: e.id, action: 'status', summary: `status ${to}` });
  return e;
}

/**
 * markAdmitted(id, studentId) → the enquiry, after people.addStudent created the child: the enquiry keeps the link, the
 * programme and the dates; the enquirer's details, the notes and the log are blanked (they now live in the child's record).
 */
export function markAdmitted(db, id, studentId, ctx) {
  const e = mustGet(db, 'enquiries', id, 'Enquiry');
  if (e.status === 'admitted') fail('VALIDATION', 'This enquiry is already admitted');
  if (CLOSED_STATUSES.includes(e.status)) fail('VALIDATION', 'Reopen the enquiry before admitting');
  const s = mustGet(db, 'students', studentId, 'Child');
  if (db.enquiries.some(x => x.studentId === s.id)) fail('VALIDATION', 'This child is already linked to another enquiry');
  Object.assign(e, { status: 'admitted', studentId: s.id, programId: s.programId, enquirerName: '', relationship: '', phone: '', email: '', childFirstName: '',
    childDob: null, notes: '', visitDate: null, visitTime: null, activity: [], closedOn: null, admittedOn: ctx.today, updatedAt: ctx.now, updatedOn: ctx.today });
  appendAudit(db, ctx, { entity: 'enquiry', entityId: e.id, action: 'admit', summary: `admitted as ${s.id}; enquiry details removed` });
  return e;
}

/** Waitlisted enquiries of one programme and start month, by enquiry date (then when recorded): position 1, 2, … */
export function waitlist(db, programId, startMonth) {
  return db.enquiries.filter(e => e.status === 'waitlisted' && e.programId === programId && (!startMonth || e.startMonth === startMonth))
    .sort((a, b) => compareISO(a.enquiredOn, b.enquiredOn) || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
    .map((e, i) => ({ position: i + 1, ...e }));
}

/** Per programme: {programId, name, capacity|null, active, offered, waitlisted, free|null} (free = capacity − active − offered). */
export function seats(db) {
  return db.programs.filter(p => p.active !== false).map(p => {
    const active = activeStudents(db, p.id).length;
    const offered = db.enquiries.filter(e => e.programId === p.id && e.status === 'offered').length;
    const waitlisted = db.enquiries.filter(e => e.programId === p.id && e.status === 'waitlisted').length;
    const capacity = Number.isSafeInteger(p.capacity) ? p.capacity : null;
    return { programId: p.id, name: p.name, capacity, active, offered, waitlisted, free: capacity === null ? null : capacity - active - offered };
  });
}

/** Home "Needs attention": visits booked for today, and new enquiries not contacted within NOT_CONTACTED_DAYS days. */
export function enquiryAttention(db, today) {
  const visitsToday = db.enquiries.filter(e => e.status === 'visitBooked' && e.visitDate === today).length;
  const notContacted = db.enquiries.filter(e => e.status === 'new' && diffDays(e.enquiredOn, today) >= NOT_CONTACTED_DAYS).length;
  return { visitsToday, notContacted, total: visitsToday + notContacted };
}

/** Enquiries due for deletion today: closed ENQUIRY_CLOSED_DAYS ago, or untouched for ENQUIRY_IDLE_MONTHS (admitted ones are kept). */
export function enquiriesDue(db, today, addMonths) {
  return (db.enquiries || []).filter(e => {
    if (e.status === 'admitted') return false;
    if (CLOSED_STATUSES.includes(e.status) && isISODate(e.closedOn) && compareISO(addDays(e.closedOn, ENQUIRY_CLOSED_DAYS), today) <= 0) return true;
    const touched = isISODate(e.updatedOn) ? e.updatedOn : e.enquiredOn;
    return isISODate(touched) && compareISO(addMonths(touched, ENQUIRY_IDLE_MONTHS), today) <= 0;
  }).map(e => e.id).sort();
}
