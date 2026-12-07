// Staff attendance and substitute cover (schema v9, slice 'staffAttendance').
// Attendance per working day (school-wide holidays and weekly offs left out): present, half day, late (with the time),
// absent, on leave. The principal marks anyone; a staff member checks themself in for today (present, or late with the
// time), and the principal can correct it (the earlier mark is kept in `history`). An approved staff leave (slice hr)
// shows as "on leave" when nothing is marked, and the day cannot be marked present/half day/late without a correction
// note. staffAttendance ids are `sat-<date>-<staffId>`.
// Monthly sheet: counts per staff member (the accountant reads the counts, the principal everything; printable). Since
// schema v10 the accountant's copy of the rows is accountantRow: date and status only (no note, time, history or who marked;
// in SQL the trigger-kept staff_attendance_days, 0016), and the monthly counts are computed from those.
// Cover: when a teacher is on approved leave or absent, the principal names a cover teacher per programme per day
// (coverAssignments, ids `cov-<date>-<programId>`). The assignment is recorded and shown on the principal's and the
// covering teacher's home. It does NOT give the covering teacher that programme's register or diary: every RLS policy
// scopes a teacher by app.my_program_ids(), and widening that for a day is not a cheap or safe change (see README).

import { fail } from './ids.js';
import { isISODate, compareISO, isHHMM, dateRange, daysInMonth } from './dates.js';
import { isWorkingDay } from './calendar.js';
import { byId, mustGet, fullName } from './people.js';
import { appendAudit } from './audit.js';

export const STAFF_STATUSES = [
  { key: 'present', label: 'Present' }, { key: 'halfDay', label: 'Half day' }, { key: 'late', label: 'Late' }, { key: 'absent', label: 'Absent' }, { key: 'onLeave', label: 'On leave' },
];
export const NOTE_MAX = 200;
export const statusLabel = key => STAFF_STATUSES.find(s => s.key === key)?.label ?? key;
export const attendanceId = (date, staffId) => `sat-${date}-${staffId}`;
export const coverId = (date, programId) => `cov-${date}-${programId}`;
/** The accountant's view of a staff attendance row (schema v10): no note, time, history or who marked it. */
export const accountantRow = r => ({ id: r.id, staffId: r.staffId, date: r.date, status: r.status });
const note = v => {
  const t = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (t.length > NOTE_MAX) fail('VALIDATION', `The note must be at most ${NOTE_MAX} characters`);
  return t;
};

/** The approved leave covering this staff member on this date, or null. */
export const approvedLeaveOn = (db, staffId, date) => (db.staffLeaveRequests || []).find(r => r.staffId === staffId && r.status === 'approved'
  && compareISO(r.fromDate, date) <= 0 && compareISO(date, r.toDate) <= 0) || null;

/** A day's status as shown: the mark, else 'onLeave' from an approved leave, else null (not marked). */
export function dayStatus(db, staffId, date) {
  const row = byId(db.staffAttendance || [], attendanceId(date, staffId));
  if (row) return { status: row.status, time: row.time, note: row.note, row };
  return approvedLeaveOn(db, staffId, date) ? { status: 'onLeave', time: null, note: '', row: null, fromLeave: true } : { status: null, time: null, note: '', row: null };
}

function put(db, staffId, date, { status, time, note: n }, ctx, self) {
  const id = attendanceId(date, staffId);
  const old = byId(db.staffAttendance, id);
  const history = old ? [...(old.history || []), { status: old.status, time: old.time, note: old.note, by: old.markedBy, at: old.markedAt, self: old.self }] : [];
  const row = { id, staffId, date, status, time, note: n, markedBy: ctx.actor.id, markedByRole: ctx.actor.role, markedAt: ctx.now, self, history };
  if (old) Object.assign(old, row); else db.staffAttendance.push(row);
  appendAudit(db, ctx, { entity: 'staffAttendance', entityId: id, action: old ? 'correct' : self ? 'checkIn' : 'mark', summary: `${staffId} on ${date}: ${status}${time ? ` ${time}` : ''}` });
  return old || row;
}

/** mark({staffId, date, status, time?, note?}) — the principal. A day on approved leave marked otherwise needs a note. */
export function markStaff(db, input = {}, ctx) {
  const s = mustGet(db, 'staff', input.staffId, 'Staff member');
  if (s.active === false) fail('VALIDATION', `${fullName(s)} is no longer on the staff`);
  if (!isISODate(input.date)) fail('VALIDATION', 'Choose the date');
  if (compareISO(input.date, ctx.today) > 0) fail('VALIDATION', 'Attendance is not marked ahead of the day');
  if (!isWorkingDay(db, input.date)) fail('VALIDATION', 'That day is not a working day');
  if (!STAFF_STATUSES.some(x => x.key === input.status)) fail('VALIDATION', 'Choose present, half day, late, absent or on leave');
  const time = input.status === 'late' ? input.time : null;
  if (input.status === 'late' && !isHHMM(time)) fail('VALIDATION', 'Give the time they arrived (HH:MM)');
  const n = note(input.note);
  if (['present', 'halfDay', 'late'].includes(input.status) && approvedLeaveOn(db, s.id, input.date) && !n) {
    fail('VALIDATION', 'This day is on approved leave: add a correction note to mark them at work');
  }
  return put(db, s.id, input.date, { status: input.status, time, note: n }, ctx, false);
}

