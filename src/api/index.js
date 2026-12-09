// The only data module screens import. Async facade over the pure domain.
// Two modes, bound to the entry HTML (never a runtime toggle):
//   demo     (root index.html)  — this file: localStorage, seed data, persona switcher.
//   supabase (app/index.html sets window.__APP_CONFIG__) — ./remote.js: same signatures, same ApiError codes,
//            reads over the server-scoped snapshot, writes through the `command` Edge Function.
// Writes go through the command registry (src/domain/commands.js): the SAME authorize + run that the
// server executes. Results are structured clones, so screens can never mutate stored state by accident.

import { Storage, DB_KEY, memoryBackend } from '../store/storage.js';
import { todayISO, nowISO, isISODate, diffDays, tsToMs, addDays as addDaysISO } from '../domain/dates.js';
import { byId, fullName, childrenOf, sortByName } from '../domain/people.js';
import * as M from '../domain/messaging.js';
import * as C from '../domain/calendar.js';
import * as H from '../domain/holiday-csv.js';
import * as T from '../domain/transport.js';
import { simulationPlan } from '../domain/sim.js';
import * as F from '../domain/fees.js';
import { reconcile } from '../domain/reconcile.js';
import * as A from '../domain/attendance.js';
import * as D from '../domain/diary.js';
import { listAudit } from '../domain/audit.js';
import { validateDb } from '../domain/validate.js';
import {
  COMMANDS, execute, buildPersonas, photoConsentFor, systemPersona, ctxFor as cmdCtx, allow as allowP, mustSee as mustSeeP, canManageNotice, visibleThread,
  visibleRoutes, mustRoute, driverTrip, teachesProgram, tripOut as tripOutP, STAFF_SEES_ALL, CONSENT_VERSION,
} from '../domain/commands.js';
import { remindersDue, lateFeesDueList } from '../domain/reminders.js';
import { parseCsvObjects } from '../domain/csv.js';
import * as I from '../domain/import-people.js';
import { guardianExport } from '../domain/export.js';
import { previewCurriculumCsv } from '../domain/curriculum.js';
import { previewStaffCsv, STAFF_CSV_TEMPLATE } from '../domain/staff-import.js';
import { listPresentations } from '../domain/presentations.js';
import { listObservations, learnerVisible } from '../domain/observations.js';
import { progressState, progressHistory } from '../domain/progress.js';
import { nextLessonsForChild, nextLessonsForClass } from '../domain/next-lessons.js';
import { weekPlan, mondayOf } from '../domain/planner.js';
import { PICKUP_CHANGE_LABEL } from '../domain/care.js';
import { listReports, getReport } from '../domain/reports.js';
import { reportDraft } from '../domain/report-drafts.js';
import { homeTip } from '../domain/home-tips.js';
import { photoView } from '../domain/photos.js';
import { retentionPlan } from '../domain/retention.js';
import { createDemoPhotos } from './demo-photos.js';
import { twoStepRequired, listDataRequests, whoCanSee, PRIVILEGED_ROLES, nightlyJobStatus } from '../domain/admin.js';
import { PERMISSIONS } from '../domain/permissions.js';
import * as EV from '../domain/evaluations.js';
import { signatureList, currentSignature, SIGNATURE_MIMES, SIGNATURE_MAX_BYTES, SIGNATURE_MAX_EDGE } from '../domain/signatures.js';
import { schoolDetails, officeHoursStatus } from '../domain/school.js';
import { sniffMime, pngSize, fileProblem } from '../domain/files.js';
import { healthAlerts, healthView } from '../domain/health.js';
import { filesOfNotice, NOTICE_FILE_MIMES, NOTICE_FILE_MAX_BYTES } from '../domain/notice-files.js';
import { RUNNING_LATE_KINDS, threadVisible } from '../domain/commands.js';
import { upiLink } from '../domain/upi.js';
import { slotsFor } from '../domain/ptm.js';
import { leaveBalances, staffAwayOn, approvalRule, countLeaveDays } from '../domain/hr.js';
import * as MD from '../domain/medication.js';
import * as SD from '../domain/staff-docs.js';
import { analyticsDashboard } from '../domain/analytics.js';
import * as AM from '../domain/admissions.js';
import * as INV from '../domain/inventory.js';
import * as INC from '../domain/incidents.js';
import * as SL from '../domain/slips.js';
import * as MN from '../domain/menu.js';
import * as SA from '../domain/staff-attendance.js';
import * as CR from '../domain/contact-requests.js';
import { isWorkingDay as isWorkingDayISO } from '../domain/calendar.js';
import { totp, verifyTotp, randomSecret, otpauthUri, secondsLeft } from './totp.js';

export { buildPersonas };

