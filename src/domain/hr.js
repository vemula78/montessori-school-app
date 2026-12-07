// Staff leave (schema v6, slice 'hr'): leave types the principal sets, a yearly allowance per type, opening balances and
// adjustments, and requests that staff apply for and a principal sanctions. Deliberately small: no shifts, no accrual,
// no carry forward, no encashment. The rules are borrowed from the HRMS the owner runs elsewhere:
//   * a year's allowance lapses at the end of the (academic) year;
//   * leave is counted in working days (weekly offs and school-wide holidays are not leave);
//   * nobody decides their own leave when another approver exists; a decision records who made it (decidedBy) and, when
//     the only principal sanctioned their own request, that it was self-approved.
// Days are counted in halves (0.5 steps). Audit summaries carry ids, codes and day counts, never the reason.

import { fail, newId } from './ids.js';
import { isISODate, compareISO, diffDays, dateRange, formatDate } from './dates.js';
import { mustGet } from './people.js';
import { appendAudit } from './audit.js';
import { isWorkingDay, academicYearFor } from './calendar.js';

export const STAFF_LEAVE_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'];
export const STAFF_LEAVE_MAX_SPAN = 92; // calendar days in one request
export const STAFF_LEAVE_BACKDATE_DAYS = 30; // a leave already taken (e.g. sickness) may be applied for this late
export const STAFF_LEAVE_REASON_MAX = 200;
export const LEAVE_DAYS_MAX = 366;

const text = (v, label, min, max) => {
  const t = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (t.length < min) fail('VALIDATION', `${label} is required`);
  if (t.length > max) fail('VALIDATION', `${label} must be at most ${max} characters`);
  return t;
};
const isHalves = n => typeof n === 'number' && Number.isFinite(n) && Number.isInteger(n * 2);
const live = r => r.status === 'pending' || r.status === 'approved';
const span = r => (r.fromDate === r.toDate ? `on ${formatDate(r.fromDate)}` : `from ${formatDate(r.fromDate)} to ${formatDate(r.toDate)}`);
const activePrincipals = db => db.staff.filter(s => s.role === 'admin' && s.active !== false);

// ---------------------------------------------------------------- reads

/** Working days of the school (school-wide holidays and weekly offs left out) from..to, as ISO dates. */
export function workingDatesBetween(db, fromDate, toDate) {
  return dateRange(fromDate, toDate).filter(d => isWorkingDay(db, d));
}

/** Days of leave a request for these dates uses: its working days, or 0.5 for a half day. */
export function countLeaveDays(db, fromDate, toDate, halfDay = false) {
  const n = workingDatesBetween(db, fromDate, toDate).length;
  return halfDay ? Math.min(n, 1) * 0.5 : n;
}

/**
 * One person's balance per leave type for an academic year:
 * [{typeId, name, code, unlimited, allowance, adjustments, approved, pending, available}] — available is null for an
 * unlimited type; otherwise allowance + adjustments − approved − pending. Retired types appear only when used.
 */