/** checkIn({time?, late?}) — a staff member for themself, today only; not over a mark the principal made. */
export function checkIn(db, input = {}, ctx, staffId, nowHHMM) {
  if (!isWorkingDay(db, ctx.today)) fail('VALIDATION', 'Today is not a working day');
  const old = byId(db.staffAttendance, attendanceId(ctx.today, staffId));
  if (old && !old.self) fail('VALIDATION', 'The principal has already marked today; ask them to correct it');
  if (approvedLeaveOn(db, staffId, ctx.today)) fail('VALIDATION', 'You are on approved leave today; the principal can correct it');
  const time = input.time || nowHHMM;
  if (!isHHMM(time)) fail('VALIDATION', 'The time is written HH:MM');
  return put(db, staffId, ctx.today, { status: input.late ? 'late' : 'present', time, note: '' }, ctx, true);
}

/** Monthly counts per staff member ('YYYY-MM'): working days, each status, unmarked (up to `today`). */
export function monthlySheet(db, month, today, staffIds = null) {
  if (!/^\d{4}-\d{2}$/.test(month)) fail('VALIDATION', 'Choose a month');
  const [y, m] = month.split('-').map(Number);
  const last = `${month}-${String(daysInMonth(y, m)).padStart(2, '0')}`;
  const end = compareISO(last, today) > 0 ? today : last;
  const days = compareISO(`${month}-01`, end) > 0 ? [] : dateRange(`${month}-01`, end).filter(d => isWorkingDay(db, d));
  const staff = db.staff.filter(s => s.active !== false && (!staffIds || staffIds.includes(s.id)));
  return { month, to: end, workingDays: days.length, rows: staff.map(s => {
    const c = { present: 0, halfDay: 0, late: 0, absent: 0, onLeave: 0, unmarked: 0 };
    const daysOut = [];
    for (const d of days) {
      const st = dayStatus(db, s.id, d);
      if (st.status) c[st.status]++; else c.unmarked++;
      daysOut.push({ date: d, status: st.status, time: st.time });
    }
    return { staffId: s.id, name: fullName(s), role: s.role, ...c, days: daysOut };
  }).sort((a, b) => a.name.localeCompare(b.name)) };
}

/** Teachers away on a date (approved leave or marked absent) with the programmes they teach: the cover list. */
export function coverNeeded(db, date) {
  const out = [];
  for (const s of db.staff.filter(x => x.role === 'teacher' && x.active !== false)) {
    const st = dayStatus(db, s.id, date);
    if (st.status !== 'onLeave' && st.status !== 'absent') continue;
    for (const programId of s.programIds || []) {
      const c = byId(db.coverAssignments || [], coverId(date, programId));
      out.push({ staffId: s.id, staffName: fullName(s), status: st.status, programId, programName: byId(db.programs, programId)?.name ?? '',
        cover: c && c.status === 'active' ? { coverStaffId: c.coverStaffId, coverName: fullName(byId(db.staff, c.coverStaffId)) } : null });
    }
  }
  return out.sort((a, b) => a.programName.localeCompare(b.programName) || a.staffName.localeCompare(b.staffName));
}

/** assignCover({date, programId, coverStaffId, absentStaffId?, note?}) — the principal; replaces that day's cover of the programme. */
export function assignCover(db, input = {}, ctx) {
  if (!isISODate(input.date)) fail('VALIDATION', 'Choose the date');
  if (compareISO(input.date, ctx.today) < 0) fail('VALIDATION', 'Cover is arranged for today or a later day');
  const prog = mustGet(db, 'programs', input.programId, 'Programme');
  const t = byId(db.staff, input.coverStaffId);
  if (!t || t.role !== 'teacher' || t.active === false) fail('VALIDATION', 'Choose a teacher to cover');
  if (dayStatus(db, t.id, input.date).status === 'onLeave' || dayStatus(db, t.id, input.date).status === 'absent') fail('VALIDATION', `${fullName(t)} is away that day`);
  const absentStaffId = input.absentStaffId || null;
  if (absentStaffId && !byId(db.staff, absentStaffId)) fail('VALIDATION', 'Unknown staff member');
  if (absentStaffId === t.id) fail('VALIDATION', 'The cover teacher is someone other than the one away');
  const id = coverId(input.date, prog.id);
  const old = byId(db.coverAssignments, id);
  const row = { id, date: input.date, programId: prog.id, absentStaffId, coverStaffId: t.id, note: note(input.note), status: 'active', by: ctx.actor.id, at: ctx.now };
  if (old) Object.assign(old, row); else db.coverAssignments.push(row);
  appendAudit(db, ctx, { entity: 'cover', entityId: id, action: old ? 'change' : 'assign', summary: `${t.id} covers ${prog.id} on ${input.date}` });
  return old || row;
}

/** cancelCover(id) — the principal. */
export function cancelCover(db, id, ctx) {
  const c = mustGet(db, 'coverAssignments', id, 'Cover');
  if (c.status !== 'active') fail('VALIDATION', 'This cover was already cancelled');
  Object.assign(c, { status: 'cancelled', by: ctx.actor.id, at: ctx.now });
  appendAudit(db, ctx, { entity: 'cover', entityId: id, action: 'cancel', summary: `cover of ${c.programId} on ${c.date} cancelled` });
  return c;
}