export class ApiError extends Error {
  /** @param {string} code  @param {string} message  @param {any} [details] */
  constructor(code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const SESSION_KEY = 'montessori.session.v1';
// Demo-only account stores (the real app keeps all of this on the server). Blocks are in the demo's local storage; the
// password hash, authenticator secret and sign-in list live in the tab's session storage and vanish with the tab.
export const DEMO_KEYS = { accounts: 'montessori.accounts.v1', password: 'montessori.demo-password.v1', twoStep: 'montessori.demo-two-step.v1', activity: 'montessori.demo-activity.v1' };

export function toApiError(e) {
  if (e instanceof ApiError) return e;
  if (e && typeof e.code === 'string') return new ApiError(e.code, e.message, e.details);
  return e; // a programming error: surface it unchanged
}
const out = x => (x === undefined ? undefined : structuredClone(x));
/** Wrap: async, coded errors → ApiError, results cloned. */
export const op = fn => async (...args) => {
  try { return out(await fn(...args)); } catch (e) { throw toApiError(e); }
};
const toApiErrorSync = fn => { try { return fn(); } catch (e) { throw toApiError(e); } };
/**
 * What a file the user chose is, read from its bytes (never from its name or the browser's type): {mime, bytes, width?,
 * height?, data:Uint8Array}. Both modes check it before anything is sent; the real app's server checks it again.
 */
export async function inspectUpload(blob) {
  if (typeof Blob === 'undefined' || !(blob instanceof Blob)) throw new ApiError('VALIDATION', 'Choose a file first');
  const data = new Uint8Array(await blob.arrayBuffer());
  const mime = sniffMime(data);
  return { mime, bytes: data.length, ...(mime === 'image/png' ? pngSize(data) || {} : {}), data };
}
export const realAppOnly = what => new ApiError('NOT_ALLOWED', `${what} is available in the real app (app/), not in the demo`);

/**
 * The persona-scoped api surface shared by both modes: every read, plus every registry write via `cmd`.
 * @param {{db:()=>any, me:()=>any, clock:()=>Date, cmd:(name:string)=>Function, appUsers?:()=>any, requireConsent?:boolean}} deps
 *   db()  current Db (throws when not loaded); me() current persona (throws NOT_ALLOWED when none);
 *   cmd(name) → async (...args) running that registry command (demo: local commit; supabase: Edge Function).
 *   appUsers() (optional, may be async) → the sign-in links [{id, staffId, guardianId, status}] for "who can see this child";
 *   requireConsent (real app: true) → a parent sees a child only with live app_account consent.
 *   need(names, {from?, to?}?) (real app) → resolves once those collections — or, for the dated ones (diaryEntries,
 *     attendance, pickups, staffAttendance), those dates — are in db(): the principal's and the accountant's snapshot
 *     leaves some out (0019). Every read of such a collection awaits it before it calls db(). The demo has everything.
 *   summary(key) (real app) → a figure the server computed into the snapshot in place of a left-out collection, or null.
 */
export function createSurface({ db, me, clock, cmd, appUsers, requireConsent = false, need = async () => {}, summary = () => null }) {
  const today = () => todayISO(clock());
  // the dates a read needs: one day, or a month 'YYYY-MM' (nothing when the value is not a date: the read reports that)
  const oneDay = d => (isISODate(d) ? { from: d, to: d } : null);
  const monthDates = m => {
    if (!/^\d{4}-\d{2}$/.test(String(m)) || !isISODate(`${m}-01`)) return null;
    const [y, mo] = m.split('-').map(Number);
    const next = mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`;
    return { from: `${m}-01`, to: addDaysISO(next, -1) };
  };
  const needDates = async (names, range) => { if (range) await need(names, range); };
  const allow = (...roles) => allowP(me(), ...roles);
  const mustSee = (p, studentId) => mustSeeP(p, db(), studentId);

  const studentView = (d, s, p) => {
    const v = { ...s, name: fullName(s), programName: byId(d.programs, s.programId)?.name ?? '—' };
    if (p.role === 'driver') v.healthNotes = null; // not needed for boarding
    if (p.role === 'driver' || p.role === 'accountant') v.healthAlerts = null; // as RLS: the principal, the child's teachers and parents only
    return v;
  };
  const visibleGuardianIds = (d, p) => {
    if (STAFF_SEES_ALL.includes(p.role)) return d.guardians.map(g => g.id);
    if (p.role === 'parent') return [p.guardianId];
    if (p.role === 'teacher') return [...new Set(d.students.filter(s => p.studentIds.includes(s.id)).flatMap(s => s.guardianIds))];
    return [];
  };
  /** A teacher sees only the children of a guardian that are in the teacher's programs. */
  const guardianView = (p, g) => ({ ...g, name: fullName(g), studentIds: p.role === 'teacher' ? g.studentIds.filter(id => p.studentIds.includes(id)) : [...g.studentIds] });

  const people = {
    programs: op(() => { me(); return db().programs; }),
    students: op(({ programId } = {}) => {
      const p = me(); const d = db();
      let list = STAFF_SEES_ALL.includes(p.role) ? d.students : d.students.filter(s => p.studentIds.includes(s.id));
      if (programId) list = list.filter(s => s.programId === programId);
      return sortByName(list).map(s => studentView(d, s, p));
    }),
    student: op(id => { const p = me(); mustSee(p, id); return studentView(db(), byId(db().students, id), p); }),
    guardians: op(() => {
      const p = me(); const d = db(); const ids = visibleGuardianIds(d, p);
      return sortByName(d.guardians.filter(g => ids.includes(g.id))).map(g => guardianView(p, g));
    }),
    guardian: op(id => {
      const p = me(); const d = db();
      const g = byId(d.guardians, id);
      if (!g) throw new ApiError('NOT_FOUND', 'Guardian not found');
      if (!visibleGuardianIds(d, p).includes(id)) throw new ApiError('NOT_ALLOWED', 'Not visible to you');
      return guardianView(p, g);
    }),
    staff: op(({ role } = {}) => {
      me();
      return sortByName(db().staff.filter(s => !role || s.role === role)).map(s => ({ ...s, name: fullName(s) }));
    }),
    childrenOf: op(guardianId => {
      const p = me(); const d = db();
      if (!visibleGuardianIds(d, p).includes(guardianId)) throw new ApiError('NOT_ALLOWED', 'Not visible to you');
      return childrenOf(d, guardianId).filter(s => p.role !== 'teacher' || p.studentIds.includes(s.id)).map(s => studentView(d, s, p));
    }),
    /** updateStudent({studentId, programId?, status?, leftOn?, routeId?, stopId?, feeCategory?}) — principal only; the one way a child changes class or leaves. */
    updateStudent: cmd('people.updateStudent'),
    /** updateGuardian({guardianId, firstName?, lastName?, phone?, relation?}) — principal only; the way a correction request is carried out. */
    updateGuardian: cmd('people.updateGuardian'),
    /** addStudent({admissionNo, firstName, lastName, dob, program, route?, stop?, level?, guardian1Name, guardian1Phone, …}) — principal; one new admission. */
    addStudent: cmd('people.addStudent'),
    /** promotionPreview(toAcademicYearId) → {children, promote, final, noLevel, already, rows:[{studentId, name, programId, from, to, outcome}]} — principal. */
    promotionPreview: op(toAcademicYearId => { allow('admin'); return EV.promotionPlan(db(), toAcademicYearId); }),
    /** promoteLevels({toAcademicYearId, skip:[studentId]}) → {children, promoted, skipped, final, noLevel, already} — principal; safe to repeat. */
    promoteLevels: cmd('people.promoteLevels'),
  };
  /** School settings (schema v5): footer of the Progress Report, director's name, privacy contact, office hours, UPI. */
  const school = {
    /** details() → {reportFooter, directorName, privacyContact, officeHours, upi} (null where unset); every signed-in user. */
    details: op(() => { me(); return schoolDetails(db()); }),
    /** setDetails({reportFooter?:{address, phones[], email, website}, directorName?, privacyContact?:{name, role, email}, officeHours?:{start, end, days}, upi?:{vpa, payeeName}}) — principal; null clears. */
    setDetails: cmd('admin.setSchoolDetails'),
    /** officeHours() → {set, open, hours, nextOpen:{day, time, inDays}|null} at this moment (school time). */
    officeHours: op(() => { me(); return officeHoursStatus(db().school, nowISO(clock())); }),
  };
  /** Parent-teacher meeting slots (#88). */
  const ptm = {
    /** slots({eventId?, programId?, date?}) → [{id, eventId, programId, date, start, end, teacherId, teacherName, status, taken, booking:{studentId, studentName, guardianId, bookedAt}|null}] (a parent: only their own bookings are named). */
    slots: op((q = {}) => { const p = allow('admin', 'teacher', 'parent'); return slotsFor(db(), p, q); }),
    /** publishSlots({eventId, programId, date?, from, to, minutes, teacherId?}) → {created, slots} — teacher of the programme or principal. */
    publishSlots: cmd('ptm.publishSlots'),
    cancelSlot: cmd('ptm.cancelSlot'),
    /** book(slotId, studentId) — a parent; one slot per child and meeting (another booking moves it). cancelBooking(slotId). */
    book: cmd('ptm.book'),
    cancelBooking: cmd('ptm.cancelBooking'),
  };
  /** Allergies and medical alerts (#78): the principal, the child's teachers and parents read; the principal and parents set. */
  const health = {
    /** alerts(programId?) → [{studentId, name, allergies, medical, notes, updatedAt, updatedByRole}] for children with any (the badge list); principal all, teacher own programme. */
    alerts: op(programId => {
      const p = allow('admin', 'teacher');
      if (programId) teachesProgram(p, programId); else if (p.role === 'teacher') throw new ApiError('VALIDATION', 'Choose a programme');
      const d = db();
      return healthAlerts(d, p.role === 'admin' ? d.students.map(x => x.id) : p.studentIds, programId || null);
    }),
    /** get(studentId) → {studentId, name, allergies, medical, notes, updatedAt, updatedByRole}. */
    get: op(studentId => { const p = allow('admin', 'teacher', 'parent'); mustSee(p, studentId); return healthView(byId(db().students, studentId)); }),
    /** set({studentId, allergies?, medical?, notes?}) — the principal or a parent of the child; '' clears; audited (field names only). */
    set: cmd('health.set'),
  };
  /** The annual Progress Report (reads follow RLS: staff of the child; parents published reports of their own children). */
  const evaluations = {
    /** list({programId?, studentId?, academicYearId?}) → evaluation views (sections with ratings, total, rated, missing). */
    list: op((q = {}) => EV.listEvaluations(db(), me(), q)),
    get: op(id => EV.getEvaluation(db(), me(), id)),
    /** classStatus({programId, academicYearId}) → [{studentId, name, level, levelLabel, evaluationId, status:'not_started'|'draft'|'submitted'|'published', missing, revision}]. */
    classStatus: op((q = {}) => EV.classStatus(db(), me(), q)),
    /** rubric(level) → {title, sections:[{title, group, scale, values, items:[{key, label}]}]} (the school's wording). */
    rubric: op(level => { me(); return EV.rubric(level); }),
    start: cmd('evaluations.start'),
    startClass: cmd('evaluations.startClass'),
    save: cmd('evaluations.save'),
    submit: cmd('evaluations.submit'),
    publish: cmd('evaluations.publish'),
    unpublish: cmd('evaluations.unpublish'),
  };
  const signatures = {
    /** list() → [{owner, name, role, signs:'Teacher'|'Center Head'|'Director', signature:{id, uploadedAt, …}|null}]: the principal everyone, a teacher themself. */
    list: op(() => signatureList(db(), me())),
    remove: cmd('signatures.remove'),
  };
  /** School set-up (principal; setStopPosition also the route's driver): classes, staff, bus routes and stops. */
  const setup = {
    saveProgram: cmd('setup.saveProgram'),
    setProgramActive: cmd('setup.setProgramActive'),
    saveStaff: cmd('setup.saveStaff'),
    setStaffActive: cmd('setup.setStaffActive'),
    /** previewStaffCsv(text) → {rows:[{line, status, reason, target}], counts}: pure, nothing is written. importStaff(text) previews the same text again itself. */
    previewStaffCsv: op(text => { allow('admin'); return previewStaffCsv(db(), text); }),
    staffCsvTemplate: op(() => { allow('admin'); return STAFF_CSV_TEMPLATE; }),
    importStaff: cmd('setup.importStaff'),
    saveRoute: cmd('setup.saveRoute'),
    setRouteActive: cmd('setup.setRouteActive'),
    saveStop: cmd('setup.saveStop'),
    removeStop: cmd('setup.removeStop'),
    setStopPosition: cmd('setup.setStopPosition'),
  };

  const withFiles = (d, n) => ({ ...n, attachments: filesOfNotice(d, n.id) });
  const withStats = (d, n) => withFiles(d, { ...n, ...M.noticeStats(d, n.id) });
  const byNewest = (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);
  const notices = {
    list: op(async () => {
      const p = me(); await need(['noticeReceipts']); const d = db();
      if (p.role === 'parent') {
        // Only this guardian's own children: never other targeted children.
        return M.noticesForGuardian(d, p.guardianId).map(n => {
          const about = n.receipt.studentIds;
          const audience = n.audience.scope === 'students' ? { ...n.audience, studentIds: n.audience.studentIds.filter(id => about.includes(id)) } : n.audience;
          return withFiles(d, { ...n, urgent: n.urgent === true, audience, aboutStudentIds: [...about] });
        }).sort(byNewest);
      }
      // schema v10: scheduled drafts are listed by scheduled(), never here; a staff circular is listed for the principal and,
      // with their receipt (circular: true), for each staff member it reached
      const sent = n => !M.isScheduledDraft(n);
      const mine = () => M.noticesForStaff(d, p.staffId).filter(sent).map(n => withFiles(d, { ...n, urgent: false, circular: true }));
      if (p.role === 'admin') return d.notices.filter(sent).map(n => withStats(d, { ...n, urgent: n.urgent === true, circular: M.isStaffCircular(n) })).sort(byNewest);
      if (p.role === 'accountant') return [...d.notices.filter(n => sent(n) && !M.isStaffCircular(n)).map(n => withStats(d, { ...n, urgent: n.urgent === true })), ...mine()].sort(byNewest);
      if (p.role === 'teacher') return [...M.noticesForPrograms(d, p.programIds).filter(sent).map(n => withStats(d, { ...n, urgent: n.urgent === true })), ...mine()].sort(byNewest);
      if (p.role === 'driver') return mine().sort(byNewest);
      return [];
    }),
    /** scheduled() → drafts not yet sent nor cancelled, soonest first: the principal all, a teacher their own (schema v10). */
    scheduled: op(() => {
      const p = allow('admin', 'teacher'); const d = db();
      return d.notices.filter(n => M.isScheduledDraft(n) && !n.cancelledAt && (p.role === 'admin' || n.createdBy === p.staffId))
        .map(n => withFiles(d, { ...n, circular: M.isStaffCircular(n), authorName: fullName(byId(d.staff, n.createdBy)) }))
        .sort((a, b) => (a.sendAt < b.sendAt ? -1 : a.sendAt > b.sendAt ? 1 : 0));
    }),
    editScheduled: cmd('notices.editScheduled'),
    cancelScheduled: cmd('notices.cancelScheduled'),
    /** sendDue() → {count}: the real app's server sends due drafts every 15 minutes (cron-trips); the demo sends them itself. */
    sendDue: op(() => ({ count: 0 })),
    /** circularReport(noticeId) → {counts, rows:[{staffId, name, role, readAt, ackAt}]} — who a staff circular reached (principal). */
    circularReport: op(noticeId => {
      allow('admin'); const d = db();
      const n = byId(d.notices, noticeId);
      if (!n || !M.isStaffCircular(n)) throw new ApiError('NOT_FOUND', 'Staff circular not found');
      return M.staffCircularReport(d, noticeId);
    }),
    circularRoles: op(() => M.CIRCULAR_ROLES),
    /** urgentUnread() → a parent's urgent notices not yet read and not withdrawn, newest first (the list() row shape). */
    urgentUnread: op(async () => {
      const p = allow('parent'); await need(['noticeReceipts']); const d = db();
      return M.noticesForGuardian(d, p.guardianId).filter(n => n.urgent === true && !n.withdrawnAt && !n.receipt.readAt)
        .map(n => withFiles(d, { ...n, urgent: true, aboutStudentIds: [...n.receipt.studentIds] })).sort(byNewest);
    }),
    /** markCalled(noticeId, guardianId) / unmarkCalled — the call list of an urgent notice (30 minutes after sending). */
    markCalled: cmd('notices.markCalled'),
    unmarkCalled: cmd('notices.unmarkCalled'),
    send: cmd('notices.send'),
    recipients: op(async noticeId => {
      const p = allow('admin', 'teacher'); await need(['noticeReceipts']); const d = db();
      canManageNotice(p, d, noticeId);
      let rows = M.noticeRecipients(d, noticeId);
      if (p.role === 'teacher') {
        rows = rows.map(r => ({ ...r, studentIds: r.studentIds.filter(id => p.studentIds.includes(id)) })).filter(r => r.studentIds.length > 0);
      }
      return rows.map(r => ({ ...r, studentNames: r.studentIds.map(id => fullName(byId(d.students, id))) }));
    }),
    markRead: cmd('notices.markRead'),
    acknowledge: cmd('notices.acknowledge'),
    /**
     * unread(noticeId) → {counts:{recipients, read, acknowledged}, notRead:[{guardianId, guardianName, phone, studentIds, studentNames}],
     * notAcknowledged:[…]} — who to follow up (#86). Principal; a teacher sees their own children's families only.
     */
    unread: op(async noticeId => {
      const p = allow('admin', 'teacher'); await need(['noticeReceipts']); const d = db();
      canManageNotice(p, d, noticeId);
      const r = M.unreadReport(d, noticeId, { withPhone: true, studentFilter: p.role === 'teacher' ? id => p.studentIds.includes(id) : null });
      const named = rows => rows.map(({ calledBy, ...x }) => ({ ...x, studentNames: x.studentIds.map(id => fullName(byId(d.students, id))),
        calledAt: x.calledAt || null, calledByName: x.calledAt && calledBy ? fullName(byId(d.staff, calledBy)) : null }));
      const n = byId(d.notices, noticeId);
      const from = M.callListFrom(n);
      return { counts: r.counts, notRead: named(r.notRead), notAcknowledged: named(r.notAcknowledged),
        urgent: n.urgent === true, callListFrom: from, callListOpen: tsToMs(nowISO(clock())) >= tsToMs(from) };
    }),
    /**
     * awaitingAck() → {notices, receipts}: notices asking for an acknowledgement that families have not given, and how many
     * families (the principal's home). The real app's snapshot carries the figure (summary.noticeAck), not the receipts.
     */
    awaitingAck: op(async () => {
      allow('admin');
      const s = summary('noticeAck');
      if (s) return { notices: s.notices, receipts: s.receipts };
      await need(['noticeReceipts']); const d = db();
      const byNotice = new Map(d.notices.map(n => [n.id, n]));
      const rows = d.noticeReceipts.filter(r => byNotice.get(r.noticeId)?.requiresAck && !r.ackAt);
      return { notices: new Set(rows.map(r => r.noticeId)).size, receipts: rows.length };
    }),
    /** correct(noticeId, {title?, body?, reason, attachmentIds?}) — the earlier wording is kept in history; attachmentIds = the new full list. */
    correct: cmd('notices.correct'),
    /** withdraw(noticeId, reason) — parents see it marked withdrawn (withdrawnAt) and get none of its files. */
    withdraw: cmd('notices.withdraw'),
    /** discardFile(fileId) — a file uploaded but not yet sent. */
    discardFile: cmd('notices.discardFile'),
  };

  const threads = {
    /** list() → conversations this person may read (the accountant: the fee office's); each has `to` ('teacher' when absent in the doc). */
    list: op(() => {
      const p = allow('admin', 'teacher', 'parent', 'accountant'); const d = db();
      const list = d.threads.filter(t => threadVisible(p, t));
      return list.map(t => M.threadView(d, t, p.role)).sort((a, b) => {
        const ta = a.lastMessage?.sentAt || a.createdAt, tb = b.lastMessage?.sentAt || b.createdAt;
        return ta < tb ? 1 : ta > tb ? -1 : 0;
      });
    }),
    get: op(id => {
      const p = allow('admin', 'teacher', 'parent', 'accountant'); const d = db();
      const t = visibleThread(p, d, id);
      return { thread: M.threadView(d, t, p.role), messages: M.threadMessages(d, id) };
    }),
    /** open({guardianId?, studentId, subject, body, to?:'teacher'|'accountant'|'principal'}) — a parent chooses who; the accountant opens 'accountant' ones. */
    open: cmd('threads.open'),
    reply: cmd('threads.reply'),
    markRead: cmd('threads.markRead'),
    close: cmd('threads.close'),
  };

  const calendar = {
    academicYears: op(() => {
      me(); const d = db();
      return [...d.academicYears].sort((a, b) => (a.startDate < b.startDate ? -1 : 1)).map(ay => ({ ...ay, current: ay.id === d.school.currentAcademicYearId }));
    }),
    events: op(({ academicYearId, programId, types, from, to } = {}) => {
      const p = me(); const d = db();
      const ayId = academicYearId || d.school.currentAcademicYearId;
      let birthdayStudentIds;
      if (p.role === 'parent' || p.role === 'teacher') birthdayStudentIds = p.studentIds;
      else if (p.role === 'driver') birthdayStudentIds = [];
      const evs = C.listEvents(d, { academicYearId: ayId, programId, types, from, to, birthdayStudentIds });
      if (STAFF_SEES_ALL.includes(p.role)) return evs;
      // parents/teachers: school-wide events plus their own programs; drivers: school-wide only
      return evs.filter(ev => ev.type === 'birthday' || ev.programIds.length === 0 || ev.programIds.some(x => p.programIds.includes(x)));
    }),
    create: cmd('calendar.create'),
    update: cmd('calendar.update'),
    remove: cmd('calendar.remove'),
    previewHolidayCsv: op((text, academicYearId) => { allow('admin'); return H.previewHolidayCsv(db(), text, academicYearId); }),
    importHolidays: cmd('calendar.importHolidays'),
    isWorkingDay: op((dateISO, programId) => { me(); return C.isWorkingDay(db(), dateISO, programId); }),
  };

  const tripOut = (t, p) => tripOutP(db(), t, p);
  const transport = {
    routes: op(() => { const p = me(); return visibleRoutes(p, db()); }),
    route: op(id => { const p = me(); return mustRoute(p, db(), id); }),
    routeForStudent: op(studentId => {
      const p = me(); mustSee(p, studentId); const d = db();
      const s = byId(d.students, studentId);
      if (!s.routeId) return null;
      const route = byId(d.routes, s.routeId);
      return route ? { route, stop: route.stops.find(x => x.id === s.stopId) || null } : null;
    }),
    roster: op(routeId => { const p = allow('admin', 'driver'); mustRoute(p, db(), routeId); return T.routeRoster(db(), routeId); }),
    startTrip: cmd('transport.startTrip'),
    endTrip: cmd('transport.endTrip'),
    recordPosition: cmd('transport.recordPosition'),
    recordPositions: cmd('transport.recordPositions'),
    markChild: cmd('transport.markChild'),
    activeTrip: op(routeId => { const p = me(); mustRoute(p, db(), routeId); const t = T.activeTripFor(db(), routeId); return t ? tripOut(t, p) : null; }),
    /** For the driver's screen, of a trip it holds (from activeTrip): riders not yet marked, each child's standing mark, the next stop, whether the route is finished. */
    checklist: op(trip => { const p = allow('admin', 'driver'); mustRoute(p, db(), trip?.routeId); return T.tripChecklist(db(), trip); }),
    /** Phase 10, of a trip it holds (from activeTrip): the bus GPS line {ok, attention, text} for the principal and the driver, or null (no bus GPS on this route, simulated or over). */
    gpsLine: op(trip => { const p = allow('admin', 'driver'); const r = mustRoute(p, db(), trip?.routeId); return T.gpsLine(r, trip, nowISO(clock())); }),
    trips: op(({ routeId, date } = {}) => {
      const p = me(); const d = db();
      const routeIds = new Set(visibleRoutes(p, d).map(r => r.id));
      if (p.role === 'parent') throw new ApiError('NOT_ALLOWED', 'Use the bus view for your child');
      return d.trips.filter(t => routeIds.has(t.routeId) && (!routeId || t.routeId === routeId) && (!date || t.date === date))
        .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)).map(t => tripOut(t, p));
    }),
    parentView: op(studentId => {
      const p = me(); mustSee(p, studentId);
      const now = clock();
      return T.parentView(db(), studentId, nowISO(now), todayISO(now));
    }),
    simulationPlan: op((routeId, o = {}) => { const p = allow('admin', 'driver'); return simulationPlan(mustRoute(p, db(), routeId), o); }),
    /**
     * absences(routeId, date = today) → [{studentId, fromDate, toDate}]: absences parents reported for children on the route that
     * cover the date (the driver's stop list). Dates only, never the reason. Principal and the route's driver/attendant.
     */
    absences: op((routeId, date) => {
      const p = allow('admin', 'driver'); const d = db(); mustRoute(p, d, routeId);
      const on = date || today();
      const kids = new Set(d.students.filter(s => s.routeId === routeId && s.status === 'active').map(s => s.id));
      return (d.leaveRequests || []).filter(r => kids.has(r.studentId) && r.status === 'active' && r.fromDate <= on && on <= r.toDate)
        .map(r => ({ studentId: r.studentId, fromDate: r.fromDate, toDate: r.toDate }));
    }),
    /**
     * receivers(routeId) → {studentId: [{id, name, relation, phone}]}: the people each child's family listed as allowed to collect
     * them (active), for "who received the child" on a drop. Principal and the route's driver/attendant.
     */
    /** runningLate({routeId, kind, reason?}) — kind one of runningLateKinds(), reason ≤ 120 chars: an important notice to the route's families. Driver of the route, principal. */
    runningLate: cmd('transport.runningLate'),
    runningLateKinds: op(() => [...RUNNING_LATE_KINDS]),
    receivers: op(routeId => {
      const p = allow('admin', 'driver'); const d = db(); mustRoute(p, d, routeId);
      const kids = d.students.filter(s => s.routeId === routeId && s.status === 'active').map(s => s.id);
      return Object.fromEntries(kids.map(id => [id, (d.pickupContacts || []).filter(c => c.studentId === id && c.status === 'active')
        .map(c => ({ id: c.id, name: c.name, relation: c.relation, phone: c.phone }))]));
    }),
  };

  function seeInvoice(p, d, id) {
    const inv = byId(d.invoices, id);
    if (!inv) throw new ApiError('NOT_FOUND', 'Invoice not found');
    if (!(STAFF_SEES_ALL.includes(p.role) || (p.role === 'parent' && p.studentIds.includes(inv.studentId)))) throw new ApiError('NOT_ALLOWED', 'Not your invoice');
    return inv;
  }
  function seePayment(p, d, id) {
    const pay = byId(d.payments, id);
    if (!pay) throw new ApiError('NOT_FOUND', 'Payment not found');
    if (!(STAFF_SEES_ALL.includes(p.role) || (p.role === 'parent' && p.studentIds.includes(pay.studentId)))) throw new ApiError('NOT_ALLOWED', 'Not your payment');
    return pay;
  }
  const fin = () => allow('admin', 'accountant');
  const fees = {
    heads: op(() => { allow('admin', 'accountant', 'parent'); return db().feeHeads; }),
    structures: op(({ academicYearId } = {}) => { fin(); return db().feeStructures.filter(s => !academicYearId || s.academicYearId === academicYearId); }),
    saveStructure: cmd('fees.saveStructure'),
    /** startAcademicYear({startDate, endDate, label?, copyFrom?}) → {academicYear, yearCreated, sourceStructures, structuresCopied, structuresSkippedExisting} — principal; safe to repeat. */
    startAcademicYear: cmd('fees.startAcademicYear'),
    setCurrentAcademicYear: cmd('fees.setCurrentAcademicYear'),
    /** setLateFeeRule({graceDays, mode:'flat'|'perDay', amountPaise, capPaise|null, shiftDueToWorkingDay} | null) — principal. */
    setLateFeeRule: cmd('fees.setLateFeeRule'),
    /** yearNotice() → {kind:'startNext', …} | {kind:'switch', …} | null: the year change the home page reminds staff of. */
    yearNotice: op(() => { fin(); return F.yearRolloverNotice(db(), today()); }),
    generateInvoices: cmd('fees.generateInvoices'),
    /** createInvoice({studentId, academicYearId, title, dueDate, lines:[{headId, amountPaise, description?}]}) — a one-off invoice for one child. */
    createInvoice: cmd('fees.createInvoice'),
    invoices: op(({ studentId, status, academicYearId, programId } = {}) => {
      const p = allow('admin', 'accountant', 'parent'); const d = db(); const asOf = today();
      return d.invoices
        .filter(i => (STAFF_SEES_ALL.includes(p.role) || p.studentIds.includes(i.studentId))
          && (!studentId || i.studentId === studentId) && (!status || i.status === status)
          && (!academicYearId || i.academicYearId === academicYearId)
          && (!programId || byId(d.students, i.studentId)?.programId === programId))
        .map(i => F.invoiceView(d, i, asOf))
        .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.number < b.number ? -1 : 1));
    }),
    invoice: op(id => { const p = allow('admin', 'accountant', 'parent'); const d = db(); return F.invoiceView(d, seeInvoice(p, d, id), today()); }),
    addConcession: cmd('fees.addConcession'),
    removeConcession: cmd('fees.removeConcession'),
    lateFeeDue: op((invoiceId, asOfDate) => {
      const p = allow('admin', 'accountant', 'parent'); const d = db();
      return F.lateFeeDue(d, seeInvoice(p, d, invoiceId), asOfDate || today());
    }),
    /** The accountant's "late fees due" list (computed as of today; nothing is applied automatically). */
    lateFeesDueList: op(() => { fin(); return lateFeesDueList(db(), today()); }),
    applyLateFee: cmd('fees.applyLateFee'),
    /** applyLateFees({invoiceIds}) → {applied:[{invoiceId, line}], skipped:[{invoiceId, reason}]} */
    applyLateFees: cmd('fees.applyLateFees'),
    waiveLateFee: cmd('fees.waiveLateFee'),
    cancelInvoice: cmd('fees.cancelInvoice'),
    recordPayment: cmd('fees.recordPayment'),
    cancelPayment: cmd('fees.cancelPayment'),
    /**
     * refund({paymentId, invoiceId, amountPaise, mode, reference, date, reason}) — money back against an invoice allocation.
     * refund({creditId, amountPaise, mode, reference, date, reason}) — return unallocated credit (advance) held on account.
     * refund({paymentId, invoiceId: null, amountPaise, …}) — same, from that payment's unconsumed credit.
     * date must be on/after the payment date and not in the future.
     */
    refund: cmd('fees.refund'),
    payments: op(({ studentId, from, to } = {}) => {
      const p = allow('admin', 'accountant', 'parent'); const d = db();
      return d.payments
        .filter(x => (STAFF_SEES_ALL.includes(p.role) || p.studentIds.includes(x.studentId))
          && (!studentId || x.studentId === studentId) && (!from || x.paidOn >= from) && (!to || x.paidOn <= to))
        // externalReceivedPaise: money actually received; 'credit' payments are internal transfers (0)
        .map(x => ({ ...x, studentName: fullName(byId(d.students, x.studentId)), externalReceivedPaise: x.mode === 'credit' ? 0 : x.amountPaise }))
        .sort((a, b) => (a.recordedAt < b.recordedAt ? 1 : a.recordedAt > b.recordedAt ? -1 : 0));
    }),
    payment: op(id => { const p = allow('admin', 'accountant', 'parent'); return seePayment(p, db(), id); }),
    receiptView: op(paymentId => { const p = allow('admin', 'accountant', 'parent'); seePayment(p, db(), paymentId); return F.receiptView(db(), paymentId); }),
    availableCredit: op(studentId => { const p = allow('admin', 'accountant', 'parent'); mustSee(p, studentId); return F.availableCreditPaise(db(), studentId); }),
    outstandingReport: op(({ academicYearId, programId, asOfDate } = {}) => {
      fin(); const d = db();
      return F.outstandingReport(d, { academicYearId: academicYearId || d.school.currentAcademicYearId, programId, asOfDate: asOfDate || today() });
    }),
    reconcile: op(() => { fin(); return reconcile(db(), { asOfDate: today() }); }),
    /** duesSummary({academicYearId?, asOfDate?}) → {rows (programme x instalment), byHead, ageing, totals}; totals equal outstandingReport's. */
    duesSummary: op(({ academicYearId, asOfDate } = {}) => {
      fin(); const d = db();
      return F.duesSummary(d, { academicYearId: academicYearId || d.school.currentAcademicYearId, asOfDate: asOfDate || today() });
    }),
    /** statement(studentId, academicYearId?) → the year's fee statement (receipts, refunds, net, paid by head); staff, or the child's parent. */
    statement: op((studentId, academicYearId) => {
      const p = allow('admin', 'accountant', 'parent'); mustSee(p, studentId); const d = db();
      return F.feeStatement(d, studentId, academicYearId || d.school.currentAcademicYearId);
    }),
    mockOnlinePayment: cmd('fees.mockOnlinePayment'),
    /** upiLink(studentId, invoiceIds?) → {link:'upi://pay?…'|null, vpa, payeeName, amountPaise, note} or null when the school set no UPI ID. Parent of the child or finance staff. */
    upiLink: op((studentId, invoiceIds) => { const p = allow('admin', 'accountant', 'parent'); mustSee(p, studentId); return upiLink(db(), studentId, invoiceIds || null); }),
    /** claimUpi({studentId, invoiceIds, amountPaise, reference, paidOn}) → claim (pending). A parent of the child. */
    claimUpi: cmd('fees.claimUpi'),
    /** claims({status?, studentId?}) → [claim + studentName], newest first; finance staff all, a parent their own children's. */
    claims: op(({ status, studentId } = {}) => {
      const p = allow('admin', 'accountant', 'parent'); const d = db();
      return (d.paymentClaims || []).filter(c => (STAFF_SEES_ALL.includes(p.role) || p.studentIds.includes(c.studentId)) && (!status || c.status === status) && (!studentId || c.studentId === studentId))
        .map(c => ({ ...c, studentName: fullName(byId(d.students, c.studentId)) })).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    }),
    /** confirmClaim(claimId, {paidOn?}) → {claim, payment} (a receipt); rejectClaim(claimId, reason) → claim. Finance staff. */
    confirmClaim: cmd('fees.confirmClaim'),
    rejectClaim: cmd('fees.rejectClaim'),
  };

  const attendance = {
    forDate: op(async (date, programId) => { const p = allow('admin', 'teacher'); teachesProgram(p, programId); await needDates(['attendance'], oneDay(date)); return A.attendanceForDate(db(), date, programId); }),
    mark: cmd('attendance.mark'),
    summary: op(async (studentId, from, to) => {
      const p = allow('admin', 'teacher', 'parent'); mustSee(p, studentId);
      await needDates(['attendance'], isISODate(from) && isISODate(to) ? { from, to } : null);
      return A.attendanceSummary(db(), studentId, from, to);
    }),
  };

  const diary = {
    forStudentDate: op(async (studentId, date) => { const p = allow('admin', 'teacher', 'parent'); mustSee(p, studentId); await needDates(['diaryEntries'], oneDay(date)); return D.diaryForStudentDate(db(), studentId, date); }),
    forProgramDate: op(async (programId, date) => { const p = allow('admin', 'teacher'); teachesProgram(p, programId); await needDates(['diaryEntries'], oneDay(date)); return D.diaryForProgramDate(db(), programId, date); }),
    add: cmd('diary.add'),
    /** addMany({programId, date, studentIds, type, data}) — the same entry for several children, all or none. */
    addMany: cmd('diary.addMany'),
    /** correct(entryId, {data}) / remove(entryId) — the teacher who wrote it within 24 hours, the principal at any time. */
    correct: cmd('diary.correct'),
    remove: cmd('diary.remove'),
    markRead: cmd('diary.markRead'),
    /** acknowledge(entryId) — a parent's "I will send it" on a 'needs' entry. */
    acknowledge: cmd('diary.acknowledge'),
    /** markReceived(entryId) — staff: what a "please send" entry asked for arrived (once); the parent reads "Received by the school". */
    markReceived: cmd('diary.markReceived'),
    /** removeMany(entryIds) → {removed, ids}: several entries at once (a whole-class entry), all or none. */
    removeMany: cmd('diary.removeMany'),
    /** markReadMany(ids): a parent's read receipts for one day, sent after the page is painted (the real app reloads once). */
    markReadMany: op(async (ids) => { for (const id of ids) await cmd('diary.markRead')(id); }),
  };

  // the accountant reads the audit log except the account desk's rows (entity appUser) and staff-leave decisions and
  // corrections (they would show a rejected or cancelled leave; the accountant reads approved dates only), as RLS does
  // (batch 2, 0013) and staff documents and medication: staff data and a child's health, the principal's alone
  // (schema v11) a family's pick-up changes and the weekly lesson planner: the accountant reads neither table
  const PRINCIPAL_ONLY_AUDIT = ['appUser', 'staffLeave', 'leaveAdjustment', 'staffDocument', 'medication', 'incident', 'scheduledNotice', 'contactRequest', 'pickupChange', 'lessonPlan'];
  const audit = { list: op(q => {
    allow('admin', 'accountant');
    const rows = listAudit(db(), q || {});
    return me().role === 'admin' ? rows : rows.filter(r => !PRINCIPAL_ONLY_AUDIT.includes(r.entity));
  }) };

  // ---------------- administration: data requests, announcement, oversight (same reads and commands in both modes) ----------------
  const rights = {
    /** list() → a parent's own requests, or every family's for the principal (newest first, with guardianName). */
    list: op(() => listDataRequests(db(), allow('admin', 'parent'))),
    /** file({kind:'export'|'erasure'|'correction', details}) — a parent, for their own data. */
    file: cmd('rights.file'),
    /** update(id, {status:'in_progress'|'done'|'declined', resolution?}) — the principal; closing needs a resolution and is final. */
    update: cmd('rights.update'),
  };
  const announcement = {
    /** set({text, tone:'info'|'warn', until?}) → school.announcement; clear() → null. Plain text, at most 280 characters. */
    set: cmd('admin.setAnnouncement'),
    clear: cmd('admin.clearAnnouncement'),
  };
  const actorName = (d, r) => {
    if (r.actorRole === 'system') return 'System';
    const who = byId(d.staff, r.actorId) || byId(d.guardians, r.actorId);
    return who ? fullName(who) : null;
  };
  const oversight = {
    /** history({entity?, entityId?, from?, to?, actor? (person id | 'system'), q? (text in the summary), limit?}) → audit rows (newest first) with actorName; reads through audit.list, so the real app's audit_log. */
    history: op(async q => {
      allow('admin', 'accountant');
      const rows = await audit.list(q || {});
      const d = db();
      return rows.map(r => ({ ...r, actorName: actorName(d, r) }));
    }),
    /** whoCanSee(studentId) → {student, viewers:[{kind, id, name, role, via, signIn, consent?, sees}]}: the authorization rule itself, run for everyone. */
    whoCanSee: op(async studentId => { allow('admin'); return whoCanSee(db(), studentId, { appUsers: appUsers ? await appUsers() : null, requireConsent }); }),
    /** permissions() → {actors:[{key,label}], capabilities:[{key,label,allow:{actor:boolean}}]}: the matrix the tests hold equal to the real rules. */
    permissions: op(() => { allow('admin'); return PERMISSIONS; }),
    /** nightlyJob() → {state:'none'|'ok'|'failed'|'stale', at, summary}: the last nightly run as cron-daily recorded it in the audit log (the demo has none). */
    nightlyJob: op(async () => { allow('admin'); return nightlyJobStatus(await audit.list({ entity: 'nightlyJob', limit: 1 }), +clock()); }),
  };


  // ---------------- Phase 3: curriculum, observations, photos, progress, reports ----------------
  // Reads work over the same Db shape in both modes (the real app's snapshot carries the same collections, scoped by RLS).
  const curriculum = {
    /** list({area?, includeRetired? = true}) → presentations in classroom order (area, sequence, name). Staff only. */
    list: op(({ area, includeRetired = true } = {}) => listPresentations(db(), me(), { area, includeRetired })),
    /** previewCsv(text) → {rows, duplicates, rejected, counts}: pure, nothing is written. importCsv(text) previews the same text again itself. */
    previewCsv: op(text => { allow('admin'); return previewCurriculumCsv(db(), text); }),
    importCsv: cmd('curriculum.importCsv'),
    loadStarter: cmd('curriculum.loadStarter'),
    save: cmd('curriculum.save'),
    retire: cmd('curriculum.retire'),
    restore: cmd('curriculum.restore'),
  };
  const observations = {
    /** list({studentId} | {programId}, from?, to?) → newest first; parents get shared observations of their own children only. */
    list: op(async (q = {}) => { const p = me(); await need(['observations', 'photos']); return listObservations(db(), p, q); }),
    add: cmd('observations.add'),
    edit: cmd('observations.edit'),
    remove: cmd('observations.remove'),
    share: cmd('observations.share'),
    unshare: cmd('observations.unshare'),
  };
  const progress = {
    /** state({studentId} | {programId}) → the current status per (child, presentation); staff only (parents see the report). */
    state: op(async (q = {}) => { const p = me(); await need(['progressEvents']); return progressState(db(), p, q); }),
    /** history(studentId, presentationId) → every event, oldest first. */
    history: op(async (studentId, presentationId) => { const p = me(); await need(['progressEvents']); return progressHistory(db(), p, studentId, presentationId); }),
    record: cmd('progress.record'),
    /** recordMany({entries:[{studentId, presentationId, status, date, note?, correction?, reason?}]}) → {recorded, events}: all or none. */
    recordMany: cmd('progress.recordMany'),
  };
  const reports = {
    list: op((q = {}) => listReports(db(), me(), q)),
    get: op(id => getReport(db(), me(), id)),
    generate: cmd('reports.generate'),
    saveNarratives: cmd('reports.saveNarratives'),
    submit: cmd('reports.submit'),
    publish: cmd('reports.publish'),
    unpublish: cmd('reports.unpublish'),
  };
  /** The photo rows of an observation as this persona may see them (parents: ready photos of shared observations only). */
  const photoRows = (p, d, observationId) => {
    const o = (d.observations || []).find(x => x.id === observationId);
    if (!o) throw new ApiError('NOT_FOUND', 'Observation not found');
    if (!['admin', 'teacher', 'parent'].includes(p.role) || !learnerVisible(p, o.studentId) || (p.role === 'parent' && !o.sharedAt)) throw new ApiError('NOT_ALLOWED', 'Not visible to you');
    return (d.photos || []).filter(x => x.observationId === o.id && (p.role === 'parent' ? x.status === 'ready' : !['deleted', 'expired'].includes(x.status)))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).map(photoView);
  };
  const photos = {
    list: op(async observationId => {
      const p = me(); await need(['observations', 'photos']);
      const rows = photoRows(p, db(), observationId); return p.role === 'parent' && rows.length && !photoConsentFor(db(), rows[0].studentId) ? [] : rows;
    }),
    /** stored() → {count, bytes} of the ready photos of the last 120 days' observations (the principal's retention page). */
    stored: op(async () => {
      allow('admin'); await need(['photos']);
      const ready = (db().photos || []).filter(x => x.status === 'ready');
      return { count: ready.length, bytes: ready.reduce((n, x) => n + (x.bytes || 0), 0) };
    }),
    /** consent(studentId) → true when photos of this child may be taken (photoConsentFor); staff only. */
    consent: op(studentId => { const p = allow('admin', 'teacher'); mustSee(p, studentId); return photoConsentFor(db(), studentId); }),
    /** consentStatus({programId} | {studentIds}) → {studentId: boolean} for the staff photo badges; a parent: own children by id. */
    consentStatus: op(({ programId, studentIds } = {}) => {
      const p = allow('admin', 'teacher', 'parent'); const d = db();
      if (p.role === 'parent' && (programId || !(Array.isArray(studentIds) && studentIds.length) || studentIds.some(id => !p.studentIds.includes(id)))) throw new ApiError('NOT_ALLOWED', 'Ask about your own children only');
      // as the server: a known programme the caller teaches, its active children only
      if (programId && !d.programs.some(x => x.id === programId)) throw new ApiError('NOT_FOUND', 'Program not found');
      if (programId && p.role === 'teacher' && !(p.programIds || []).includes(programId)) throw new ApiError('NOT_ALLOWED', 'Not your programme');
      if (!programId && !(Array.isArray(studentIds) && studentIds.length)) throw new ApiError('VALIDATION', 'Give a programId or studentIds');
      const ids = programId ? d.students.filter(s => s.programId === programId && s.status === 'active').map(s => s.id) : studentIds;
      return Object.fromEntries(ids.map(id => { mustSee(p, id); return [id, photoConsentFor(d, id)]; }));
    }),
  };

  // ---- care: absences reported in advance, who may collect a child, who did. Reads follow RLS (0009): the principal
  // all; a teacher their programmes' children; a parent their own (consent-scoped in the real app); nobody else.
  const careScope = (roles = ['admin', 'teacher', 'parent']) => {
    const p = allow(...roles);
    return { p, mine: sid => p.role === 'admin' || p.studentIds.includes(sid) };
  };
  const inProgram = (d, programId) => (programId ? new Set(d.students.filter(s => s.programId === programId).map(s => s.id)) : null);
  const care = {
    /** leave({studentId?, programId?, from?}) → absences reported by parents (from = toDate on or after), soonest first. */
    leave: op(({ studentId, programId, from } = {}) => {
      const { p, mine } = careScope();
      if (programId) teachesProgram(p, programId);
      if (studentId) mustSee(p, studentId);
      const d = db(), ids = inProgram(d, programId);
      return (d.leaveRequests || []).filter(r => mine(r.studentId) && (!studentId || r.studentId === studentId) && (!ids || ids.has(r.studentId)) && (!from || r.toDate >= from))
        .sort((a, b) => (a.fromDate < b.fromDate ? -1 : a.fromDate > b.fromDate ? 1 : 0));
    }),
    /** requestLeave({studentId, fromDate, toDate, reason?}) — a parent, for their own child, from today on. */
    requestLeave: cmd('leave.request'),
    withdrawLeave: cmd('leave.withdraw'),
    markLeaveSeen: cmd('leave.markSeen'),
    /** whoMayCollect(studentId) → {guardians (the ones this person may see), otherGuardians (count of the rest), contacts (active),
     *  former ({id, name} of people removed from the list, so older pick-up records still read)}. */
    whoMayCollect: op(studentId => {
      const { p } = careScope();
      mustSee(p, studentId);
      const d = db(), s = byId(d.students, studentId);
      const visible = new Set(visibleGuardianIds(d, p));
      const guardians = (s.guardianIds || []).map(id => byId(d.guardians, id)).filter(g => g && visible.has(g.id))
        .map(g => ({ id: g.id, name: fullName(g), relation: g.relation, phone: p.role === 'parent' && g.id !== p.guardianId ? null : g.phone }));
      return { guardians, otherGuardians: (s.guardianIds || []).length - guardians.length,
        contacts: (d.pickupContacts || []).filter(c => c.studentId === studentId && c.status === 'active'),
        former: (d.pickupContacts || []).filter(c => c.studentId === studentId && c.status !== 'active').map(c => ({ id: c.id, name: c.name })) };
    }),
    addContact: cmd('pickup.addContact'),
    removeContact: cmd('pickup.removeContact'),
    /** pickups({studentId?, programId?, date?, from?}) → the pick-up log, newest first. */
    pickups: op(async ({ studentId, programId, date, from } = {}) => {
      const { p, mine } = careScope();
      if (programId) teachesProgram(p, programId);
      if (studentId) mustSee(p, studentId);
      // one day, from a day on, or (neither) every pick-up the server sends
      if (date) await needDates(['pickups'], oneDay(date)); else await need(['pickups'], from && isISODate(from) ? { from } : undefined);
      const d = db(), ids = inProgram(d, programId);
      return (d.pickups || []).filter(x => mine(x.studentId) && (!studentId || x.studentId === studentId) && (!ids || ids.has(x.studentId))
        && (!date || x.date === date) && (!from || x.date >= from)).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    }),
    /** recordPickup({studentId, date, collectedBy:{kind:'guardian'|'contact'|'other', id?, name?}, note?}) — teacher or principal. */
    recordPickup: cmd('pickup.record'),
    /**
     * changes({studentId?, programId?, date?, from?}) → the pick-up changes families sent for a day (schema v11), soonest first, with
     * the child's name, the collector's name and relation (someone else collects) and a label. The principal all; a teacher their
     * programmes' children; a parent their own; drivers and the accountant nothing (RLS 0017).
     */
    changes: op(({ studentId, programId, date, from } = {}) => {
      const { p, mine } = careScope();
      if (programId) teachesProgram(p, programId);
      if (studentId) mustSee(p, studentId);
      const d = db(), ids = inProgram(d, programId);
      return (d.pickupChanges || []).filter(r => mine(r.studentId) && (!studentId || r.studentId === studentId) && (!ids || ids.has(r.studentId))
        && (!date || r.date === date) && (!from || r.date >= from))
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt < b.createdAt ? -1 : 1))
        .map(r => {
          const s = byId(d.students, r.studentId), c = r.contactId ? byId(d.pickupContacts || [], r.contactId) : null;
          return { ...r, studentName: s ? fullName(s) : r.studentId, programId: s ? s.programId : null, kindLabel: PICKUP_CHANGE_LABEL[r.kind] || r.kind,
            contactName: c ? c.name : null, contactRelation: c ? c.relation : null };
        });
    }),
    /** requestChange({studentId, date, kind:'late'|'early'|'collector', time?, contactId?, note?}) — a parent; contactId from whoMayCollect().contacts. */
    requestChange: cmd('pickup.requestChange'),
    withdrawChange: cmd('pickup.withdrawChange'),
    markChangeSeen: cmd('pickup.markChangeSeen'),
  };

  // ---- staff leave (slice 'hr'). Reads follow RLS (0012): the principal every row; any other staff member their own
  // requests and adjustments, and the leave types; parents nothing.
  const HR_STAFF = ['admin', 'teacher', 'accountant', 'driver'];
  const hrYear = (d, academicYearId) => academicYearId || C.academicYearFor(d, todayISO(clock()))?.id || d.school.currentAcademicYearId;
  const hrOut = (d, r) => { const t = byId(d.leaveTypes, r.typeId), s = byId(d.staff, r.staffId); return { ...r, typeName: t?.name ?? r.typeId, typeCode: t?.code ?? '', staffName: s ? fullName(s) : r.staffId }; };
  const newestFirst = (a, b) => (a.fromDate < b.fromDate ? 1 : a.fromDate > b.fromDate ? -1 : 0);
  const hr = {
    /** types({all?}) → leave types by name (active only unless all). */
    types: op(({ all = false } = {}) => { allow(...HR_STAFF); return (db().leaveTypes || []).filter(t => all || t.active).sort((a, b) => a.name.localeCompare(b.name)); }),
    /** myBalances({academicYearId?}) → {academicYearId, rows: leaveBalances} for the signed-in staff member. */
    myBalances: op(({ academicYearId } = {}) => { const p = allow(...HR_STAFF); const d = db(), ay = hrYear(d, academicYearId); return { academicYearId: ay, rows: leaveBalances(d, p.staffId, ay) }; }),
    /** myRequests() → own requests, newest first, with typeName/typeCode. */
    myRequests: op(() => { const p = allow(...HR_STAFF); const d = db(); return (d.staffLeaveRequests || []).filter(r => r.staffId === p.staffId).sort(newestFirst).map(r => hrOut(d, r)); }),
    /** countDays({fromDate, toDate, halfDay?}) → working days these dates would use (0 while the dates are not valid). */
    countDays: op(({ fromDate, toDate, halfDay = false } = {}) => {
      allow(...HR_STAFF);
      return isISODate(fromDate) && isISODate(toDate) && fromDate <= toDate && diffDays(fromDate, toDate) < 92 ? countLeaveDays(db(), fromDate, toDate, halfDay === true) : 0;
    }),
    /** requests({status?, staffId?, month? 'YYYY-MM'}) → principal: everyone's requests, newest first; each with canApprove/selfApproval for the viewer. */
    requests: op(({ status, staffId, month } = {}) => {
      const p = allow('admin'); const d = db();
      return (d.staffLeaveRequests || []).filter(r => (!status || r.status === status) && (!staffId || r.staffId === staffId)
        && (!month || (r.fromDate.slice(0, 7) <= month && month <= r.toDate.slice(0, 7))))
        .sort(newestFirst)
        .map(r => { const rule = approvalRule(d, r, p.staffId); return { ...hrOut(d, r), canApprove: rule.allowed, selfApproval: rule.self, approveBlockedReason: rule.reason }; });
    }),
    /** pendingCount() → principal: requests waiting for a decision. */
    pendingCount: op(() => { allow('admin'); return (db().staffLeaveRequests || []).filter(r => r.status === 'pending').length; }),
    /** awayToday() → principal: [{staffId, staffName, role, typeName, fromDate, toDate, halfDay}] on approved leave today. */
    awayToday: op(() => {
      allow('admin'); const d = db();
      return staffAwayOn(d, todayISO(clock())).map(r => { const o = hrOut(d, r); return { staffId: r.staffId, staffName: o.staffName, role: byId(d.staff, r.staffId)?.role ?? null, typeName: o.typeName, fromDate: r.fromDate, toDate: r.toDate, halfDay: r.halfDay }; });
    }),
    /** balances({academicYearId?}) → principal: {academicYearId, staff:[{staffId, staffName, role, rows}]} for active staff. */
    balances: op(({ academicYearId } = {}) => {
      allow('admin'); const d = db(), ay = hrYear(d, academicYearId);
      return { academicYearId: ay, staff: d.staff.filter(s => s.active !== false).map(s => ({ staffId: s.id, staffName: fullName(s), role: s.role, rows: leaveBalances(d, s.id, ay) }))
        .sort((a, b) => a.staffName.localeCompare(b.staffName)) };
    }),
    /** adjustments({staffId?, academicYearId?}) → principal: opening balances and corrections, newest first. */
    adjustments: op(({ staffId, academicYearId } = {}) => {
      allow('admin');
      return (db().leaveAdjustments || []).filter(a => (!staffId || a.staffId === staffId) && (!academicYearId || a.academicYearId === academicYearId)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    }),
    /** approvedLeave({month? 'YYYY-MM'}) → principal and accountant (payroll): everyone's approved leave, dates and type only (never a reason or note). */
    approvedLeave: op(({ month } = {}) => {
      allow('admin', 'accountant'); const d = db();
      return (d.staffLeaveRequests || []).filter(r => r.status === 'approved' && (!month || (r.fromDate.slice(0, 7) <= month && month <= r.toDate.slice(0, 7)))).sort(newestFirst)
        .map(r => { const o = hrOut(d, r); return { id: r.id, staffId: r.staffId, staffName: o.staffName, typeName: o.typeName, typeCode: o.typeCode, fromDate: r.fromDate, toDate: r.toDate, halfDay: r.halfDay, days: r.days }; });
    }),
    saveType: cmd('hr.saveLeaveType'),
    adjustBalance: cmd('hr.adjustBalance'),
    /** apply({typeId, fromDate, toDate, halfDay?, reason}) — any staff member, for themselves. */
    apply: cmd('hr.applyLeave'),
    /** decide(id, {decision:'approve'|'reject', note?}) — a principal. */
    decide: cmd('hr.decideLeave'),
    /** cancel(id, {reason?}) — the applicant, or a principal (approved leave, with a reason). */
    cancel: cmd('hr.cancelLeave'),
  };

  /** Children/fees CSV import helpers that need no server (parsing and the suggested column mapping). */
  const importHelpers = {
    /** parseCsv(text) → {headers, rows:[{line, values}], problems:[{line, reason}]} — pass rows to stage() unchanged. */
    parseCsv: op(text => { allow('admin', 'accountant'); return parseCsvObjects(text); }),
    targetFields: op(kind => { allow('admin', 'accountant'); if (!I.TARGET_FIELDS[kind]) throw new ApiError('VALIDATION', `Unknown import kind: ${kind}`); return { fields: I.TARGET_FIELDS[kind], required: I.REQUIRED_FIELDS[kind] }; }),
    suggestMapping: op((kind, headers) => { allow('admin', 'accountant'); return I.suggestMapping(kind, headers || []); }),
  };

  /** Read-only learning suggestions (staff of the child). */
  const learning = {
    /** homeTip(area, seed) → one short "how to help at home" sentence for a classroom area, or null. Pure; the seed (an observation id) keeps the pick stable. */
    homeTip: op((area, seed) => homeTip(area, seed)),
    /** nextLessons(studentId) → {ageMonths, areas:[{area, current, next, nextCount, later, laterCount, lastSeen, daysSince, notSeen}]} from the curriculum and the current progress. */
    nextLessons: op(async (studentId, { notSeenDays } = {}) => {
      const p = allow('admin', 'teacher'); mustSee(p, studentId);
      await need(['progressEvents']); const d = db();
      return nextLessonsForChild({ presentations: listPresentations(d, p, { includeRetired: true }), state: progressState(d, p, { studentId }), student: byId(d.students, studentId), today: today(), notSeenDays });
    }),
    /** nextLessonsForClass(programId) → {groups:[{area, presentation, studentIds}], notSeen:[{studentId, area, …}]} for the programme's active children. */
    nextLessonsForClass: op(async (programId, { notSeenDays } = {}) => {
      const p = allow('admin', 'teacher');
      if (p.role === 'teacher' && !(p.programIds || []).includes(programId)) throw new ApiError('NOT_ALLOWED', 'Not your programme');
      await need(['progressEvents']); const d = db();
      const students = d.students.filter(s => s.programId === programId && s.status === 'active');
      return nextLessonsForClass({ presentations: listPresentations(d, p, { includeRetired: true }), state: progressState(d, p, { programId }), students, today: today(), notSeenDays });
    }),
    /**
     * reportDraft(reportId) → {narratives:{overall, practicalLife, …}, used:{progress, observations}}: a starting text per area
     * of a DRAFT termly report from the report's progress lines and the child's observations in the term (shared and
     * staff-only). Writes nothing; the editor fills empty boxes and asks before replacing text.
     */
    reportDraft: op(async (reportId) => {
      const p = allow('admin', 'teacher'); await need(['observations', 'photos']); const d = db();
      const r = getReport(d, p, reportId);
      if (r.status !== 'draft') throw new ApiError('VALIDATION', 'Only a draft report can be drafted from observations');
      return reportDraft({ report: r, student: byId(d.students, r.studentId), observations: listObservations(d, p, { studentId: r.studentId, from: r.fromDate, to: r.toDate }) });
    }),
  };

  // ---- weekly lesson planner (slice 'learning', schema v11): the programme's teachers and the principal; never parents,
  // the accountant or drivers (RLS 0017 gives them no row)
  const planner = {
    /** week({programId, week?}) → {programId, programName, week, days (Mon–Sat), items, notYetGiven}: week = a Monday (default: this week). */
    week: op(async ({ programId, week } = {}) => {
      const p = allow('admin', 'teacher'); await need(['lessonPlans']); const d = db();
      if (!byId(d.programs, programId)) throw new ApiError('NOT_FOUND', 'Program not found');
      teachesProgram(p, programId);
      const w = week || mondayOf(today());
      return { ...weekPlan(d, { programId, week: w }), programName: byId(d.programs, programId).name, thisWeek: mondayOf(today()) };
    }),
    /** add({programId, week, items:[{studentId, presentationId, day?, carriedFrom?}]}) → {inputRows, added, alreadyPlanned, items}. */
    add: cmd('planner.add'),
    remove: cmd('planner.remove'),
    /** give(itemId, {status?, date?, note?}) → {item, event}: records progress through progress.record and marks the item given. */
    give: op(async (itemId, opts = {}) => {
      await need(['lessonPlans']);
      const it = (db().lessonPlans || []).find(x => x.id === itemId);
      return cmd('planner.give')({ ...opts, itemId, studentId: it ? it.studentId : '' });
    }),
  };

  // ---- medication (slice 'medication', schema v7). Reads follow RLS (0013): the principal every child; a teacher the
  // children of their programmes; a parent their own children; the accountant and drivers nothing.
  const medSee = (studentId) => { const p = allow('admin', 'teacher', 'parent'); mustSee(p, studentId); return p; };
  const staffName = (d, id) => (id ? fullName(byId(d.staff, id)) : null);
  const medKid = (d, p, studentId) => {
    const s = byId(d.students, studentId), t = today();
    const auths = (d.medAuthorisations || []).filter(a => a.studentId === studentId);
    const authById = new Map(auths.map(a => [a.id, a]));
    return {
      studentId, studentName: fullName(s), canAuthorise: p.role === 'parent' && s.status === 'active', canRecord: p.role === 'admin' || p.role === 'teacher',
      authorisations: auths.map(a => ({ ...a, guardianName: fullName(byId(d.guardians, a.guardianId)), routeLabel: MD.routeLabel(a.route), scheduleText: MD.scheduleText(a), state: MD.authState(a, t) }))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)),
      doses: (d.medDoses || []).filter(x => x.studentId === studentId).map(x => ({ ...x, medicine: authById.get(x.authId)?.medicine ?? '', givenByName: staffName(d, x.givenBy),
        witnessName: staffName(d, x.witnessId), reasonLabel: MD.reasonLabel(x.reason) }))
        .sort((a, b) => (`${a.date} ${a.time} ${a.recordedAt}` < `${b.date} ${b.time} ${b.recordedAt}` ? 1 : -1)),
    };
  };
  const medication = {
    routes: op(() => { allow('admin', 'teacher', 'parent'); return MD.MED_ROUTES; }),
    notGivenReasons: op(() => { allow('admin', 'teacher', 'parent'); return MD.MED_NOT_GIVEN; }),
    limits: op(() => { allow('admin', 'teacher', 'parent'); return { maxDays: MD.MED_MAX_DAYS, maxTimes: MD.MED_MAX_TIMES }; }),
    /** forChild(studentId) → {studentId, studentName, canAuthorise, canRecord, authorisations (newest first), doses (newest first)}. */
    forChild: op(studentId => { const p = medSee(studentId); return medKid(db(), p, studentId); }),
    /** myChildren() → a parent: forChild() of each of their children, active first. */
    myChildren: op(() => {
      const p = allow('parent'); const d = db();
      return childrenOf(d, p.guardianId).filter(s => p.studentIds.includes(s.id))
        .sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1) || fullName(a).localeCompare(fullName(b)))
        .map(s => medKid(d, p, s.id));
    }),
    /** today({programId?}) → {date, rows:[…slots, extra], due, recorded}: current medicines of the children this person teaches (principal: all). */
    today: op(({ programId } = {}) => {
      const p = allow('admin', 'teacher'); const d = db(); const t = today();
      const kids = new Map(d.students.filter(s => s.status === 'active' && (p.role === 'admin' || p.studentIds.includes(s.id)) && (!programId || s.programId === programId)).map(s => [s.id, s]));
      const dosesToday = (d.medDoses || []).filter(x => x.date === t);
      const rows = (d.medAuthorisations || []).filter(a => kids.has(a.studentId) && MD.authState(a, t) === 'current').map(a => {
        const s = kids.get(a.studentId), mine = dosesToday.filter(x => x.authId === a.id);
        const asNeeded = a.schedule.kind === 'asNeeded';
        return { studentId: s.id, studentName: fullName(s), programId: s.programId, programName: byId(d.programs, s.programId)?.name ?? '', authId: a.id,
          medicine: a.medicine, dose: a.dose, routeLabel: MD.routeLabel(a.route), storage: a.storage, scheduleText: MD.scheduleText(a),
          asNeeded, asNeededReason: asNeeded ? a.schedule.reason : null,
          slots: asNeeded ? [] : a.schedule.times.map(slot => ({ slot, dose: mine.find(x => x.slot === slot) || null })),
          extra: mine.filter(x => !x.slot) };
      }).sort((a, b) => a.studentName.localeCompare(b.studentName) || a.medicine.localeCompare(b.medicine));
      return { date: t, rows, due: rows.reduce((n, r) => n + r.slots.filter(x => !x.dose).length, 0),
        recorded: rows.reduce((n, r) => n + r.slots.filter(x => x.dose).length + r.extra.length, 0) };
    }),
    /** staffChoices() → [{id, name}] active staff who can witness a dose (not the viewer). */
    staffChoices: op(() => {
      const p = allow('admin', 'teacher');
      return sortByName(db().staff.filter(s => s.active !== false && s.id !== p.staffId)).map(s => ({ id: s.id, name: fullName(s) }));
    }),
    /** authorise({studentId, medicine, dose, route, times? | asNeeded+asNeededReason, fromDate, toDate, storage?, declared:true}) — a parent. */
    authorise: cmd('medication.authorise'),
    /** stop(authId) — a parent of the child. */
    stop: cmd('medication.stop'),
    /** recordDose({authId, outcome, slot?, time?, dose?, reason?, witnessId?, note?}) — the principal or the child's teacher. */
    recordDose: cmd('medication.recordDose'),
  };

  // ---- staff documents (slice 'staffDocs', schema v7): the principal keeps the list; every staff member reads their own.
  const DOC_STAFF = ['admin', 'teacher', 'accountant', 'driver'];
  const docRow = (d, t) => x => { const s = byId(d.staff, x.staffId); return { ...x, staffName: fullName(s), staffRole: s?.role ?? null, typeLabel: SD.docTypeLabel(x.type), ...SD.docState(x, t) }; };
  const docOrder = (a, b) => (a.expiresOn && b.expiresOn ? (a.expiresOn < b.expiresOn ? -1 : a.expiresOn > b.expiresOn ? 1 : 0) : a.expiresOn ? -1 : b.expiresOn ? 1 : 0)
    || a.staffName.localeCompare(b.staffName) || a.typeLabel.localeCompare(b.typeLabel);
  const docList = ({ filter = 'all', staffId } = {}) => {
    const d = db(), t = today();
    const all = (d.staffDocuments || []).filter(x => x.status === 'active' && (!staffId || x.staffId === staffId)).map(docRow(d, t)).sort(docOrder);
    const missing = SD.driversMissingLicence(d, t).filter(s => !staffId || s.id === staffId)
      .map(s => ({ staffId: s.id, staffName: fullName(s), staffRole: s.role, typeKey: 'drivingLicence', typeLabel: SD.docTypeLabel('drivingLicence') }))
      .sort((a, b) => a.staffName.localeCompare(b.staffName));
    const counts = { all: all.length, expired: all.filter(x => x.state === 'expired').length, expiring: all.filter(x => x.state === 'expiring').length, missing: missing.length };
    const rows = filter === 'missing' ? [] : filter === 'expired' || filter === 'expiring' ? all.filter(x => x.state === filter) : all;
    return { today: t, rows, missing, counts };
  };
  const saveDoc = cmd('staffDocs.save');
  const staffDocs = {
    types: op(() => { allow(...DOC_STAFF); return SD.STAFF_DOC_TYPES; }),
    /** list({filter?:'all'|'expiring'|'expired'|'missing', staffId?}) → {today, rows, missing, counts} — principal. */
    list: op((q = {}) => { allow('admin'); return docList(q || {}); }),
    /** mine() → {today, rows} the signed-in staff member's own active documents (read-only). */
    mine: op(() => {
      const p = allow(...DOC_STAFF); const d = db(), t = today();
      return { today: t, rows: (d.staffDocuments || []).filter(x => x.status === 'active' && x.staffId === p.staffId).map(docRow(d, t)).sort(docOrder) };
    }),
    /** attention() → {expired, expiring, missing, total} — principal (home: Needs attention). */
    attention: op(() => {
      allow('admin'); const { counts } = docList();
      return { expired: counts.expired, expiring: counts.expiring, missing: counts.missing, total: counts.expired + counts.expiring + counts.missing };
    }),
    staffChoices: op(() => { allow('admin'); return sortByName(db().staff.filter(s => s.active !== false)).map(s => ({ id: s.id, name: fullName(s), role: s.role })); }),
    /**
     * save({id?, staffId, type, reference?, issuedOn?, expiresOn?, note?}) — principal. Only the last 4 characters of
     * `reference` leave this function (the full number is never sent, stored, logged or audited); omitted on an edit keeps them.
     */
    save: op((a = {}) => {
      const { reference, refLast4: _drop, ...rest } = a || {};
      void _drop;
      return saveDoc({ ...rest, ...(reference !== undefined && reference !== null ? { refLast4: SD.refLast4(reference) } : {}) });
    }),
    /** remove(id) — principal; the row stays, marked removed. */
    remove: cmd('staffDocs.remove'),
  };

  // ---- principal analytics (Phase 4): read-only figures of one academic year (src/domain/analytics.js)
  const analytics = {
    /** dashboard({academicYearId?}) → analyticsDashboard(): the principal every section; the accountant the fee section only (the others null). */
    dashboard: op(async ({ academicYearId } = {}) => {
      const p = allow('admin', 'accountant');
      if (p.role === 'admin') await need(['attendance', 'observations']); // the whole register the server sends, not a window
      const d = db();
      return analyticsDashboard(d, { academicYearId: academicYearId || d.school.currentAcademicYearId, today: today(), sections: p.role === 'admin' ? undefined : ['fees'] });
    }),
  };


  // ---- admissions enquiries (slice 'admissions', schema v8): the office only (the principal and the accountant), as RLS (0014).
  const OFFICE = ['admin', 'accountant'];
  const enquiryRow = (d, t) => e => ({ ...e, statusLabel: AM.statusLabel(e.status), sourceLabel: AM.sourceLabel(e.source), programName: byId(d.programs, e.programId)?.name ?? '—',
    studentName: e.studentId ? fullName(byId(d.students, e.studentId)) : null, ageDays: e.enquiredOn ? diffDays(e.enquiredOn, t) : null,
    activity: (e.activity || []).map(a => ({ ...a, byName: fullName(byId(d.staff, a.by)) })) });
  const admissions = {
    statuses: op(() => { allow(...OFFICE); return AM.ENQUIRY_STATUSES; }),
    sources: op(() => { allow(...OFFICE); return AM.ENQUIRY_SOURCES; }),
    activityKinds: op(() => { allow(...OFFICE); return AM.ACTIVITY_KINDS; }),
    /** keepNote() → the "what we keep and for how long" text to read out to an enquirer. */
    keepNote: op(() => { allow(...OFFICE); return AM.KEEP_NOTE; }),
    /** list({status?, programId?, startMonth?}) → enquiries, newest first ('open' = every open status). */
    list: op((q = {}) => {
      allow(...OFFICE); const d = db(), t = today(); const { status, programId, startMonth } = q || {};
      return d.enquiries.filter(e => (!status || (status === 'open' ? AM.OPEN_STATUSES.includes(e.status) : e.status === status))
        && (!programId || e.programId === programId) && (!startMonth || e.startMonth === startMonth))
        .sort((a, b) => (a.enquiredOn < b.enquiredOn ? 1 : a.enquiredOn > b.enquiredOn ? -1 : a.createdAt < b.createdAt ? 1 : -1)).map(enquiryRow(d, t));
    }),
    get: op(id => {
      allow(...OFFICE); const d = db();
      const e = byId(d.enquiries, id);
      if (!e) throw new ApiError('NOT_FOUND', 'Enquiry not found');
      return enquiryRow(d, today())(e);
    }),
    /** waitlist({programId, startMonth?}) → [{position, …enquiry}] by enquiry date. */
    waitlist: op(({ programId, startMonth } = {}) => { allow(...OFFICE); const d = db(), t = today(); return AM.waitlist(d, programId, startMonth || null).map(e => ({ ...enquiryRow(d, t)(e), position: e.position })); }),
    /** seats() → per programme {programId, name, capacity, active, offered, waitlisted, free}. */
    seats: op(() => { allow(...OFFICE); return AM.seats(db()); }),
    /** attention() → {visitsToday, notContacted, total} (home: Needs attention). */
    attention: op(() => { allow(...OFFICE); return AM.enquiryAttention(db(), today()); }),
    /** admitDraft(id) → the fields of people.addStudent filled from the enquiry (the principal adds the rest). */
    admitDraft: op(id => {
      allow('admin'); const e = byId(db().enquiries, id);
      if (!e) throw new ApiError('NOT_FOUND', 'Enquiry not found');
      return { firstName: e.childFirstName, lastName: '', dob: e.childDob || '', program: e.programId, guardian1Name: e.enquirerName, guardian1Relation: e.relationship,
        guardian1Phone: e.phone, guardian1Email: e.email, admissionNo: '' };
    }),
    save: cmd('admissions.save'),
    addActivity: cmd('admissions.addActivity'),
    setStatus: cmd('admissions.setStatus'),
    /**
     * admit(id, childFields) → {student, enquiry}: the existing people.addStudent adds the child and guardian (its own checks),
     * then admissions.markAdmitted links the enquiry and blanks its details. If the link fails, link(id, studentId) retries it.
     */
    admit: op(async (id, fields) => {
      allow('admin');
      const added = await cmd('people.addStudent')(fields || {});
      const enquiry = await cmd('admissions.markAdmitted')(id, added.student.id);
      return { student: added.student, enquiry };
    }),
    link: cmd('admissions.markAdmitted'),
  };

  // ---- inventory (slice 'inventory', schema v8): the principal all; a teacher their programmes' items and the whole school's;
  // the accountant reads; drivers and parents nothing (RLS, 0014).
  const invSee = () => { const p = allow('admin', 'teacher', 'accountant'); return p; };
  const invItems = (d, p) => d.inventoryItems.filter(i => p.role !== 'teacher' || !i.programId || p.programIds.includes(i.programId));
  const invRow = (d, p) => i => ({ ...i, kindLabel: INV.kindLabel(i.kind), conditionLabel: INV.conditionLabel(i.condition), programName: i.programId ? byId(d.programs, i.programId)?.name ?? '—' : 'Whole school',
    lowStock: INV.isLowStock(i), needsRepair: INV.needsRepair(i), canRecord: INV.teacherMayUse(p, i) && i.status === 'active', canEdit: p.role === 'admin' });
  const inventory = {
    kinds: op(() => { invSee(); return INV.ITEM_KINDS; }),
    conditions: op(() => { invSee(); return INV.CONDITIONS; }),
    /** list({filter?:'all'|'low'|'repair', programId?, kind?}) → {rows, counts:{all, low, repair}} (active items, by name). */
    list: op((q = {}) => {
      const p = invSee(); const d = db(); const { filter = 'all', programId, kind } = q || {};
      const all = invItems(d, p).filter(i => i.status === 'active' && (!programId || (programId === 'school' ? !i.programId : i.programId === programId)) && (!kind || i.kind === kind))
        .map(invRow(d, p)).sort((a, b) => a.name.localeCompare(b.name));
      const counts = { all: all.length, low: all.filter(i => i.lowStock).length, repair: all.filter(i => i.needsRepair).length };
      return { rows: filter === 'low' ? all.filter(i => i.lowStock) : filter === 'repair' ? all.filter(i => i.needsRepair) : all, counts };
    }),
    /** item(id) → the item with its movements (newest first). */
    item: op(id => {
      const p = invSee(); const d = db();
      const i = invItems(d, p).find(x => x.id === id);
      if (!i) throw new ApiError('NOT_FOUND', 'Item not found');
      return { ...invRow(d, p)(i), movements: d.inventoryMovements.filter(m => m.itemId === id).map(m => ({ ...m, label: m.kind === 'check' ? INV.MOVEMENT_LABELS.check : INV.MOVEMENT_LABELS[m.reason], conditionLabel: INV.conditionLabel(m.condition),
        byName: fullName(byId(d.staff, m.by)) })).sort((a, b) => (`${a.date} ${a.at}` < `${b.date} ${b.at}` ? 1 : -1)) };
    }),
    /** attention() → {low, repair, total} — principal (home: Needs attention). */
    attention: op(() => {
      allow('admin'); const items = db().inventoryItems;
      const low = items.filter(INV.isLowStock).length, repair = items.filter(INV.needsRepair).length;
      return { low, repair, total: low + repair };
    }),
    saveItem: cmd('inventory.saveItem'),
    retire: cmd('inventory.retire'),
    /** record({itemId, kind:'in'|'out'|'check', reason?, quantity?, condition?, date?, note?}) — the principal or the item's teacher. */
    record: cmd('inventory.record'),
  };

  // ---- Phase 5 (schema v9). Incident reports (slice 'incidents'): reads as RLS (0015): the principal all; a teacher the
  // children of their programmes; a parent their own children's shared reports; the accountant and drivers nothing.
  const sName = (d, id) => (id ? fullName(byId(d.staff, id)) : null);
  const incidentRow = (d, p) => r => {
    const s = byId(d.students, r.studentId);
    return { ...r, studentName: fullName(s), studentFirstName: s?.firstName ?? '', programName: byId(d.programs, r.programId)?.name ?? '', kindLabel: INC.kindLabel(r.kind),
      injuryLabel: INC.injuryLabel(r.injury), recordedByName: sName(d, r.recordedBy), reviewedByName: sName(d, r.reviewedBy), firstAidByName: sName(d, r.firstAidBy),
      witnessNames: (r.witnessIds || []).map(id => sName(d, id)), ackByName: r.ackBy ? fullName(byId(d.guardians, r.ackBy)) : null, state: INC.incidentState(r),
      overdue: INC.awaitingAckTooLong(r, nowISO(clock())), canReview: p.role === 'admin' && !r.reviewedAt, canAck: p.role === 'parent' && Boolean(r.sharedAt) && !r.ackAt };
  };
  const incidentsVisible = (d, p) => (d.incidents || []).filter(r => p.role === 'admin' || (p.role === 'teacher' && p.programIds.includes(byId(d.students, r.studentId)?.programId))
    || (p.role === 'parent' && r.sharedAt && p.studentIds.includes(r.studentId)));
  const incidents = {
    kinds: op(() => { allow('admin', 'teacher', 'parent'); return INC.INCIDENT_KINDS; }),
    injuries: op(() => { allow('admin', 'teacher', 'parent'); return INC.INJURIES; }),
    /** otherChildWarning() → the form's warning never to name another child. */
    otherChildWarning: op(() => { allow('admin', 'teacher'); return INC.OTHER_CHILD_WARNING; }),
    /** list({studentId?, state?}) → reports the viewer may read, newest first. */
    list: op((q = {}) => {
      const p = allow('admin', 'teacher', 'parent'); const d = db(); const { studentId, state } = q || {};
      return incidentsVisible(d, p).filter(r => (!studentId || r.studentId === studentId)).map(incidentRow(d, p)).filter(r => !state || r.state === state)
        .sort((a, b) => (`${a.date} ${a.time} ${a.recordedAt}` < `${b.date} ${b.time} ${b.recordedAt}` ? 1 : -1));
    }),
    get: op(id => {
      const p = allow('admin', 'teacher', 'parent'); const d = db();
      const r = incidentsVisible(d, p).find(x => x.id === id);
      if (!r) throw new ApiError('NOT_FOUND', 'Report not found');
      return incidentRow(d, p)(r);
    }),
    /** attention() → {unreviewed, unacknowledged (shared 24 h or more ago), total} — principal (home). */
    attention: op(() => { allow('admin'); return INC.incidentAttention(db(), nowISO(clock())); }),
    /** awaitingMe() → a parent: shared reports not yet acknowledged (home). */
    awaitingMe: op(() => { const p = allow('parent'); const d = db(); return incidentsVisible(d, p).filter(r => !r.ackAt).map(incidentRow(d, p)); }),
    staffChoices: op(() => { allow('admin', 'teacher'); return sortByName(db().staff.filter(s => s.active !== false)).map(s => ({ id: s.id, name: fullName(s) })); }),
    record: cmd('incidents.record'),
    review: cmd('incidents.review'),
    acknowledge: cmd('incidents.acknowledge'),
  };

  // ---- permission slips and RSVP (slice 'slips'): the principal all; a teacher whole-school requests and their
  // programmes'; a parent the requests that go to their children (RLS, 0015)
  const slipVisible = (d, p) => (d.slips || []).filter(sl => p.role === 'admin' || (p.role === 'teacher' && (!sl.programIds.length || sl.programIds.some(x => p.programIds.includes(x))))
    || (p.role === 'parent' && d.students.some(st => p.studentIds.includes(st.id) && SL.slipTargets(sl, st))));
  const slipHead = (d, t) => sl => ({ ...sl, kindLabel: SL.slipKindLabel(sl.kind), audience: sl.programIds.length ? sl.programIds.map(id => byId(d.programs, id)?.name ?? id).join(', ') : 'Whole school',
    open: SL.isOpen(sl, t), createdByName: sName(d, sl.createdBy) });
  const staffKids = p => (p.role === 'admin' ? null : p.studentIds);
  const slips = {
    kinds: op(() => { allow('admin', 'teacher'); return SL.SLIP_KINDS; }),
    /** list() → staff: requests with their counts (a teacher: their children only); a parent: requests with each child's answer. */
    list: op(() => {
      const p = allow('admin', 'teacher', 'parent'); const d = db(), t = today();
      const rows = slipVisible(d, p).map(slipHead(d, t)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      if (p.role !== 'parent') return rows.map(sl => ({ ...sl, counts: SL.slipTable(d, sl, staffKids(p)).counts, canClose: sl.status === 'open' && (p.role === 'admin' || sl.createdBy === p.staffId) }));
      return rows.map(sl => ({ ...sl, children: d.students.filter(st => p.studentIds.includes(st.id) && st.status === 'active' && SL.slipTargets(sl, st))
        .map(st => ({ studentId: st.id, name: fullName(st), firstName: st.firstName, reply: byId(d.slipReplies || [], SL.replyId(sl.id, st.id)) || null })) }));
    }),
    /** table(id) → {slip, rows, counts}: the per-child table (staff; a teacher their own children). */
    table: op(id => {
      const p = allow('admin', 'teacher'); const d = db();
      const sl = slipVisible(d, p).find(x => x.id === id);
      if (!sl) throw new ApiError('NOT_FOUND', 'Request not found');
      return { slip: slipHead(d, today())(sl), ...SL.slipTable(d, sl, staffKids(p)) };
    }),
    /** awaitingMe() → a parent: open requests with a child not yet answered (home). */
    awaitingMe: op(() => {
      const p = allow('parent'); const d = db(), t = today();
      return slipVisible(d, p).filter(sl => SL.isOpen(sl, t) && d.students.some(st => p.studentIds.includes(st.id) && st.status === 'active' && SL.slipTargets(sl, st)
        && !byId(d.slipReplies || [], SL.replyId(sl.id, st.id)))).map(slipHead(d, t));
    }),
    create: cmd('slips.create'),
    close: cmd('slips.close'),
    /** reply({slipId, studentId, answer:'yes'|'no'} | {slipId, studentId, attending, note?}) — a parent. */
    reply: cmd('slips.reply'),
  };

  // ---- weekly menu (slice 'menu'): staff (not drivers) and parents read; the principal sets it
  const menuWeek = (d, monday, programId) => MN.weekDays(monday).map(date => ({ date, ...(MN.menuFor(d, date, programId) || { weekId: null, meals: null }) }));
  const parentProgs = (d, p) => [...new Set(d.students.filter(s => p.studentIds.includes(s.id) && s.status === 'active').map(s => s.programId))];
  const menu = {
    meals: op(() => { allow('admin', 'teacher', 'accountant', 'parent'); return MN.MEALS; }),
    allergens: op(() => { allow('admin', 'teacher', 'accountant', 'parent'); return MN.ALLERGENS; }),
    /** stored({weekStart, programId?}) → the stored week of exactly that audience (for editing), or null. */
    stored: op(({ weekStart, programId } = {}) => { allow('admin'); return byId(db().menuWeeks || [], MN.menuId(MN.weekStart(weekStart), programId || null)) || null; }),
    /** week({date?, programId?}) → {weekStart, days:[{date, meals}]} as it applies to that programme (its own week, else the school's). */
    week: op(({ date, programId } = {}) => {
      allow('admin', 'teacher', 'accountant', 'parent'); const monday = MN.weekStart(date || today());
      return { weekStart: monday, programId: programId || null, days: menuWeek(db(), monday, programId || null) };
    }),
    /** forParent() → this week and next for each of the parent's children's programmes. */
    forParent: op(() => {
      const p = allow('parent'); const d = db(); const monday = MN.weekStart(today());
      return parentProgs(d, p).map(programId => ({ programId, programName: byId(d.programs, programId)?.name ?? '',
        children: d.students.filter(s => p.studentIds.includes(s.id) && s.status === 'active' && s.programId === programId).map(s => s.firstName),
        weeks: [monday, addDaysISO(monday, 7)].map(m => ({ weekStart: m, days: menuWeek(d, m, programId) })) }));
    }),
    /** todayLunch() → [{programId, programName, lunch:{name, allergens}|null}] for a parent's children's programmes (home). */
    todayLunch: op(() => {
      const p = allow('parent'); const d = db(); const t = today();
      return parentProgs(d, p).map(programId => ({ programId, programName: byId(d.programs, programId)?.name ?? '', lunch: MN.menuFor(d, t, programId)?.meals?.lunch ?? null }));
    }),
    /** item({date, programId, meal}) → the menu item name or null (the diary pre-fills it). */
    item: op(({ date, programId, meal } = {}) => { allow('admin', 'teacher'); return MN.menuFor(db(), date || today(), programId || null)?.meals?.[meal]?.name ?? null; }),
    /** allergyWarnings({date?, programId?}) → children whose allergies mention an allergen of that day's menu — principal and teachers. */
    allergyWarnings: op(({ date, programId } = {}) => {
      const p = allow('admin', 'teacher'); const d = db();
      const kids = d.students.filter(s => s.status === 'active' && (p.role === 'admin' || p.studentIds.includes(s.id)) && (!programId || s.programId === programId));
      return MN.allergyWarnings(d, date || today(), kids).map(w => { const s = byId(d.students, w.studentId);
        return { ...w, name: fullName(s), programName: byId(d.programs, s.programId)?.name ?? '', allergies: s.healthAlerts?.allergies ?? '',
          allergenLabels: w.allergens.map(MN.allergenLabel), mealLabels: w.meals.map(m => MN.MEALS.find(x => x.key === m)?.label ?? m) }; })
        .sort((a, b) => a.name.localeCompare(b.name));
    }),
    saveWeek: cmd('menu.saveWeek'),
  };

  // ---- staff attendance and cover (slice 'staffAttendance'): the principal all; the accountant the monthly counts; every
  // other staff member their own (RLS, 0015). Cover: the principal all; a teacher the rows where they cover or are away.
  const STAFF = ['admin', 'teacher', 'accountant', 'driver'];
  const coverRow = d => c => ({ ...c, programName: byId(d.programs, c.programId)?.name ?? '', coverName: sName(d, c.coverStaffId), absentName: sName(d, c.absentStaffId) });
  const staffAttendance = {
    statuses: op(() => { allow(...STAFF); return SA.STAFF_STATUSES; }),
    /** day({date?}) → {date, working, rows:[{staffId, name, role, status, statusLabel, time, note, fromLeave, onLeave, self, history}]} — principal. */
    day: op(async ({ date } = {}) => {
      allow('admin'); const t = date || today(); await needDates(['staffAttendance'], oneDay(t)); const d = db();
      return { date: t, working: isWorkingDayISO(d, t), rows: sortByName(d.staff.filter(s => s.active !== false)).map(s => { const st = SA.dayStatus(d, s.id, t);
        return { staffId: s.id, name: fullName(s), role: s.role, status: st.status, statusLabel: st.status ? SA.statusLabel(st.status) : 'Not marked', time: st.time, note: st.note,
          fromLeave: Boolean(st.fromLeave), onLeave: Boolean(SA.approvedLeaveOn(d, s.id, t)), self: Boolean(st.row?.self), history: st.row?.history || [] }; }) };
    }),
    /** mine({month?}) → {today:{status, time, canCheckIn}, sheet} — the signed-in staff member's own record. */
    mine: op(async ({ month } = {}) => {
      const p = allow(...STAFF); const t = today();
      await needDates(['staffAttendance'], monthDates(month || t.slice(0, 7)));
      await needDates(['staffAttendance'], oneDay(t));
      const d = db();
      const st = SA.dayStatus(d, p.staffId, t);
      const sheet = SA.monthlySheet(d, month || t.slice(0, 7), t, [p.staffId]);
      return { today: { date: t, status: st.status, statusLabel: st.status ? SA.statusLabel(st.status) : 'Not marked', time: st.time,
        canCheckIn: isWorkingDayISO(d, t) && (!st.row || st.row.self) && !SA.approvedLeaveOn(d, p.staffId, t) }, sheet: { ...sheet, row: sheet.rows[0] || null } };
    }),
    /** monthly({month}) → the monthly sheet: the principal with each day; the accountant counts only. */
    monthly: op(async ({ month } = {}) => {
      const p = allow('admin', 'accountant'); await needDates(['staffAttendance'], monthDates(month || today().slice(0, 7))); const d = db();
      // schema v10: the accountant's counts come from the reduced rows only (date and status; in the real app the snapshot
      // already holds nothing else, staff_attendance_days in 0016), so a note can never reach their screen
      const src = p.role === 'admin' ? d : { ...d, staffAttendance: (d.staffAttendance || []).map(SA.accountantRow) };
      const sh = SA.monthlySheet(src, month || today().slice(0, 7), today());
      return p.role === 'admin' ? sh : { ...sh, rows: sh.rows.map(({ days: _d, ...r }) => r) };
    }),
    mark: cmd('staffAttendance.mark'),
    checkIn: cmd('staffAttendance.checkIn'),
  };
  const cover = {
    /** needed({date?}) → teachers away that day with each programme and its cover — principal. */
    needed: op(async ({ date } = {}) => { allow('admin'); const t = date || today(); await needDates(['staffAttendance'], oneDay(t)); return SA.coverNeeded(db(), t); }),
    /** list({from?}) → active cover from that day on: the principal all, a teacher the rows that name them. */
    list: op(({ from } = {}) => {
      const p = allow('admin', 'teacher'); const d = db(); const f = from || today();
      return (d.coverAssignments || []).filter(c => c.status === 'active' && c.date >= f && (p.role === 'admin' || c.coverStaffId === p.staffId || c.absentStaffId === p.staffId))
        .map(coverRow(d)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.programName.localeCompare(b.programName)));
    }),
    /** teachers() → [{id, name}] active teachers (the cover choices) — principal. */
    teachers: op(() => { allow('admin'); return sortByName(db().staff.filter(s => s.role === 'teacher' && s.active !== false)).map(s => ({ id: s.id, name: fullName(s) })); }),
    assign: cmd('cover.assign'),
    cancel: cmd('cover.cancel'),
  };

  // ---- staff-to-child ratio per programme for a day (Phase 7B, read-only, principal): children from the register, adults from
  // the staff attendance. The owner has set no target, so the numbers are shown without a verdict.
  const ratios = {
    /** today({date?}) → {date, rows:[{programId, name, working, enrolled, present, late, absent, leave, unmarked, attending,
     *  staff:[{staffId, name, status, statusLabel, counted, viaCover}], staffPresent, staffNotMarked, halfDay}]} */
    today: op(async ({ date } = {}) => {
      allow('admin'); const t = date || today(); await needDates(['attendance', 'staffAttendance'], oneDay(t)); const d = db();
      const cover = (d.coverAssignments || []).filter(c => c.status === 'active' && c.date === t);
      const covering = new Set(cover.map(c => c.coverStaffId)); // a teacher covering a room today is counted there only
      const teachers = d.staff.filter(s => s.role === 'teacher' && s.active !== false);
      const rows = d.programs.map(p => {
        const working = isWorkingDayISO(d, t, p.id);
        const kids = d.students.filter(s => s.status === 'active' && s.programId === p.id);
        const c = { present: 0, late: 0, absent: 0, leave: 0, unmarked: 0 };
        for (const k of kids) { const r = (d.attendance || []).find(a => a.date === t && a.studentId === k.id); if (r && r.status in c) c[r.status]++; else c.unmarked++; }
        // only a teacher marked present, late or half day is counted; away (absent, on leave) and "not marked" are not,
        // a named cover teacher included (they are shown in the room they cover)
        const view = (s, viaCover) => { const st = SA.dayStatus(d, s.id, t);
          const counted = ['present', 'halfDay', 'late'].includes(st.status);
          return { staffId: s.id, name: fullName(s), status: st.status, statusLabel: st.status ? SA.statusLabel(st.status) : 'Not marked', counted, viaCover }; };
        const own = teachers.filter(s => (s.programIds || []).includes(p.id) && !covering.has(s.id)).map(s => view(s, false));
        const covers = cover.filter(x => x.programId === p.id).map(x => byId(d.staff, x.coverStaffId)).filter(Boolean).map(s => view(s, true));
        const staff = [...own, ...covers].sort((a, b) => a.name.localeCompare(b.name));
        return { programId: p.id, name: p.name, working, enrolled: kids.length, ...c, attending: c.present + c.late, staff,
          staffPresent: staff.filter(x => x.counted).length, staffNotMarked: staff.filter(x => !x.status).length,
          halfDay: staff.filter(x => x.counted && x.status === 'halfDay').length };
      });
      return { date: t, rows: rows.sort((a, b) => a.name.localeCompare(b.name)) };
    }),
  };

  // ---- contact-detail requests (slice 'contacts', schema v10): a parent their own; the principal all (RLS 0016)
  const filedNewest = (a, b) => (a.filedAt < b.filedAt ? 1 : a.filedAt > b.filedAt ? -1 : 0);
  const contacts = {
    /** mine() → {current:{phone, altPhone, address}, requests:[…]} — the signed-in parent's details and requests, newest first. */
    mine: op(() => {
      const p = allow('parent'); const d = db(); const g = byId(d.guardians, p.guardianId);
      return { current: g ? { phone: g.phone || '', altPhone: g.altPhone || '', address: g.address || '' } : null,
        requests: (d.contactRequests || []).filter(r => r.guardianId === p.guardianId).map(r => CR.contactRequestView(d, r)).sort(filedNewest) };
    }),
    /** list({status?}) → every family's requests with what the school has now beside each field — principal. */
    list: op(({ status } = {}) => {
      allow('admin'); const d = db();
      return (d.contactRequests || []).filter(r => !status || r.status === status).map(r => CR.contactRequestView(d, r, { withCurrent: true })).sort(filedNewest);
    }),
    openCount: op(() => { allow('admin'); return (db().contactRequests || []).filter(r => r.status === 'open').length; }),
    request: cmd('contacts.request'),
    approve: cmd('contacts.approve'),
    decline: cmd('contacts.decline'),
  };

  return { planner, contacts, people, setup, notices, threads, calendar, transport, fees, attendance, diary, care, audit, importHelpers, curriculum, observations, progress, reports, photos, rights, announcement, oversight,
    school, evaluations, signatures, health, ptm, learning, hr, medication, staffDocs, analytics, admissions, inventory,
    incidents, slips, menu, staffAttendance, cover, ratios, helpers: { tripOut, seeInvoice, seePayment, visibleGuardianIds, photoRows } };
}

/**
 * @param {{backend?, sessionBackend?, seedFn?:()=>any, clock?:()=>Date, eventTarget?:EventTarget|null,
 *   persistent?:boolean, persistenceNote?:string|null}} opts
 *   persistent:false = in-memory fallback (browser storage unusable); reported by admin.storageInfo().
 */
export function createApi(opts = {}) {
  const backend = opts.backend || memoryBackend();
  const sessionBackend = opts.sessionBackend || memoryBackend();
  const clock = opts.clock || (() => new Date());
  const listeners = new Set();
  let storage = null;
  let readyPromise = null;

  const emit = (db, info) => { for (const fn of listeners) { try { fn(db, info); } catch (e) { console.error(e); } } };

  async function ensureStorage() {
    if (storage) return storage;
    const seedFn = opts.seedFn || (await import('../seed/seed-data.js')).buildSeed;
    storage = new Storage({ backend, seedFn, clock, persistent: opts.persistent ?? true, persistenceNote: opts.persistenceNote ?? null });
    storage.subscribe(emit);
    if (opts.eventTarget) {
      // key === null means another tab cleared all storage
      opts.eventTarget.addEventListener('storage', e => { if (e.key === DB_KEY || e.key === null) storage.handleExternalChange(); });
    }
    return storage;
  }

  function db() {
    if (!storage || storage.status !== 'ok' || !storage.db) {
      throw new ApiError('STORAGE_CORRUPT', storage?.lastError || 'Data is not loaded; call api.ready() first');
    }
    return storage.db;
  }

  // ---------------- demo account stores (blocks, password, two-step, sign-in activity; every access in try/catch) ----------------
  const store = (be, key) => ({
    read(def) { try { const v = be.getItem(key); return v ? JSON.parse(v) : def; } catch { return def; } },
    write(v) { try { be.setItem(key, JSON.stringify(v)); } catch { /* storage refused: the demo state just does not persist */ } },
    clear() { try { if (be.removeItem) be.removeItem(key); else be.setItem(key, ''); } catch { /* ignore */ } },
  });
  const accountsStore = store(backend, DEMO_KEYS.accounts);         // {blocked:{personaId: isoTime}}
  const passwordStore = store(sessionBackend, DEMO_KEYS.password);   // {personaId: sha256 hex}
  const twoStepStore = store(sessionBackend, DEMO_KEYS.twoStep);     // {personaId: {secret, confirmed, aal2}}
  const activityStore = store(sessionBackend, DEMO_KEYS.activity);   // [{at, userId, aal}] newest last
  const blockedMap = () => accountsStore.read({}).blocked || {};
  const twoStepOf = id => twoStepStore.read({})[id] || null;
  const putTwoStep = (id, v) => { const all = twoStepStore.read({}); if (v) all[id] = v; else delete all[id]; twoStepStore.write(all); };
  const resetDemoStores = () => { for (const st of [accountsStore, passwordStore, twoStepStore, activityStore]) st.clear(); };
  const personDoc = (d, p) => (p.staffId ? byId(d.staff, p.staffId) : byId(d.guardians, p.guardianId));
  const hashPassword = async (personaId, pw) => {
    const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${personaId}\n${pw}`));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  };
  /** The demo's sign-in links, in the shape of the real app's app_users rows (blocked from the demo store). */
  const demoAppUsers = d => { const b = blockedMap(); return buildPersonas(d).map(p => ({ id: p.id, role: p.role, staffId: p.staffId ?? null, guardianId: p.guardianId ?? null, status: b[p.id] ? 'blocked' : 'active' })); };