export function leaveBalances(db, staffId, academicYearId) {
  const reqs = (db.staffLeaveRequests || []).filter(r => r.staffId === staffId && r.academicYearId === academicYearId);
  const adjs = (db.leaveAdjustments || []).filter(a => a.staffId === staffId && a.academicYearId === academicYearId);
  const sum = (rows, f) => rows.reduce((t, x) => t + f(x), 0);
  return (db.leaveTypes || []).map(t => {
    const approved = sum(reqs.filter(r => r.typeId === t.id && r.status === 'approved'), r => r.days);
    const pending = sum(reqs.filter(r => r.typeId === t.id && r.status === 'pending'), r => r.days);
    const adjustments = sum(adjs.filter(a => a.typeId === t.id), a => a.days);
    const unlimited = t.daysPerYear === null;
    return { typeId: t.id, name: t.name, code: t.code, active: t.active, halfDayAllowed: t.halfDayAllowed, unlimited,
      allowance: unlimited ? null : t.daysPerYear, adjustments, approved, pending,
      available: unlimited ? null : t.daysPerYear + adjustments - approved - pending };
  }).filter(b => b.active || b.approved || b.pending || b.adjustments)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Approved leave covering this date (for "Away today"), by staff id. */
export function staffAwayOn(db, date) {
  return (db.staffLeaveRequests || []).filter(r => r.status === 'approved' && compareISO(r.fromDate, date) <= 0 && compareISO(date, r.toDate) <= 0
    && isWorkingDay(db, date));
}

/** May this persona approve this request, and would it be a self-approval? {allowed, self, reason}. */
export function approvalRule(db, request, staffId) {
  if (request.staffId !== staffId) return { allowed: true, self: false, reason: null };
  const others = activePrincipals(db).filter(s => s.id !== staffId);
  return others.length
    ? { allowed: false, self: true, reason: 'Your own leave must be sanctioned by the other principal' }
    : { allowed: true, self: true, reason: null };
}

// ---------------------------------------------------------------- leave types (principal)

/** saveLeaveType({id?, name, code, daysPerYear (null = unlimited), halfDayAllowed, active}). */
export function saveLeaveType(db, { id = null, name, code, daysPerYear = null, halfDayAllowed = false, active = true } = {}, ctx) {
  const n = text(name, 'Name', 2, 40);
  const c = String(code ?? '').trim().toUpperCase();
  if (!/^[A-Z]{1,5}$/.test(c)) fail('VALIDATION', 'The short code is 1 to 5 letters');
  if (daysPerYear !== null && !(isHalves(daysPerYear) && daysPerYear >= 0 && daysPerYear <= LEAVE_DAYS_MAX)) {
    fail('VALIDATION', 'Days per year is a number in half-day steps, or blank for a type with no limit');
  }
  const dup = db.leaveTypes.find(t => t.id !== id && (t.code === c || t.name.toLowerCase() === n.toLowerCase()));
  if (dup) fail('VALIDATION', `A leave type with this ${dup.code === c ? 'short code' : 'name'} already exists`);
  const fields = { name: n, code: c, daysPerYear, halfDayAllowed: halfDayAllowed === true, active: active !== false };
  let t;
  if (id) {
    t = mustGet(db, 'leaveTypes', id, 'Leave type');
    Object.assign(t, fields, { updatedAt: ctx.now, updatedBy: ctx.actor.id });
  } else {
    t = { id: newId('lty'), ...fields, createdAt: ctx.now, createdBy: ctx.actor.id, updatedAt: null, updatedBy: null };
    db.leaveTypes.push(t);
  }
  appendAudit(db, ctx, { entity: 'leaveType', entityId: t.id, action: id ? 'update' : 'create',
    summary: `Leave type ${t.code}: ${t.daysPerYear === null ? 'no limit' : `${t.daysPerYear} days a year`}, half day ${t.halfDayAllowed ? 'allowed' : 'not allowed'}, ${t.active ? 'active' : 'retired'}` });
  return t;
}

// ---------------------------------------------------------------- opening balance / adjustment (principal)

/** adjustBalance({staffId, typeId, academicYearId, days (+ or −, half-day steps), reason}) → the adjustment row. */
export function adjustBalance(db, { staffId, typeId, academicYearId, days, reason } = {}, ctx) {
  const s = mustGet(db, 'staff', staffId, 'Staff member');
  const t = mustGet(db, 'leaveTypes', typeId, 'Leave type');
  mustGet(db, 'academicYears', academicYearId, 'Academic year');
  if (t.daysPerYear === null) fail('VALIDATION', `${t.name} has no limit, so it has no balance to adjust`);
  if (!isHalves(days) || days === 0 || Math.abs(days) > LEAVE_DAYS_MAX) fail('VALIDATION', 'Days is a number in half-day steps, above or below zero');
  const why = text(reason, 'Reason', 3, STAFF_LEAVE_REASON_MAX);
  const row = leaveBalances(db, s.id, academicYearId).find(b => b.typeId === t.id);
  const after = (row ? row.available : t.daysPerYear) + days;
  if (after < 0) fail('VALIDATION', `This would leave a balance below zero (${after} days)`);
  const a = { id: newId('lad'), staffId: s.id, typeId: t.id, academicYearId, days, reason: why, createdBy: ctx.actor.id, createdAt: ctx.now };
  db.leaveAdjustments.push(a);
  appendAudit(db, ctx, { entity: 'leaveAdjustment', entityId: a.id, action: 'create',
    summary: `Leave balance of ${s.id} for ${t.code}, ${academicYearId}: ${days > 0 ? '+' : ''}${days} days` });
  return a;
}

// ---------------------------------------------------------------- apply (any staff member, for themselves)

/** applyLeave({typeId, fromDate, toDate, halfDay?, reason}) as staffId → the pending request. */
export function applyLeave(db, { typeId, fromDate, toDate, halfDay = false, reason } = {}, ctx, staffId) {
  const s = mustGet(db, 'staff', staffId, 'Staff member');
  if (s.active === false) fail('VALIDATION', 'This staff record is closed');
  const t = mustGet(db, 'leaveTypes', typeId, 'Leave type');
  if (!t.active) fail('VALIDATION', `${t.name} is no longer in use`);
  if (!isISODate(fromDate) || !isISODate(toDate)) fail('VALIDATION', 'Choose the first and last day of the leave');
  if (compareISO(toDate, fromDate) < 0) fail('VALIDATION', 'The last day is before the first day');
  if (diffDays(fromDate, toDate) + 1 > STAFF_LEAVE_MAX_SPAN) fail('VALIDATION', `One request can cover at most ${STAFF_LEAVE_MAX_SPAN} days; apply for a longer leave in parts`);
  if (diffDays(fromDate, ctx.today) > STAFF_LEAVE_BACKDATE_DAYS) fail('VALIDATION', `Leave can be applied for up to ${STAFF_LEAVE_BACKDATE_DAYS} days after it began; ask the principal about an older one`);
  const half = halfDay === true;
  if (half && fromDate !== toDate) fail('VALIDATION', 'A half day is for a single day');
  if (half && !t.halfDayAllowed) fail('VALIDATION', `${t.name} cannot be taken as a half day`);
  const why = text(reason, 'Reason', 3, STAFF_LEAVE_REASON_MAX);
  const ay = academicYearFor(db, fromDate);
  if (!ay || ay !== academicYearFor(db, toDate)) fail('VALIDATION', 'The leave must fall inside one academic year; apply separately for each year');
  const days = countLeaveDays(db, fromDate, toDate, half);
  if (days === 0) fail('VALIDATION', 'These dates have no working day (weekly off or holiday), so no leave is needed');
  const clash = db.staffLeaveRequests.find(r => r.staffId === s.id && live(r) && compareISO(r.fromDate, toDate) <= 0 && compareISO(fromDate, r.toDate) <= 0);
  if (clash) fail('VALIDATION', `You already have ${clash.status === 'pending' ? 'a request waiting' : 'approved leave'} ${span(clash)}; cancel it first to change it`);
  if (t.daysPerYear !== null) {
    const b = leaveBalances(db, s.id, ay.id).find(x => x.typeId === t.id);
    if (days > b.available) fail('VALIDATION', `This needs ${days} days of ${t.name}; ${b.available} are left${b.pending ? ` (${b.pending} more are waiting for a decision)` : ''}`);
  }
  const r = { id: newId('slv'), staffId: s.id, typeId: t.id, academicYearId: ay.id, fromDate, toDate, halfDay: half, days, reason: why,
    status: 'pending', appliedAt: ctx.now, decidedBy: null, decidedAt: null, decisionNote: null, selfApproved: false,
    cancelledBy: null, cancelledAt: null, cancelReason: null };
  db.staffLeaveRequests.push(r);
  return r;
}

// ---------------------------------------------------------------- sanction (a principal)

/** decideLeave(id, {decision:'approve'|'reject', note?}) by the principal staffId. A rejection needs a note. */
export function decideLeave(db, id, { decision, note } = {}, ctx, staffId) {
  const r = mustGet(db, 'staffLeaveRequests', id, 'Leave request');
  if (r.status !== 'pending') fail('VALIDATION', `This request was already ${r.status}`);
  if (decision !== 'approve' && decision !== 'reject') fail('VALIDATION', 'Choose approve or reject');
  const why = text(note, 'A note', decision === 'reject' ? 3 : 0, STAFF_LEAVE_REASON_MAX);
  let self = false;
  if (decision === 'approve') {
    const rule = approvalRule(db, r, staffId);
    if (!rule.allowed) fail('NOT_ALLOWED', rule.reason);
    self = rule.self;
    const t = mustGet(db, 'leaveTypes', r.typeId, 'Leave type');
    if (t.daysPerYear !== null) {
      const b = leaveBalances(db, r.staffId, r.academicYearId).find(x => x.typeId === t.id);
      // available already counts this pending request
      if (b.available < 0) fail('VALIDATION', `The balance of ${t.name} no longer covers this request (${-b.available} days short); adjust the balance or reject it`);
    }
  }
  Object.assign(r, { status: decision === 'approve' ? 'approved' : 'rejected', decidedBy: staffId, decidedAt: ctx.now, decisionNote: why || null, selfApproved: self });
  appendAudit(db, ctx, { entity: 'staffLeave', entityId: r.id, action: decision,
    summary: `Leave of ${r.staffId} ${r.fromDate} to ${r.toDate} (${r.days} days) ${r.status}${self ? ' (self-approved: the only principal)' : ''}` });
  return r;
}

// ---------------------------------------------------------------- cancel

/**
 * cancelLeave(id, {reason?}): the applicant cancels a pending request, or an approved one before its first day; a
 * principal cancels anyone's approved leave with a reason (and a pending one of their own like any applicant).
 */
export function cancelLeave(db, id, { reason } = {}, ctx, p) {
  const r = mustGet(db, 'staffLeaveRequests', id, 'Leave request');
  if (!live(r)) fail('VALIDATION', `This request was already ${r.status}`);
  const own = r.staffId === p.staffId;
  let why = text(reason, 'Reason', 0, STAFF_LEAVE_REASON_MAX);
  if (own && (r.status === 'pending' || compareISO(ctx.today, r.fromDate) < 0)) {
    // the applicant's own withdrawal: no reason needed
  } else if (p.role === 'admin' && r.status === 'approved') {
    why = text(reason, 'Reason', 3, STAFF_LEAVE_REASON_MAX);
  } else if (own) {
    fail('VALIDATION', 'This leave has started; ask the principal to cancel it');
  } else {
    fail('NOT_ALLOWED', 'A pending request is approved or rejected, not cancelled');
  }
  Object.assign(r, { status: 'cancelled', cancelledBy: p.staffId, cancelledAt: ctx.now, cancelReason: why || null });
  appendAudit(db, ctx, { entity: 'staffLeave', entityId: r.id, action: 'cancel',
    summary: `Leave of ${r.staffId} ${r.fromDate} to ${r.toDate} (${r.days} days) cancelled by ${own ? 'the applicant' : 'the principal'}` });
  return r;
}
