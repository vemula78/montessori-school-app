// Principal analytics (Phase 4): read-only figures for one academic year, month by month, from the stored records
// only. Nothing is written and nothing is estimated: a figure the records cannot give (for example the date a child
// joined, which is not stored) is returned as null and the screen says so.
//   enrolment   active children per programme and level; leavers (leftOn inside the year)
//   attendance  per programme and month over the programme's working days up to today: present (present + late),
//               absent, leave, unmarked; % present = (present + late) / marked days, in basis points; children under 75%
//               in the current term (term = from the latest fee instalment due date on or before today, else the year start)
//   fees        invoiced (after concessions) by issue month, received (money in, 'credit' transfers excluded) by payment
//               month, open balance by days past the effective due date: not due, 0-30, 31-60, 61-90, over 90.
//               Totals equal duesSummary (invoiced - concessions, balances) and outstandingReport (externalReceivedPaise).
//   staff       approved leave days per month (each working day of a request counted in its own month; half day 0.5)
//   learning    observations recorded per programme per month (observation date)
import { compareISO, dateRange, diffDays, daysInMonth, isISODate } from './dates.js';
import { byId, fullName, sortByName } from './people.js';
import { isWorkingDay, academicYearFor } from './calendar.js';
import { invoiceAmounts } from './fees.js';
import { effectiveDueDate } from './late-fee.js';
import { workingDatesBetween } from './hr.js';
import { fail } from './ids.js';

export const LOW_ATTENDANCE_BP = 7500;
export const AGE_BANDS = ['notDue', 'd0to30', 'd31to60', 'd61to90', 'over90'];

const monthOf = (iso) => iso.slice(0, 7);
const monthStart = (m) => `${m}-01`;
const monthEnd = (m) => `${m}-${String(daysInMonth(Number(m.slice(0, 4)), Number(m.slice(5, 7)))).padStart(2, '0')}`;
const minISO = (a, b) => (compareISO(a, b) <= 0 ? a : b);
const maxISO = (a, b) => (compareISO(a, b) >= 0 ? a : b);
/** Integer basis points of n / d (null when d is 0). */
export const bp = (n, d) => (d ? Math.round((n * 10000) / d) : null);