  // ---------------- session (demo: persona switcher) ----------------
  function readSession() { try { return sessionBackend.getItem(SESSION_KEY); } catch { return null; } }
  const session = {
    personas() { return storage && storage.db ? out(buildPersonas(storage.db)) : []; },
    current() {
      if (!storage || !storage.db) return null;
      const id = readSession();
      return id ? out(buildPersonas(storage.db).find(p => p.id === id) || null) : null;
    },
    set(personaId) {
      const persona = buildPersonas(db()).find(p => p.id === personaId);
      if (!persona) throw new ApiError('NOT_FOUND', `Unknown persona: ${personaId}`);
      if (blockedMap()[personaId]) throw new ApiError('NOT_ALLOWED', `${fullName(personDoc(storage.db, persona))} is blocked in the demo (Administration > Accounts)`);
      sessionBackend.setItem(SESSION_KEY, personaId);
      const log = activityStore.read([]);
      log.push({ at: nowISO(clock()), userId: personaId, aal: twoStepOf(personaId)?.aal2 ? 'aal2' : 'aal1' });
      activityStore.write(log.slice(-200));
      emit(storage.db, storage.info());
    },
    clear() { try { sessionBackend.removeItem ? sessionBackend.removeItem(SESSION_KEY) : sessionBackend.setItem(SESSION_KEY, ''); } catch { /* ignore */ } emit(storage?.db ?? null, storage ? storage.info() : null); },
  };

  function me() {
    const p = session.current();
    if (!p) throw new ApiError('NOT_ALLOWED', 'Choose a persona first');
    return p;
  }
  const ctxNow = p => { const now = clock(); return cmdCtx(p, nowISO(now), todayISO(now)); };

  /** A registry command run locally: authorize + run inside storage.commit (nothing written if either throws). */
  const cmd = name => op((...args) => {
    const c = COMMANDS[name];
    if (!c) throw new ApiError('NOT_FOUND', `Unknown command: ${name}`);
    if (c.serverOnly) throw realAppOnly('This action');
    const p = me();
    db();
    return storage.commit(d => execute(name, d, args, ctxNow(p), p));
  });

  const surface = createSurface({ db, me, clock, cmd, appUsers: () => demoAppUsers(db()) });
  const { people, notices, threads, calendar, transport, fees, attendance, diary, audit, importHelpers, curriculum, observations, progress, reports } = surface;
  const today = () => todayISO(clock());
  // the demo has no server to read a bus's GPS device: no bus GPS line (and no false "no recent position" alarm)
  const gpsLineChecked = transport.gpsLine;
  transport.gpsLine = op(async trip => { await gpsLineChecked(trip); return null; });

  // ---------------- live trip feed (demo: same-browser commits and storage events) ----------------
  /** fn({type:'position', fix}) for each new kept fix; fn({type:'trip', trip}) when status/events change (positions omitted). */
  transport.subscribeTrip = (routeId, fn) => {
    const p = me();
    mustRoute(p, db(), routeId);
    let tripId = null, lastTs = null, lastSig = null;
    const current = d => T.activeTripFor(d, routeId) || d.trips.filter(t => t.routeId === routeId && t.date === today()).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0] || null;
    const view = (d, t) => { const v = tripOutP(d, t, p); delete v.positions; return v; };
    const sigOf = v => JSON.stringify([v.id, v.status, v.endedAt, v.stopEvents, v.childEvents]);
    const prime = () => {
      const d = storage?.db; const t = d && current(d);
      tripId = t ? t.id : null; lastTs = t && t.positions.length ? t.positions.at(-1).ts : null; lastSig = t ? sigOf(view(d, t)) : null;
    };
    prime();
    const check = d => {
      if (!d) return;
      const t = current(d);
      if (!t) return;
      if (t.id !== tripId) { tripId = t.id; lastTs = null; lastSig = null; }
      const v = view(d, t);
      const sig = sigOf(v);
      if (sig !== lastSig) { lastSig = sig; try { fn(out({ type: 'trip', trip: v })); } catch (e) { console.error(e); } }
      for (const fix of t.positions) {
        if (lastTs && fix.ts <= lastTs) continue;
        lastTs = fix.ts;
        try { fn(out({ type: 'position', fix: { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, ts: fix.ts } })); } catch (e) { console.error(e); }
      }
    };
    listeners.add(check);
    return () => listeners.delete(check);
  };

  // ---------------- real-app-only namespaces, demo behaviour ----------------
  // Demo: no server, so no real sign-in. A password is a per-persona SHA-256 in this tab; two-step is real RFC 6238 TOTP against a
  // per-persona secret in this tab ("demo authenticator" shows the live code); a block is a flag the persona switcher honours.
  const stateOf = p => {
    const f = twoStepOf(p.id);
    const enrolled = Boolean(f && f.confirmed), verified = enrolled && Boolean(f.aal2);
    return { enrolled, verified, required: false, factorId: f ? `demo-factor-${p.id}` : null }; // policy: never forced in the demo
  };
  const gateState = p => {
    if (blockedMap()[p.id]) return 'blocked';
    const t = stateOf(p);
    return twoStepRequired({ role: p.role, aal: t.verified ? 'aal2' : 'aal1', enrolled: t.enrolled, policyRequired: t.required }) ? 'two_step_required' : 'demo';
  };
  const privilegedMe = () => { const p = me(); if (!PRIVILEGED_ROLES.includes(p.role)) throw new ApiError('NOT_ALLOWED', 'Two-step sign-in is for the principal and the accountant'); return p; };
  const twoStep = {
    status: op(() => stateOf(privilegedMe())),
    /** enroll() → {factorId, secret, uri}: a fresh secret (shown as text, no QR); an earlier unfinished one is replaced. */
    enroll: op(() => {
      const p = privilegedMe(); db();
      if (stateOf(p).enrolled) throw new ApiError('VALIDATION', 'Two-step sign-in is already set up; turn it off first to set it up again');
      const secret = randomSecret();
      putTwoStep(p.id, { secret, confirmed: false, aal2: false });
      return { factorId: `demo-factor-${p.id}`, secret, uri: otpauthUri({ secret, account: personDoc(db(), p)?.email || p.id, issuer: db().school?.name || 'School app' }) };
    }),
    /** verify(factorId, code) → {verified:true}; the first correct code also completes set-up. */
    verify: op(async (factorId, code) => {
      const p = privilegedMe(); const f = twoStepOf(p.id);
      if (!f || factorId !== `demo-factor-${p.id}`) throw new ApiError('NOT_FOUND', 'Set up an authenticator first');
      if (!(await verifyTotp(f.secret, code, clock().getTime()))) throw new ApiError('VALIDATION', 'That code was not accepted. Codes change every 30 seconds; try the current one.');
      putTwoStep(p.id, { ...f, confirmed: true, aal2: true });
      return { verified: true };
    }),
    disable: op(factorId => {
      const p = privilegedMe();
      if (factorId !== `demo-factor-${p.id}`) throw new ApiError('NOT_FOUND', 'No such authenticator');
      putTwoStep(p.id, null);
    }),
    /** demoCode() → {code, secondsLeft}: what the phone would show (demo only; the real app answers NOT_ALLOWED). */
    demoCode: op(async () => {
      const p = privilegedMe(); const f = twoStepOf(p.id);
      if (!f) throw new ApiError('NOT_FOUND', 'Set up an authenticator first');
      const now = clock().getTime();
      return { code: await totp(f.secret, now), secondsLeft: secondsLeft(now) };
    }),
  };
  const auth = {
    status: op(() => {
      const p = storage && storage.db ? session.current() : null;
      if (!p) return { state: 'demo', email: null };
      return { state: gateState(p), email: personDoc(storage.db, p)?.email ?? null, ...(PRIVILEGED_ROLES.includes(p.role) ? { twoStep: stateOf(p) } : {}) };
    }),
    signInWithOtp: op(() => { throw realAppOnly('Sign-in with an email code'); }),
    verifyOtp: op(() => { throw realAppOnly('Sign-in with an email code'); }),
    /** signInWithPassword(email, password): demo — the persona whose email it is, if a password was set for it in this tab. */
    signInWithPassword: op(async (email, password) => {
      const d = db();
      const p = buildPersonas(d).find(x => String(personDoc(d, x)?.email || '').toLowerCase() === String(email || '').trim().toLowerCase());
      const stored = p ? passwordStore.read({})[p.id] : null;
      if (!stored || stored !== await hashPassword(p.id, String(password ?? ''))) throw new ApiError('VALIDATION', 'The email or password is not right');
      session.set(p.id); // refuses a blocked person
      return { state: gateState(p), email: personDoc(d, p)?.email ?? null };
    }),
    /** requestPasswordReset(email) / verifyRecoveryCode(email, code): an emailed recovery code needs the real mail server. */
    requestPasswordReset: op(() => { throw realAppOnly('Password recovery by emailed code'); }),
    verifyRecoveryCode: op(() => { throw realAppOnly('Password recovery by emailed code'); }),
    /** setPassword(newPassword) — at least 8 characters; the principal never sees or sets anyone else's. */
    setPassword: op(async newPassword => {
      const p = me();
      if (typeof newPassword !== 'string' || newPassword.length < 8) throw new ApiError('VALIDATION', 'Choose a password of at least 8 characters');
      const all = passwordStore.read({});
      all[p.id] = await hashPassword(p.id, newPassword);
      passwordStore.write(all);
    }),
    redeemInvite: op(() => { throw realAppOnly('Linking with an invite code'); }),
    signOut: op(() => { session.clear(); }),
    /** Demo: ends this person's session in this tab (the real app ends every device). */
    signOutEverywhere: op(() => { const p = me(); const f = twoStepOf(p.id); if (f) putTwoStep(p.id, { ...f, aal2: false }); session.clear(); }),
    twoStep,
  };
  const consent = {
    // The demo holds no personal data; live bus tracking is shown, so the demo reports it as given.
    status: op(() => ({ version: CONSENT_VERSION, purposes: { app_account: { given: true, at: null }, push: { given: false, at: null }, bus_live: { given: true, at: null }, photos: { given: true, at: null } }, demo: true })),
    give: op(() => { throw realAppOnly('Recording consent'); }),
    withdraw: op(() => { throw realAppOnly('Withdrawing consent'); }),
  };
  const push = {
    vapidPublicKey: op(() => null),
    subscribe: op(() => { throw realAppOnly('Push notifications'); }),
    unsubscribe: op(() => { throw realAppOnly('Push notifications'); }),
    list: op(() => []),
  };
  Object.assign(fees, {
    createGatewayOrder: op(() => { throw realAppOnly('Online payment (Razorpay)'); }),
    verifyGatewayPayment: op(() => { throw realAppOnly('Online payment (Razorpay)'); }),
    gatewayOrderStatus: op(() => { throw realAppOnly('Online payment (Razorpay)'); }),
    importSettlementCsv: op(() => { throw realAppOnly('Settlement reconciliation'); }),
    settlementReport: op(() => { throw realAppOnly('Settlement reconciliation'); }),
  });

  // Import works in the demo too: batches live in memory only (lost on reload); commit writes local data.
  const batches = new Map();
  const imports = {
    ...importHelpers,
    stage: op(({ kind, mapping, rows } = {}) => {
      const p = allowP(me(), 'admin', 'accountant');
      I.checkMapping(kind, mapping);
      if (!Array.isArray(rows) || !rows.length) throw new ApiError('VALIDATION', 'The file has no data rows');
      const batchId = `imb-demo-${batches.size + 1}`;
      const v = I.validateRows(db(), { kind, mapping, rows }, { today: today(), batchId });
      batches.set(batchId, { id: batchId, kind, mapping: { ...mapping }, rows: structuredClone(rows), status: 'staged', inputRows: rows.length, createdAt: nowISO(clock()), createdBy: p.staffId, result: null });
      return { batchId, counts: v.counts };
    }),
    preview: op(batchId => {
      allowP(me(), 'admin', 'accountant');
      const b = batches.get(batchId);
      if (!b) throw new ApiError('NOT_FOUND', 'Import batch not found');
      const v = I.validateRows(db(), b, { today: today(), batchId });
      return { batchId, kind: b.kind, status: b.status, rows: v.rows, counts: v.counts, guardians: v.guardians, sourceOutstandingPaise: v.sourceOutstandingPaise };
    }),
    commit: op(batchId => {
      const p = allowP(me(), 'admin', 'accountant');
      const b = batches.get(batchId);
      if (!b) throw new ApiError('NOT_FOUND', 'Import batch not found');
      if (b.status !== 'staged') throw new ApiError('VALIDATION', `This import was already ${b.status}`);
      const r = storage.commit(d => I.applyRows(d, b, batchId, ctxNow(p)));
      Object.assign(b, { status: 'committed', result: { ...r, rows: undefined } });
      return r;
    }),
    batches: op(() => { allowP(me(), 'admin', 'accountant'); return [...batches.values()].map(({ rows, ...b }) => b); }),
  };

  const reminders = {
    /** Demo: the reminders the daily job WOULD send today for visible invoices (sentOn null = not sent; no job runs in the demo). */
    list: op(() => {
      const p = allowP(me(), 'admin', 'accountant', 'parent');
      return remindersDue(db(), today()).filter(r => STAFF_SEES_ALL.includes(p.role) || p.studentIds.includes(r.studentId))
        .map(r => ({ invoiceId: r.invoiceId, kind: r.kind, sentOn: null, text: r.text }));
    }),
  };

  // ---------------- photos (demo): bytes in IndexedDB (a teacher's own file) or an SVG illustration (seed rows) ----------------
  const demoPhotos = opts.photos || createDemoPhotos();
  const raw = fn => async (...args) => { try { return await fn(...args); } catch (e) { throw toApiError(e); } }; // no structured clone: Blobs pass through
  const photos = {
    ...surface.photos,
    /** register({observationId, soloConfirmed:true}) → {photo, path, upload:null} */
    register: cmd('photos.register'),
    /** upload(blob, grant) — demo: keep the prepared blob in IndexedDB under the photo id (grant = register's result, plus width/height of the blob). */
    upload: raw(async (blob, grant = {}) => {
      me(); db();
      const id = grant.photo?.id;
      if (!id) throw new ApiError('VALIDATION', 'No upload grant');
      if (!(blob instanceof Blob)) throw new ApiError('VALIDATION', 'Nothing to upload');
      await demoPhotos.put(id, { blob, width: Number.isInteger(grant.width) ? grant.width : null, height: Number.isInteger(grant.height) ? grant.height : null });
    }),
    /** complete(photoId) → {photo}; a refused file is recorded as rejected and then reported, as the server does (422). */
    complete: raw(async photoId => {
      const p = me(); db();
      const rec = await demoPhotos.get(photoId);
      const objectInfo = rec ? { mime: rec.blob.type, bytes: rec.blob.size, width: rec.width, height: rec.height, hasExif: false, hasXmp: false } : { missing: true };
      const r = out(storage.commit(d => execute('photos.complete', d, [photoId], { ...ctxNow(p), objectInfo }, p)));
      if (r.failure) { await demoPhotos.remove(photoId); throw new ApiError(r.failure.code, r.failure.message); }
      return r;
    }),
    /** remove(photoId, reason?) → deleting, then (demo) the bytes are dropped and the row finishes as deleted. */
    remove: raw(async (photoId, reason) => {
      const r = await cmd('photos.remove')(photoId, reason);
      await demoPhotos.remove(photoId);
      const sys = systemPersona('demo');
      storage.commit(d => execute('photos.finishDelete', d, [{ photoIds: [photoId] }], systemCtx(), sys));
      return r;
    }),
    /** blob(photoId) → Blob of a ready photo this persona may see. Show it with URL.createObjectURL only. */
    blob: raw(async photoId => {
      const p = me(); const d = db();
      const ph = (d.photos || []).find(x => x.id === photoId);
      if (!ph) throw new ApiError('NOT_FOUND', 'Photo not found');
      const o = (d.observations || []).find(x => x.id === ph.observationId);
      if (!learnerVisible(p, ph.studentId) || (p.role === 'parent' && !(o && o.sharedAt))) throw new ApiError('NOT_ALLOWED', 'Not visible to you');
      if (ph.status !== 'ready') throw new ApiError('NOT_FOUND', 'Photo not available');
      if (!photoConsentFor(d, ph.studentId)) throw new ApiError('NOT_ALLOWED', 'Photo consent does not hold for this child');
      if (ph.demo && ph.demo.illustration) {
        const svg = (await import('../seed/illustrations.js')).illustrationSvg(ph.demo.illustration);
        if (svg) return new Blob([svg], { type: 'image/svg+xml' });
      }
      const rec = await demoPhotos.get(photoId);
      if (!rec) throw new ApiError('NOT_FOUND', 'This photo is not stored in this browser (demo photos live in the browser that took them)');
      return rec.blob;
    }),
    /** Where the demo keeps photo bytes, for Settings. */
    storageInfo: raw(() => demoPhotos.info()),
  };

  // ---------------- signatures (demo): bytes in IndexedDB beside the demo photos, or a drawn SVG (seed rows) ----------------
  const demoSignatureBlob = async x => {
    if (x.demo && x.demo.svg) {
      const svg = (await import('../seed/signatures.js')).signatureSvg(x.demo.svg);
      if (svg) return new Blob([svg], { type: 'image/svg+xml' });
    }
    const rec = await demoPhotos.get(x.id);
    return rec ? (rec.blob || rec) : null;
  };
  const sysCommit = (name, args) => { const sys = systemPersona('demo'); return storage.commit(d => execute(name, d, args, systemCtx(), sys)); };
  const signatures = {
    ...surface.signatures,
    /** upload(owner, blob) → {signature, replaced}: a PNG or JPEG (no camera/location data), at most 200 KB and 2000 px. owner {kind:'staff', staffId} | {kind:'director'}. */
    upload: raw(async (owner, blob) => {
      const p = me(); db();
      const info = await inspectUpload(blob);
      const problem = fileProblem(info, { mimes: SIGNATURE_MIMES, maxBytes: SIGNATURE_MAX_BYTES, maxEdge: SIGNATURE_MAX_EDGE });
      if (problem) throw new ApiError('VALIDATION', `This signature cannot be used: ${problem}`);
      const fileInfo = { path: `demo/${Date.now().toString(36)}`, mime: info.mime, bytes: info.bytes, sha256: null, width: info.width ?? null, height: info.height ?? null };
      const r = out(storage.commit(d => execute('signatures.upload', d, [{ owner }], { ...ctxNow(p), fileInfo }, p)));
      await demoPhotos.put(r.signature.id, { blob, width: null, height: null });
      if (r.replaced) { await demoPhotos.remove(r.replaced); sysCommit('signatures.finishDelete', [{ signatureIds: [r.replaced] }]); }
      return r;
    }),
    /** blob(signatureId) → Blob of a current signature, for the principal or its owner. Show it with URL.createObjectURL only. */
    blob: raw(async signatureId => {
      const p = me(); const d = db();
      const x = (d.signatures || []).find(y => y.id === signatureId && y.status === 'ready');
      if (!x) throw new ApiError('NOT_FOUND', 'Signature not found');
      if (!(p.role === 'admin' || (p.role === 'teacher' && x.ownerKind === 'staff' && x.staffId === p.staffId))) throw new ApiError('NOT_ALLOWED', 'Not your signature');
      const b = await demoSignatureBlob(x);
      if (!b) throw new ApiError('NOT_FOUND', 'This signature is not stored in this browser (demo images live in the browser that added them)');
      return b;
    }),
    /** remove(owner) → {removed}: the image is deleted at once. */
    remove: raw(async owner => {
      const r = await surface.signatures.remove({ owner });
      await demoPhotos.remove(r.removed);
      sysCommit('signatures.finishDelete', [{ signatureIds: [r.removed] }]);
      return r;
    }),
  };
  const demoNoticeFile = async f => {
    if (f.demo && f.demo.illustration) {
      const svg = (await import('../seed/illustrations.js')).illustrationSvg(f.demo.illustration);
      if (svg) return new Blob([svg], { type: 'image/svg+xml' });
    }
    const rec = await demoPhotos.get(f.id);
    return rec ? (rec.blob || rec) : null;
  };
  const discardFileCmd = notices.discardFile;
  Object.assign(notices, {
    /** sendDue() → {count}: the demo's stand-in for cron-trips — every scheduled notice whose time has come goes out once (on load and on the notices screen). */
    sendDue: op(() => {
      const d = db(); const nowMs = clock().getTime();
      if (!d.notices.some(n => M.isScheduledDraft(n) && !n.cancelledAt && tsToMs(n.sendAt) <= nowMs)) return { count: 0 };
      return { count: sysCommit('notices.sendDue', []).count };
    }),
    /** uploadFile(blob, name) → {id, name, mime, bytes, status:'staged', …}: a PDF/JPEG/PNG ≤ 2 MB kept for you until a notice uses it (notices.send / correct attachmentIds). */
    uploadFile: raw(async (blob, name) => {
      const p = me(); db();
      const info = await inspectUpload(blob);
      const problem = fileProblem(info, { mimes: NOTICE_FILE_MIMES, maxBytes: NOTICE_FILE_MAX_BYTES });
      if (problem) throw new ApiError('VALIDATION', `This file cannot be attached: ${problem}`);
      const fileInfo = { path: `demo/${Date.now().toString(36)}`, mime: info.mime, bytes: info.bytes, sha256: null, width: info.width ?? null, height: info.height ?? null };
      const f = out(storage.commit(d => execute('notices.uploadFile', d, [{ name }], { ...ctxNow(p), fileInfo }, p)));
      await demoPhotos.put(f.id, { blob, width: null, height: null });
      return f;
    }),
    /** fileBlob(fileId) → Blob of an attachment you may read (parents: not once the notice is withdrawn). */
    fileBlob: raw(async fileId => {
      const p = me(); const d = db();
      const f = (d.noticeFiles || []).find(x => x.id === fileId && x.status !== 'removed');
      if (!f) throw new ApiError('NOT_FOUND', 'File not found');
      const n = f.noticeId ? (d.notices || []).find(x => x.id === f.noticeId) : null;
      const ok = f.status === 'staged' ? (p.role === 'admin' || f.uploadedBy === p.staffId)
        : STAFF_SEES_ALL.includes(p.role) || (p.role === 'teacher' && (await notices.list()).some(x => x.id === f.noticeId))
          || (p.role === 'parent' && (d.noticeReceipts || []).some(r => r.noticeId === f.noticeId && r.guardianId === p.guardianId));
      if (!ok) throw new ApiError('NOT_ALLOWED', 'Not visible to you');
      if (p.role === 'parent' && n && n.withdrawnAt) throw new ApiError('NOT_FOUND', 'This notice was withdrawn');
      const b = await demoNoticeFile(f);
      if (!b) throw new ApiError('NOT_FOUND', 'This file is not stored in this browser (demo files live in the browser that added them)');
      return b;
    }),
    discardFile: raw(async fileId => {
      const r = await discardFileCmd(fileId);
      await demoPhotos.remove(fileId);
      sysCommit('notices.finishFileDelete', [{ fileIds: [fileId] }]);
      return r;
    }),
  });

  const evaluations = {
    ...surface.evaluations,
    /**
     * printData(id) → everything the print page lays out: {evaluation, school:{name, directorName, footer}, header, sections,
     * footnote, attendance, remarks, draft, signers:[{role, staffId, name, blob:Blob|null}]}. Parents: published reports only.
     */
    printData: raw(async id => {
      const p = me(); const d = db();
      const view = toApiErrorSync(() => EV.evaluationPrintView(d, p, id));
      const signers = [];
      for (const x of view.signers) {
        const sig = currentSignature(d, x.role === 'director' ? { kind: 'director' } : { kind: 'staff', staffId: x.staffId });
        signers.push({ ...x, blob: sig ? await demoSignatureBlob(sig) : null });
      }
      return { ...structuredClone(view), signers };
    }),
  };

  // ---------------- admin ----------------
  const broken = () => !storage || storage.status !== 'ok';
  const systemCtx = () => { const now = clock(); return { actor: { role: 'system', id: 'system' }, now: nowISO(now), today: todayISO(now) }; };
  const adminCtx = () => {
    if (broken()) return systemCtx();
    const p = session.current();
    if (!p || p.role !== 'admin') throw new ApiError('NOT_ALLOWED', 'Only the principal can do this');
    return ctxNow(p);
  };
  // The account desk, demo edition: the SAME registry commands run (self / last-principal / email-collision rules and audit rows included),
  // against sign-in links built from the demo account store; the outcome is then written back to that store, never to the Db.
  const runAccountCmd = (name, args) => {
    const p = allowP(me(), 'admin');
    let after = null;
    const r = storage.commit(d => {
      d.appUsers = demoAppUsers(d);
      try { return execute(name, d, args, ctxNow(p), p); } finally { after = d.appUsers; delete d.appUsers; }
    });
    const b = blockedMap();
    for (const u of after) { if (u.status === 'blocked') b[u.id] ||= nowISO(clock()); else delete b[u.id]; }
    accountsStore.write({ blocked: b });
    return r;
  };
  const noteAccountAction = (p, userId, action, detail) => storage.commit(d => execute('admin.noteAccountAction', d, [{ userId, action, outcome: 'ok', detail, by: p.staffId }], ctxNow(systemPersona('demo')), systemPersona('demo')));
  const accounts = {
    /** list() → one row per person (staff and guardians) with the demo's sign-in state; userId is the persona id. */
    list: op(() => {
      allowP(me(), 'admin'); const d = db(); const b = blockedMap(); const log = activityStore.read([]);
      return buildPersonas(d).map(p => {
        const person = personDoc(d, p);
        const last = log.filter(x => x.userId === p.id).at(-1);
        return {
          userId: p.id, personKind: p.staffId ? 'staff' : 'guardian', personId: p.staffId || p.guardianId, name: fullName(person), role: p.role,
          email: person?.email ?? null, status: b[p.id] ? 'blocked' : 'active', lastSignInAt: last ? last.at : null, confirmedAt: null,
          twoStep: twoStepOf(p.id)?.confirmed ? 'verified' : 'none', bannedUntil: null,
        };
      });
    }),
    block: op(userId => { runAccountCmd('admin.blockUser', [userId]); return { userId, status: 'blocked' }; }),
    unblock: op(userId => { runAccountCmd('admin.unblockUser', [userId]); return { userId, status: 'active' }; }),
    /** signOutEverywhere(userId) → demo: ends that person's two-step session and, if it is the current persona, this tab's session. */
    signOutEverywhere: op(userId => {
      const p = allowP(me(), 'admin');
      if (!buildPersonas(db()).some(x => x.id === userId)) throw new ApiError('NOT_FOUND', 'Account not found');
      const f = twoStepOf(userId); if (f) putTwoStep(userId, { ...f, aal2: false });
      const current = readSession() === userId;
      noteAccountAction(p, userId, 'signOutEverywhere', 'demo: this tab only');
      if (current) session.clear();
      return { userId, sessionsEnded: current ? 1 : 0 };
    }),
    changeEmail: op((userId, email) => { const r = runAccountCmd('admin.changeSignInEmail', [{ userId, email }]); return { userId, email: r.email }; }),
    resendInvite: op(() => { throw realAppOnly('Sending an invite'); }),
    resetTwoStep: op(userId => {
      const p = allowP(me(), 'admin');
      if (!buildPersonas(db()).some(x => x.id === userId)) throw new ApiError('NOT_FOUND', 'Account not found');
      const had = Boolean(twoStepOf(userId));
      putTwoStep(userId, null);
      noteAccountAction(p, userId, 'resetTwoStep', had ? 'factors=1' : 'factors=0');
      return { userId, factorsRemoved: had ? 1 : 0 };
    }),
    twoStepPolicy: op(() => {
      allowP(me(), 'admin'); const d = db();
      return { required: false, privileged: buildPersonas(d).filter(p => PRIVILEGED_ROLES.includes(p.role)).map(p => ({ userId: p.id, name: fullName(personDoc(d, p)), role: p.role, enrolled: Boolean(twoStepOf(p.id)?.confirmed) })) };
    }),
    setTwoStepPolicy: op(() => { throw realAppOnly('Requiring two-step sign-in'); }),
  };
  /** signInActivity({limit=200}) → [{at, userId, name, role, aal}] newest first; demo: the persona switches made in this tab. */
  surface.oversight.signInActivity = op(({ limit = 200 } = {}) => {
    allowP(me(), 'admin'); const d = db(); const ps = new Map(buildPersonas(d).map(p => [p.id, p]));
    return activityStore.read([]).filter(x => ps.has(x.userId)).reverse().slice(0, Math.max(1, Math.min(Number(limit) || 200, 200)))
      .map(x => ({ at: x.at, userId: x.userId, name: fullName(personDoc(d, ps.get(x.userId))), role: ps.get(x.userId).role, aal: x.aal }));
  });

  const admin = {
    accounts, announcement: surface.announcement,
    resetToSeed: op(async () => {
      await ensureStorage();
      const ctx = adminCtx();
      storage.resetToSeed(ctx);
      resetDemoStores();
      try { await demoPhotos.clear(); } catch { /* the seed's photos are drawn, not stored; nothing else to clear */ }
      readyPromise = Promise.resolve();
    }),
    exportJson: op(() => {
      if (!storage) throw new ApiError('STORAGE_CORRUPT', 'Data is not loaded');
      allowP(me(), 'admin');
      return storage.exportJson();
    }),
    importJson: op(async text => {
      await ensureStorage();
      const ctx = adminCtx();
      const r = storage.importJson(text, ctx);
      readyPromise = Promise.resolve();
      return r;
    }),
    storageInfo: op(() => (storage ? storage.info() : { bytesUsed: 0, approxQuotaBytes: 0, status: 'empty', unsaved: false, writeFailed: false, persistent: opts.persistent ?? true, persistenceNote: opts.persistenceNote ?? null, corruptKey: null, lastError: null, rev: null })),
    validate: op(() => { me(); return validateDb(db()); }),
    inviteCode: op(() => { throw realAppOnly('Invite codes'); }),
    invites: op(() => { allowP(me(), 'admin', 'accountant'); return []; }),
    revokeUser: op(() => { throw realAppOnly('Revoking a sign-in'); }),
    /** The guardian's own data as JSON (DPDP access request). */
    dataExport: op(guardianId => {
      const p = allowP(me(), 'admin', 'parent');
      if (p.role === 'parent' && guardianId !== p.guardianId) throw new ApiError('NOT_ALLOWED', 'You can download only your own data');
      return JSON.stringify(guardianExport(db(), guardianId, { full: p.role === 'admin', photoOk: sid => photoConsentFor(db(), sid) }), null, 2);
    }),
    erasureRequests: op(() => { allowP(me(), 'admin'); return []; }),
    revokeInvite: op(() => { throw realAppOnly('Invite codes'); }),
    users: op(() => { allowP(me(), 'admin'); return []; }),
    /**
     * Erasure, demo edition: the SAME registry commands as the server (people.anonymiseGuardian, then people.finishErasure).
     * The demo has no sign-ins or gateway copies to clean up, so the clean-up finishes at once. Erasure requests are a
     * server-side table, so a transient list carries them through the two commands and is dropped before saving.
     */
    anonymiseGuardian: op(guardianId => {
      const p = me();
      db();
      return storage.commit(d => {
        d.erasureRequests = [];
        try {
          const r = execute('people.anonymiseGuardian', d, [guardianId], ctxNow(p), p);
          const sys = systemPersona('demo');
          execute('people.finishErasure', d, [guardianId, { errors: [] }], ctxNow(sys), sys);
          return { ...r, server: { errors: [] } };
        } finally { delete d.erasureRequests; }
      });
    }),
    setStaffRole: op(() => { throw realAppOnly('Changing a staff role'); }),
    /** setRetention({photosMonthsAfterLeaving, diaryMonthsAfterLeaving, …}) — whole months, or null = not decided. */
    setRetention: cmd('admin.setRetention'),
    /** What retention would remove today: {asOf, leftWithoutDate:[studentId], categories:{photos:{months, students, due}, …}}. */
    retentionPreview: op(() => {
      allowP(me(), 'admin');
      const plan = retentionPlan(db(), today());
      return { asOf: plan.asOf, leftWithoutDate: plan.leftWithoutDate, categories: Object.fromEntries(Object.entries(plan.categories).map(([k, c]) => [k, { months: c.months, students: c.students.length, due: c.due }])),
        enquiries: { due: plan.enquiries.due } };
    }),
  };

  return {
    mode: 'demo',
    ready() {
      if (!readyPromise) {
        readyPromise = (async () => {
          await ensureStorage();
          const r = storage.load();
          if (r.status === 'corrupt' || r.status === 'unsupportedVersion') {
            throw new ApiError('STORAGE_CORRUPT', r.error, { corruptKey: r.corruptKey, status: r.status });
          }
          // scheduled notices whose time came while the demo was closed go out now (the real app's cron-trips does this)
          try { await notices.sendDue(); } catch (e) { console.error(e); }
        })();
        readyPromise.catch(() => {});
      }
      return readyPromise;
    },
    /** fn(db, info) after every commit and cross-tab change; info.status !== 'ok' (db null) → show recovery. */
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getDb() { return storage ? storage.db : null; },
    /** Real app: refetch the server snapshot. Demo: nothing to fetch. */
    refresh: op(() => undefined),
    /** Real app: the offline register queue (remote.js). Demo: writes are local and never offline, so always empty. */
    sync: {
      pending: op(() => []), failed: op(() => []), discard: op(() => false), unsent: op(() => 0),
      sendNow: op(() => ({ sent: 0, refused: 0, waiting: 0, droppedOtherUser: 0 })),
    },
    session, people, setup: surface.setup, notices, threads, calendar, transport, fees, attendance, diary, care: surface.care, audit, admin,
    curriculum, observations, progress, reports, photos, rights: surface.rights, oversight: surface.oversight,
    auth, consent, push, import: imports, reminders, school: surface.school, evaluations, signatures, health: surface.health, ptm: surface.ptm, learning: surface.learning, hr: surface.hr,
    medication: surface.medication, staffDocs: surface.staffDocs, analytics: surface.analytics, admissions: surface.admissions, inventory: surface.inventory,
    incidents: surface.incidents, slips: surface.slips, menu: surface.menu, staffAttendance: surface.staffAttendance, cover: surface.cover, contacts: surface.contacts, ratios: surface.ratios,
    planner: surface.planner,
    /** test hook */
    _storage: () => storage,
  };
}