/** 'YYYY-MM' of every month the academic year touches, in order. */
export function yearMonths(ay) {
  const out = [];
  let y = Number(ay.startDate.slice(0, 4)), m = Number(ay.startDate.slice(5, 7));
  const last = monthOf(ay.endDate);
  for (let i = 0; i < 24; i++) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    out.push(key);
    if (key === last) break;
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/** The current term: from the latest instalment due date (fee structures of the year) on or before today, else the year start. */
export function currentTerm(db, ay, today) {
  const end = minISO(today, ay.endDate);
  const starts = new Map();
  for (const s of db.feeStructures || []) {
    if (s.academicYearId !== ay.id) continue;
    for (const i of s.installments || []) {
      if (!isISODate(i.dueDate) || compareISO(i.dueDate, ay.startDate) < 0 || compareISO(i.dueDate, end) > 0) continue;
      if (!starts.has(i.name) || compareISO(i.dueDate, starts.get(i.name)) < 0) starts.set(i.name, i.dueDate);
    }
  }
  let best = null;
  for (const [name, from] of starts) if (!best || compareISO(from, best.from) > 0) best = { name, from };
  return best ? { label: best.name, from: best.from, to: end } : { label: 'This academic year', from: ay.startDate, to: end };
}

/** Attendance tallies of the given children over [from, to] on their programme's working days (one record per date and child). */
function tally(db, kids, from, to, recs, working) {
  const t = { workingDays: 0, present: 0, late: 0, absent: 0, leave: 0, unmarked: 0 };
  if (compareISO(from, to) > 0) return t;
  for (const s of kids) {
    for (const d of dateRange(from, to)) {
      if (!working(d, s.programId)) continue;
      t.workingDays++;
      const st = recs.get(`${d}|${s.id}`);
      if (st) t[st]++; else t.unmarked++;
    }
  }
  return t;
}
const marked = (t) => t.present + t.late + t.absent + t.leave;

/**
 * analyticsDashboard(db, {academicYearId, today, sections?}) → {academicYearId, academicYearLabel, months, today,
 *   enrolment, attendance, fees, staff, learning} (a section left out of `sections` is null).
 */
export function analyticsDashboard(db, { academicYearId, today, sections = ['enrolment', 'attendance', 'fees', 'staff', 'learning'] } = {}) {
  if (!isISODate(today)) fail('VALIDATION', `Invalid date: ${today}`);
  const ay = byId(db.academicYears, academicYearId);
  if (!ay) fail('NOT_FOUND', 'Academic year not found');
  const months = yearMonths(ay);
  const upTo = minISO(today, ay.endDate);
  const programs = [...db.programs].sort((a, b) => a.name.localeCompare(b.name));
  const progName = (id) => byId(db.programs, id)?.name ?? '—';
  const want = new Set(sections);
  const out = { academicYearId: ay.id, academicYearLabel: ay.label || ay.id, startDate: ay.startDate, endDate: ay.endDate, today, months, enrolment: null, attendance: null, fees: null, staff: null, learning: null };
  const active = db.students.filter((s) => s.status === 'active');

  if (want.has('enrolment')) {
    const byProgram = programs.map((p) => {
      const kids = active.filter((s) => s.programId === p.id);
      const levels = {};
      for (const s of kids) { const k = s.level || 'notSet'; levels[k] = (levels[k] || 0) + 1; }
      return { programId: p.id, programName: p.name, active: kids.length, levels };
    }).filter((r) => r.active || programs.find((p) => p.id === r.programId)?.active !== false);
    const leavers = sortByName(db.students.filter((s) => s.status === 'left' && s.leftOn && compareISO(s.leftOn, ay.startDate) >= 0 && compareISO(s.leftOn, ay.endDate) <= 0))
      .map((s) => ({ studentId: s.id, name: fullName(s), programName: progName(s.programId), leftOn: s.leftOn, month: monthOf(s.leftOn) }));
    const leftNoDate = db.students.filter((s) => s.status === 'left' && !s.leftOn).length;
    out.enrolment = { totalActive: active.length, byProgram, leavers, leftNoDate, joiners: null };
  }

  if (want.has('attendance')) {
    const recs = new Map((db.attendance || []).map((a) => [`${a.date}|${a.studentId}`, a.status]));
    const cache = new Map();
    const working = (d, pid) => { const k = `${d}|${pid}`; if (!cache.has(k)) cache.set(k, isWorkingDay(db, d, pid)); return cache.get(k); };
    const byProgram = programs.map((p) => {
      const kids = active.filter((s) => s.programId === p.id);
      return { programId: p.id, programName: p.name, children: kids.length, months: months.map((m) => {
        const t = tally(db, kids, maxISO(monthStart(m), ay.startDate), minISO(monthEnd(m), upTo), recs, working);
        return { month: m, ...t, marked: marked(t), presentBp: bp(t.present + t.late, marked(t)) };
      }) };
    }).filter((r) => r.children);
    const term = currentTerm(db, ay, today);
    const below = [];
    for (const s of active) {
      const t = tally(db, [s], term.from, term.to, recs, working);
      const pct = bp(t.present + t.late, marked(t));
      if (pct !== null && pct < LOW_ATTENDANCE_BP) below.push({ studentId: s.id, name: fullName(s), programName: progName(s.programId), presentBp: pct, present: t.present + t.late, marked: marked(t), unmarked: t.unmarked });
    }
    below.sort((a, b) => a.presentBp - b.presentBp || a.name.localeCompare(b.name));
    out.attendance = { byProgram, term, below, thresholdBp: LOW_ATTENDANCE_BP };
  }

  if (want.has('fees')) {
    const rows = new Map(months.map((m) => [m, { month: m, invoicedPaise: 0, receivedPaise: 0 }]));
    const row = (m) => { if (!rows.has(m)) rows.set(m, { month: m, invoicedPaise: 0, receivedPaise: 0, outsideYear: true }); return rows.get(m); };
    const ageing = Object.fromEntries(AGE_BANDS.map((k) => [k, { invoices: 0, balancePaise: 0 }]));
    const totals = { invoicedPaise: 0, receivedPaise: 0, balancePaise: 0, openPaise: 0 };
    for (const inv of db.invoices) {
      if (inv.academicYearId !== ay.id || inv.status === 'cancelled') continue;
      const a = invoiceAmounts(db, inv);
      row(monthOf(inv.issueDate)).invoicedPaise += a.totalPaise;
      totals.invoicedPaise += a.totalPaise;
      totals.balancePaise += a.balancePaise;
      if (a.balancePaise > 0) {
        const eff = effectiveDueDate(db, inv);
        const late = compareISO(today, eff) > 0 ? diffDays(eff, today) : -1;
        const b = ageing[late < 0 ? 'notDue' : late <= 30 ? 'd0to30' : late <= 60 ? 'd31to60' : late <= 90 ? 'd61to90' : 'over90'];
        b.invoices++; b.balancePaise += a.balancePaise; totals.openPaise += a.balancePaise;
      }
    }
    for (const p of db.payments) {
      if (p.mode === 'credit' || p.status !== 'valid') continue;
      const payAy = p.academicYearId ?? academicYearFor(db, p.paidOn)?.id;
      if (payAy !== ay.id) continue;
      row(monthOf(p.paidOn)).receivedPaise += p.amountPaise;
      totals.receivedPaise += p.amountPaise;
    }
    out.fees = { months: [...rows.values()].sort((a, b) => (a.month < b.month ? -1 : 1)), ageing, totals };
  }

  if (want.has('staff')) {
    const days = new Map(months.map((m) => [m, 0]));
    let total = 0;
    for (const r of db.staffLeaveRequests || []) {
      if (r.status !== 'approved' || r.academicYearId !== ay.id) continue;
      const all = workingDatesBetween(db, r.fromDate, r.toDate);
      const dates = r.halfDay ? all.slice(0, 1) : all; // as countLeaveDays: a half day is 0.5 of one day
      const each = r.halfDay ? 0.5 : 1;
      for (const d of dates) { const m = monthOf(d); days.set(m, (days.get(m) || 0) + each); }
      total += r.days;
    }
    out.staff = { leaveByMonth: [...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([month, n]) => ({ month, days: n })), leaveDaysTotal: total };
  }

  if (want.has('learning')) {
    const byProgram = programs.map((p) => ({ programId: p.id, programName: p.name, months: months.map((m) => ({ month: m, count: 0 })) }));
    const at = new Map(byProgram.map((r) => [r.programId, r]));
    let total = 0;
    for (const o of db.observations || []) {
      if (compareISO(o.date, ay.startDate) < 0 || compareISO(o.date, ay.endDate) > 0) continue;
      const r = at.get(o.programId);
      const cell = r?.months.find((x) => x.month === monthOf(o.date));
      if (cell) { cell.count++; total++; }
    }
    out.learning = { byProgram: byProgram.filter((r) => r.months.some((x) => x.count) || active.some((s) => s.programId === r.programId)), total };
  }
  return out;
}