/**
 * Choose the browser store. Probes by READING only, so a full store (writes refused) is still used and
 * its data still loads. If the store cannot be accessed at all, falls back to memory and says why.
 * @returns {{backend, persistent:boolean, reason:string|null}}
 */
export function pickBackend(win, name) {
  if (!win) return { backend: memoryBackend(), persistent: false, reason: 'no browser window' };
  try {
    const s = win[name];
    if (!s) return { backend: memoryBackend(), persistent: false, reason: `${name} is not available in this browser` };
    s.getItem('__montessori_probe__');
    return { backend: s, persistent: true, reason: null };
  } catch (e) {
    return { backend: memoryBackend(), persistent: false, reason: `${name} is blocked (${e.name || 'Error'}: ${e.message}); changes will be lost on reload` };
  }
}

function createDemoApi() {
  const hasWindow = typeof window !== 'undefined'; // Node (tests) never touches Node's experimental Web Storage
  const local = hasWindow ? pickBackend(window, 'localStorage') : { backend: memoryBackend(), persistent: false, reason: 'not running in a browser' };
  const sess = hasWindow ? pickBackend(window, 'sessionStorage') : { backend: memoryBackend() };
  return createApi({
    backend: local.backend,
    sessionBackend: sess.backend,
    persistent: local.persistent,
    persistenceNote: local.reason,
    eventTarget: hasWindow ? window : null,
  });
}

// Mode is bound to the entry HTML: only app/index.html defines __APP_CONFIG__ (before this module loads).
// The demo never loads remote.js or supabase-js; the real app never loads the seed.
const APP_CONFIG = globalThis.__APP_CONFIG__;
export const api = APP_CONFIG
  ? await (await import('./remote.js')).createRemoteApi(APP_CONFIG, { createSurface, ApiError, toApiError, op, inspectUpload })
  : createDemoApi();
