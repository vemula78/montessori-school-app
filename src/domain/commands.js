// The single registry of write commands and their authorization.
// The demo api (src/api/index.js) runs a command as storage.commit(d => { authorize; run }); the
// `command` Edge Function runs the SAME entry server-side: load the slice → authorize → run → persist
// with an optimistic revision check. Authorization is therefore written once and enforced on the server.
//
// Entry shape:
//   slice      which revision-guarded slice the command writes ('ledger'|'messaging'|'calendar'|'transport'|
//              'classroom'|'people'|'account'|'settlement'|'export'|'erasure'|'learning'|'retention'|'rights'|'care'|'setup'|'hr'|
//              'evaluations'|'signatures'|'health'|'medication'|'staffDocs'|'admissions'|'inventory'|'incidents'|'slips'|'menu'|
//              'staffAttendance'|'contacts'); the server
//              loads that slice's collections.
//   authorize(p, db, args)   throws DomainError NOT_ALLOWED / NOT_FOUND; p = persona (see personaFor)
//   run(db, args, ctx, p)    mutates db and returns the api result (same shape in both modes)
//   load(args)               optional hints for the server loader (e.g. {tripId})
//   serverOnly               true → the demo api refuses it (needs tables that only exist server-side)
//   readOnly                 true → the server runs it but never persists (e.g. import.preview)
//   allowUnlinked            true → may run for a signed-in user without an app_users link
//   demoOnly                 true → the demo runs it; the server refuses it (e.g. the mock payment: no money moves)
//   functionOnly             'admin-accounts' → only that Edge Function runs it (it pairs the change with the auth server:
//                            ban, email, session kill); 'cron-daily' → only the scheduled job (bus GPS positions);
//                            POST /command refuses it
//   beforeConsent            true → a parent may run it before giving app_account consent (consent itself, data access);
//                            every other parent command only sees children with current app_account consent
//   storedResult(result)     what the server keeps for a replay of this request id (default: the result itself)
// args is always the positional argument array of the api method.

import { fail, newId } from './ids.js';
import { byId, fullName, activeStudents, childrenOf } from './people.js';
import * as M from './messaging.js';
import * as C from './calendar.js';
import * as H from './holiday-csv.js';
import * as T from './transport.js';
import * as F from './fees.js';
import * as A from './attendance.js';
import * as D from './diary.js';
import * as G from './gateway.js';
import * as I from './import-people.js';
import { appendAudit } from './audit.js';
import { tsToMs } from './dates.js';
import { guardianExport } from './export.js';
import * as O from './observations.js';
import * as P from './photos.js';
import * as PG from './progress.js';
import * as RP from './reports.js';
import * as RT from './retention.js';
import * as CU from './presentations.js';
import { previewCurriculumCsv } from './curriculum.js';
import { isISODate, compareISO } from './dates.js';
import * as AD from './admin.js';
import * as CA from './care.js';
import * as SU from './setup.js';
import * as SI from './staff-import.js';
import * as EV from './evaluations.js';
import * as SG from './signatures.js';
import * as SC from './school.js';
import * as HL from './health.js';
import * as NF from './notice-files.js';
import * as UP from './upi.js';
import * as PT from './ptm.js';
import * as HR from './hr.js';
import * as MD from './medication.js';
import * as SD from './staff-docs.js';
import * as AM from './admissions.js';
import * as INV from './inventory.js';
import * as INC from './incidents.js';
import * as SL from './slips.js';
import * as MN from './menu.js';
import * as SA from './staff-attendance.js';
import * as CR from './contact-requests.js';
import * as PL from './planner.js';
import { nowHHMM } from './dates.js';

export const ROLE_LABEL = { admin: 'Principal', teacher: 'Teacher', accountant: 'Accountant', driver: 'Driver', parent: 'Parent' };
export const STAFF_SEES_ALL = ['admin', 'accountant'];
export const STAFF_ROLES = ['admin', 'teacher', 'accountant', 'driver'];
export const CONSENT_PURPOSES = ['app_account', 'push', 'bus_live', 'photos'];
// v2 (Phase 3): the photos purpose and the retention section of the notice. v3 (wave 2): absences and pick-up, health
// alerts, progress reports and signatures, UPI reports, meeting bookings, notice files, the service providers, the sign-in
// log and the school's privacy contact. v4 (batch 2): medicines authorised at school and the doses given. v5 (Phase 5): incident and
// accident reports and permission slips / RSVP answers. v6 (Phase 7A): pick-up changes a family sends for one day. Must equal PRIVACY_VERSION (src/ui/privacy.js) and app.consent_version() (latest
// migration defining it; that migration also refreshes photo_consent_flags).
export const CONSENT_VERSION = 'v6';
export const MAX_INVITE_FAILURES = 5; // wrong dates of birth per invite code, across all accounts
export const ERASED_MESSAGE = '[message erased at the guardian\'s request]';

// ---------------------------------------------------------------- personas

function staffPersona(db, s) {
  if (s.active === false) return null; // taken off the staff (setup.setStaffActive): no persona, so no command runs as them
  const allPrograms = db.programs.map(p => p.id);
  const allStudents = activeStudents(db).map(x => x.id);
  const progName = id => byId(db.programs, id)?.name ?? id;
  const base = { id: `persona-${s.id}`, role: s.role, staffId: s.id, label: `${ROLE_LABEL[s.role] || s.role} — ${fullName(s)}` };
  if (s.role === 'admin' || s.role === 'accountant') return { ...base, studentIds: allStudents, programIds: allPrograms };
  if (s.role === 'teacher') {
    const programIds = [...(s.programIds || [])];
    return { ...base, label: `${base.label} (${programIds.map(progName).join(', ')})`, programIds, studentIds: activeStudents(db).filter(x => programIds.includes(x.programId)).map(x => x.id) };
  }
  if (s.role === 'driver') {
    const routeIds = db.routes.filter(r => r.active !== false && (r.driverId === s.id || r.attendantId === s.id)).map(r => r.id);
    return { ...base, routeIds, programIds: [], studentIds: activeStudents(db).filter(x => routeIds.includes(x.routeId)).map(x => x.id) };
  }
  return null;
}

function guardianPersona(db, g) {
  // Withdrawn children stay visible to their guardian (read-only): fees, receipts, diary history.
  const kids = childrenOf(db, g.id);
  return {
    id: `persona-${g.id}`, role: 'parent', guardianId: g.id,
    label: `Parent — ${fullName(g)} (${kids.map(k => (k.status === 'active' ? k.firstName : `${k.firstName}, left`)).join('; ') || 'no children'})`,
    studentIds: kids.map(k => k.id), activeStudentIds: kids.filter(k => k.status === 'active').map(k => k.id),
    programIds: [...new Set(kids.map(k => k.programId))],
  };
}

/** Personas are derived from the data: one per staff member and one per guardian (demo persona switcher). */
export function buildPersonas(db) {
  const list = [];
  for (const s of db.staff) { const p = staffPersona(db, s); if (p) list.push(p); }
  for (const g of db.guardians) list.push(guardianPersona(db, g));
  const order = { admin: 0, teacher: 1, accountant: 2, driver: 3, parent: 4 };
  return list.sort((a, b) => order[a.role] - order[b.role] || a.label.localeCompare(b.label));
}

/**
 * The persona of one signed-in user, from their app_users link (server side; role is never taken from
 * JWT claims). Returns null when the link points at nothing.
 * @param {{role:string, staffId?:string|null, guardianId?:string|null}} link
 */
export function personaFor(db, link) {
  if (!link) return null;
  if (link.role === 'parent') {
    const g = byId(db.guardians, link.guardianId);
    return g ? guardianPersona(db, g) : null;
  }
  const s = byId(db.staff, link.staffId);
  if (!s || s.role !== link.role) return null;
  return staffPersona(db, s);
}

export const ctxFor = (p, now, today) => ({ actor: { role: p.role, id: p.staffId || p.guardianId }, now, today });
/** The persona of a server job (cron, the command function's follow-up steps; the demo api for photos.finishDelete). */
export const systemPersona = (label = 'system') => ({ id: `system-${label}`, role: 'system', staffId: null, guardianId: null, studentIds: [], programIds: [], routeIds: [] });

// ---------------------------------------------------------------- authorization helpers

const deny = msg => fail('NOT_ALLOWED', msg);
export function allow(p, ...roles) {
  if (!p) deny('Choose a persona first');
  if (!roles.includes(p.role)) deny(`Not available to ${ROLE_LABEL[p.role] || p.role}`);
  return p;
}
export const sees = (p, studentId) => STAFF_SEES_ALL.includes(p.role) || p.studentIds.includes(studentId);
const diaryEntryOf = (db, id) => byId(db.diaryEntries, id) || fail('NOT_FOUND', 'Diary entry not found');
export function mustSee(p, db, studentId) {
  if (!byId(db.students, studentId)) fail('NOT_FOUND', 'Student not found');
  if (!sees(p, studentId)) deny('Not your student');
}
export function canManageNotice(p, db, noticeId) {
  const n = byId(db.notices, noticeId);
  if (!n) fail('NOT_FOUND', 'Notice not found');
  if (p.role === 'admin') return n;
  if (p.role === 'teacher') {
    const ps = M.audiencePrograms(db, n.audience);
    if (n.createdBy === p.staffId) return n;
    // a scheduled draft (schema v10) is its author's and the principals' alone, even when it is for this teacher's programme
    if (M.isScheduledDraft(n)) return fail('NOT_FOUND', 'Notice not found');
    if (ps !== null && (ps.length === 0 || ps.some(x => p.programIds.includes(x)))) return n;
  }
  return deny('Not your notice');
}
/** A scheduled draft its author or a principal may edit or cancel (schema v10); others are told it does not exist. */
export function canManageDraft(p, db, noticeId) {
  const n = byId(db.notices, noticeId);
  if (!n || (p.role !== 'admin' && n.createdBy !== p.staffId)) fail('NOT_FOUND', 'Notice not found');
  return n;
}
/** The teacher's audience rule (own programmes only, never the whole school, a route or the staff). */
function teacherAudience(p, db, a) {
  if (p.role !== 'teacher') return;
  if (!a || a.scope === 'school') deny('Teachers can message their own programs only');
  const ps = M.audiencePrograms(db, a);
  if (!ps || !ps.length || ps.some(x => !p.programIds.includes(x))) deny('Teachers can message their own programs only');
}
/** May persona p read this conversation? The principal all; a teacher their programmes' (not the office's); the accountant
 * the fee office's; a parent their own. (RLS states the same rule, migration 0011.) */
export function threadVisible(p, t) {
  const to = M.threadTarget(t);
  return p.role === 'admin' || (p.role === 'teacher' && to === 'teacher' && p.programIds.includes(t.programId))
    || (p.role === 'accountant' && to === 'accountant') || (p.role === 'parent' && t.guardianId === p.guardianId);
}
export function visibleThread(p, db, id) {
  const t = byId(db.threads, id);
  if (!t) fail('NOT_FOUND', 'Conversation not found');
  if (!threadVisible(p, t)) deny('Not your conversation');
  return t;
}
export const visibleRoutes = (p, db) => {
  if (['admin', 'accountant', 'teacher'].includes(p.role)) return db.routes;
  if (p.role === 'driver') return db.routes.filter(r => (p.routeIds || []).includes(r.id));
  const ids = new Set(db.students.filter(s => p.studentIds.includes(s.id)).map(s => s.routeId).filter(Boolean));
  return db.routes.filter(r => ids.has(r.id));
};
export function mustRoute(p, db, routeId) {
  const r = byId(db.routes, routeId);
  if (!r) fail('NOT_FOUND', 'Route not found');
  if (!visibleRoutes(p, db).some(x => x.id === routeId)) deny('Not your route');
  return r;
}
export function driverTrip(p, db, tripId) {
  const t = byId(db.trips, tripId);
  if (!t) fail('NOT_FOUND', 'Trip not found');
  if (p.role === 'driver' && !(p.routeIds || []).includes(t.routeId)) deny('Not your route');
  return t;
}
export function teachesProgram(p, programId) {
  if (p.role === 'admin') return;
  if (p.role === 'teacher' && p.programIds.includes(programId)) return;
  deny('Not your program');
}

/** Trip as a persona may see it: parents/teachers only get their own children's events and stops. */
export function tripOut(db, t, p) {
  const c = { ...t };
  delete c.tracker;
  if (p && (p.role === 'parent' || p.role === 'teacher')) {
    delete c.gps; // the bus GPS status (Phase 10) is for the principal and the driver
    const kids = db.students.filter(s => p.studentIds.includes(s.id) && s.routeId === t.routeId);
    const stopIds = new Set(kids.map(s => s.stopId));
    const kidIds = new Set(kids.map(s => s.id));
    c.childEvents = t.childEvents.filter(e => kidIds.has(e.studentId));
    c.stopEvents = t.stopEvents.filter(e => stopIds.has(e.stopId));
  }
  return c;
}

// ---------------------------------------------------------------- registry

const FIN = ['admin', 'accountant'];
const fin = p => allow(p, ...FIN);

export const COMMANDS = {
  // ---- notices / threads (messaging)
  'notices.send': {
    slice: 'messaging',
    // input.sendAt ('YYYY-MM-DDTHH:MM', IST, on a quarter hour): a scheduled draft (schema v10), same audience rules;
    // audience {scope:'staff', roles?} is a staff circular, the principal's only
    authorize(p, db, [input]) {
      allow(p, 'admin', 'teacher');
      teacherAudience(p, db, input && input.audience);
    },
    // input.attachmentIds: files this person uploaded first (notices.uploadFile), at most three, bound in the same write
    run(db, [input], ctx) {
      const { attachmentIds, ...rest } = input || {};
      const n = M.sendNotice(db, rest, ctx);
      const files = NF.attachNoticeFiles(db, n, attachmentIds, ctx);
      return files.length ? { ...n, attachments: files.map(NF.noticeFileView) } : n;
    },
  },
  /** uploadFile({name}) — a PDF/JPEG/PNG (≤ 2 MB) travels beside the command; staged for this person until a notice uses it. */
  'notices.uploadFile': {
    slice: 'messaging', authorize: p => allow(p, 'admin', 'teacher'),
    run: (db, [a], ctx) => NF.stageNoticeFile(db, a || {}, ctx.fileInfo, ctx),
  },
  'notices.uploadFileCheck': { slice: 'messaging', serverOnly: true, readOnly: true, authorize: p => allow(p, 'admin', 'teacher'), run: () => ({ ok: true }) },
  /** discardFile(fileId) — a staged file of this person (or any, for the principal). */
  'notices.discardFile': {
    slice: 'messaging',
    authorize(p, db, [id]) {
      allow(p, 'admin', 'teacher');
      const f = byId(db.noticeFiles || [], id);
      if (!f) fail('NOT_FOUND', 'File not found');
      if (p.role !== 'admin' && f.uploadedBy !== p.staffId) deny('Not your file');
    },
    run: (db, [id], ctx) => NF.discardNoticeFile(db, id, ctx),
  },
  /** correct(noticeId, {title?, body?, reason, attachmentIds?}) — the earlier wording is kept; attachmentIds = the full new list. */
  'notices.correct': {
    slice: 'messaging',
    authorize: (p, db, [id]) => { allow(p, 'admin', 'teacher'); canManageNotice(p, db, id); },
    run(db, [id, a = {}], ctx) {
      const n = M.correctNotice(db, id, a || {}, ctx);
      const files = a && a.attachmentIds !== undefined ? NF.setNoticeFiles(db, n, a.attachmentIds, ctx) : { added: [], removed: [] };
      return { ...n, attachments: NF.filesOfNotice(db, n.id), filesRemoved: files.removed };
    },
  },
  /** withdraw(noticeId, reason) — parents then see it as withdrawn (and get none of its files). */
  'notices.withdraw': {
    slice: 'messaging',
    authorize: (p, db, [id]) => { allow(p, 'admin', 'teacher'); canManageNotice(p, db, id); },
    run: (db, [id, reason], ctx) => M.withdrawNotice(db, id, reason, ctx),
  },
  /**
   * The file of a notice, for someone who may read it: staff who see the notice; a parent with a receipt of it (never once
   * withdrawn); a staged file only its uploader or the principal. The command function signs a 60-second path.
   */
  'notices.fileUrl': {
    slice: 'messaging', serverOnly: true, readOnly: true,
    authorize: (p, db, [id]) => { mayReadNoticeFile(p, db, id); },
    run: (db, [id]) => { const f = byId(db.noticeFiles, id); return { fileId: f.id, path: f.path, name: f.name, mime: f.mime }; },
  },
  /** System (command function, cron): staged files left over 24 hours; objects of removed files are gone. */
  'notices.expireStagedFiles': { slice: 'messaging', serverOnly: true, authorize: p => allow(p, 'system'), run: (db, args, ctx) => NF.expireStagedFiles(db, ctx) },
  'notices.finishFileDelete': {
    slice: 'messaging', authorize: p => allow(p, 'system'),
    run: (db, [a = {}], ctx) => NF.finishNoticeFileDelete(db, Array.isArray(a?.fileIds) ? a.fileIds : [], ctx),
  },
  /**
   * runningLate({routeId, kind:'late10'|'late20'|'late30'|'breakdown', reason?}) — the route's driver or the principal: an
   * important notice to the families of the children on that route (push to those who agreed). reason: optional, ≤ 120
   * characters, added to the message.
   */
  'transport.runningLate': {
    slice: 'messaging',
    authorize: (p, db, [a = {}]) => { allow(p, 'admin', 'driver'); mustRoute(p, db, a?.routeId); },
    run(db, [a = {}], ctx) {
      const r = byId(db.routes, a.routeId);
      const text = LATE_TEXT[a.kind];
      if (!text) fail('VALIDATION', `Unknown message: ${a.kind}`);
      const reason = String(a.reason ?? '').trim().replace(/\s+/g, ' ');
      if (reason.length > 120) fail('VALIDATION', 'The reason must be at most 120 characters');
      const body = reason ? `${text.body} Reason: ${reason}` : text.body;
      return M.sendNotice(db, { title: `${r.name}: ${text.title}`, body, audience: { scope: 'route', routeIds: [r.id] }, requiresAck: false, important: true }, ctx);
    },
  },
  /** markCalled(noticeId, guardianId) / unmarkCalled — an urgent notice's call list: the principal, or a teacher who manages
   * the notice for a family with a child in their programme. */
  'notices.markCalled': {
    slice: 'messaging',
    authorize: (p, db, [id, guardianId]) => { allow(p, 'admin', 'teacher'); canManageNotice(p, db, id); callerSeesFamily(p, db, id, guardianId); },
    run: (db, [id, guardianId], ctx) => M.markNoticeCalled(db, id, guardianId, true, ctx),
  },
  'notices.unmarkCalled': {
    slice: 'messaging',
    authorize: (p, db, [id, guardianId]) => { allow(p, 'admin', 'teacher'); canManageNotice(p, db, id); callerSeesFamily(p, db, id, guardianId); },
    run: (db, [id, guardianId], ctx) => M.markNoticeCalled(db, id, guardianId, false, ctx),
  },
  // a parent their family receipt; a staff member (schema v10) the receipt of a staff circular sent to them
  'notices.markRead': {
    slice: 'messaging', authorize: p => allow(p, 'parent', 'teacher', 'accountant', 'driver'),
    run: (db, [noticeId], ctx, p) => (p.role === 'parent' ? M.markNoticeRead(db, noticeId, p.guardianId, ctx) : M.markStaffNoticeRead(db, noticeId, p.staffId, ctx)),
  },
  'notices.acknowledge': {
    slice: 'messaging', authorize: p => allow(p, 'parent', 'teacher', 'accountant', 'driver'),
    run: (db, [noticeId], ctx, p) => (p.role === 'parent' ? M.acknowledgeNotice(db, noticeId, p.guardianId, ctx) : M.acknowledgeStaffNotice(db, noticeId, p.staffId, ctx)),
  },
  /** editScheduled(noticeId, {title?, body?, audience?, requiresAck?, important?, sendAt?}) — the author or a principal, before it goes out. */
  'notices.editScheduled': {
    slice: 'messaging',
    authorize: (p, db, [id, patch]) => { allow(p, 'admin', 'teacher'); canManageDraft(p, db, id); if (patch && patch.audience !== undefined) teacherAudience(p, db, patch.audience); },
    run: (db, [id, patch], ctx) => M.editScheduledNotice(db, id, patch || {}, ctx),
  },
  /** cancelScheduled(noticeId) — the author or a principal; it never goes out. */
  'notices.cancelScheduled': {
    slice: 'messaging',
    authorize: (p, db, [id]) => { allow(p, 'admin', 'teacher'); canManageDraft(p, db, id); },
    run: (db, [id], ctx) => M.cancelScheduledNotice(db, id, ctx),
  },
  /** System (cron-trips every 15 minutes; the demo api on load and on the notices screen): every draft whose time has come, once. */
  'notices.sendDue': { slice: 'messaging', authorize: p => allow(p, 'system'), run: (db, args, ctx) => M.sendDueNotices(db, ctx) },
  'threads.open': {
    slice: 'messaging',
    // to: 'teacher' (default) | 'accountant' (the fee office) | 'principal'. A teacher opens teacher conversations only, the
    // accountant fee-office ones only.
    authorize(p, db, [{ guardianId, studentId, to = 'teacher' } = {}]) {
      allow(p, 'admin', 'teacher', 'parent', 'accountant');
      if (p.role === 'teacher' && to !== 'teacher') deny('Teachers write about their own classes');
      if (p.role === 'accountant' && to !== 'accountant') deny('The accountant writes as the fee office');
      const gid = p.role === 'parent' ? (guardianId || p.guardianId) : guardianId;
      if (p.role === 'parent' && gid !== p.guardianId) deny('You can only write as yourself');
      mustSee(p, db, studentId);
      if (byId(db.students, studentId).status !== 'active') fail('VALIDATION', 'This child has left the school; their records are read-only');
    },
    run(db, [{ guardianId, studentId, subject, body, to = 'teacher' } = {}], ctx, p) {
      const gid = p.role === 'parent' ? (guardianId || p.guardianId) : guardianId;
      const r = M.openThread(db, { guardianId: gid, studentId, subject, body, to }, ctx);
      const view = M.threadView(db, r.thread, p.role);
      return { ...view, thread: view, messages: r.messages };
    },
  },
  'threads.reply': { slice: 'messaging', authorize: (p, db, [id]) => { allow(p, 'admin', 'teacher', 'parent', 'accountant'); visibleThread(p, db, id); }, run: (db, [id, body], ctx) => M.replyThread(db, id, body, ctx) },
  'threads.markRead': { slice: 'messaging', authorize: (p, db, [id]) => { allow(p, 'admin', 'teacher', 'parent', 'accountant'); visibleThread(p, db, id); }, run: (db, [id], ctx) => M.markThreadRead(db, id, ctx) },
  'threads.close': { slice: 'messaging', authorize: (p, db, [id]) => { allow(p, 'admin', 'teacher', 'parent', 'accountant'); visibleThread(p, db, id); }, run: (db, [id], ctx) => M.closeThread(db, id, ctx) },

  // ---- calendar
  'calendar.create': { slice: 'calendar', authorize: p => allow(p, 'admin'), run: (db, [ev], ctx) => C.createEvent(db, ev, ctx) },
  'calendar.update': { slice: 'calendar', authorize: p => allow(p, 'admin'), run: (db, [id, patch], ctx) => C.updateEvent(db, id, patch, ctx) },
  'calendar.remove': { slice: 'calendar', authorize: p => allow(p, 'admin'), run: (db, [id], ctx) => C.removeEvent(db, id, ctx) },
  'calendar.importHolidays': {
    slice: 'calendar', authorize: p => allow(p, 'admin'),
    run: (db, [preview, { includeOutsideYear = false } = {}], ctx) => H.importHolidays(db, preview, { includeOutsideYear }, ctx),
  },

  // ---- transport (rev is per route on the server)
  'transport.startTrip': {
    slice: 'transport', load: ([a = {}]) => ({ routeId: a.routeId }),
    authorize: (p, db, [{ routeId } = {}]) => { allow(p, 'admin', 'driver'); mustRoute(p, db, routeId); },
    run: (db, [{ routeId, direction, simulated } = {}], ctx) => tripOut(db, T.startTrip(db, { routeId, direction, simulated }, ctx)),
  },
  'transport.endTrip': {
    slice: 'transport', load: ([tripId]) => ({ tripId }),
    authorize: (p, db, [tripId]) => { allow(p, 'admin', 'driver'); driverTrip(p, db, tripId); },
    // opts.busChecked: the driver ticked "no child is left on board" (required on a drop trip)
    run: (db, [tripId, opts], ctx) => tripOut(db, T.endTrip(db, tripId, ctx, { busChecked: opts?.busChecked === true })),
  },
  'transport.recordPosition': {
    slice: 'transport', load: ([tripId]) => ({ tripId }),
    authorize: (p, db, [tripId]) => { allow(p, 'admin', 'driver'); driverTrip(p, db, tripId); },
    run(db, [tripId, fix], ctx) {
      const r = T.recordPosition(db, tripId, fix || {}, ctx);
      // rejected: why a fix was refused (future/duplicate/out-of-order)
      return { trip: tripOut(db, r.trip), newEvents: r.newEvents, rejected: r.rejected ?? null };
    },
  },
  'transport.recordPositions': {
    slice: 'transport', load: ([tripId]) => ({ tripId }),
    authorize: (p, db, [tripId]) => { allow(p, 'admin', 'driver'); driverTrip(p, db, tripId); },
    // a backlog queued while the phone was offline, in one write (the answer leaves the positions out)
    run(db, [tripId, fixes], ctx) {
      const r = T.recordPositions(db, tripId, fixes, ctx);
      const { positions, ...trip } = tripOut(db, r.trip);
      return { trip, newEvents: r.newEvents, accepted: r.accepted, rejected: r.rejected };
    },
  },
  'transport.markChild': {
    slice: 'transport', load: ([tripId]) => ({ tripId }),
    authorize: (p, db, [tripId]) => { allow(p, 'admin', 'driver'); driverTrip(p, db, tripId); },
    run: (db, [tripId, ev], ctx) => T.markChild(db, tripId, ev || {}, ctx),
  },

  // ---- fees (ledger)
  'fees.saveStructure': { slice: 'ledger', authorize: fin, run: (db, [s], ctx) => F.saveStructure(db, s, ctx) },
  /** startAcademicYear({startDate, endDate, label?, copyFrom?}) — idempotent: the id comes from startDate (AY2027-28). */
  'fees.startAcademicYear': { slice: 'ledger', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => F.startAcademicYear(db, a || {}, ctx) },
  'fees.setCurrentAcademicYear': { slice: 'ledger', authorize: p => allow(p, 'admin'), run: (db, [id], ctx) => F.setCurrentAcademicYear(db, id, ctx) },
  /** setLateFeeRule({graceDays, mode, amountPaise, capPaise, shiftDueToWorkingDay} | null) */
  'fees.setLateFeeRule': { slice: 'ledger', authorize: p => allow(p, 'admin'), run: (db, [rule], ctx) => F.setLateFeeRule(db, rule, ctx) },
  'fees.generateInvoices': { slice: 'ledger', authorize: fin, run: (db, [a], ctx) => F.generateInvoices(db, a, ctx) },
  /** createInvoice({studentId, academicYearId, title, dueDate, lines:[{headId, amountPaise, description?}]}) — one child, one-off charge. */
  'fees.createInvoice': { slice: 'ledger', authorize: fin, run: (db, [a], ctx) => F.createInvoice(db, a || {}, ctx) },
  'fees.addConcession': { slice: 'ledger', authorize: fin, run: (db, [invoiceId, c], ctx) => F.addConcession(db, invoiceId, c || {}, ctx) },
  'fees.removeConcession': { slice: 'ledger', authorize: fin, run: (db, [invoiceId, concessionId, reason], ctx) => F.removeConcession(db, invoiceId, concessionId, reason, ctx) },
  'fees.applyLateFee': { slice: 'ledger', authorize: fin, run: (db, [invoiceId, asOfDate], ctx) => F.applyLateFee(db, invoiceId, asOfDate || ctx.today, ctx) },
  /** Batch: apply the late fee due today on each chosen invoice; never all-or-nothing, every skip has a reason. */
  'fees.applyLateFees': {
    slice: 'ledger', authorize: fin,
    run(db, [{ invoiceIds } = {}], ctx) {
      if (!Array.isArray(invoiceIds) || !invoiceIds.length) fail('VALIDATION', 'Choose at least one invoice');
      const applied = [], skipped = [];
      for (const invoiceId of [...new Set(invoiceIds)]) {
        try { applied.push({ invoiceId, line: F.applyLateFee(db, invoiceId, ctx.today, ctx) }); } catch (e) {
          if (!e || typeof e.code !== 'string') throw e;
          skipped.push({ invoiceId, reason: e.message });
        }
      }
      return { applied, skipped };
    },
  },
  'fees.waiveLateFee': { slice: 'ledger', authorize: fin, run: (db, [invoiceId, reason], ctx) => F.waiveLateFee(db, invoiceId, reason, ctx) },
  'fees.cancelInvoice': { slice: 'ledger', authorize: fin, run: (db, [id, reason], ctx) => F.cancelInvoice(db, id, reason, ctx) },
  'fees.recordPayment': { slice: 'ledger', authorize: fin, run: (db, [a], ctx) => F.recordPayment(db, a || {}, ctx) },
  'fees.cancelPayment': { slice: 'ledger', authorize: fin, run: (db, [id, reason], ctx) => F.cancelPayment(db, id, reason, ctx) },
  'fees.refund': { slice: 'ledger', authorize: fin, run: (db, [a], ctx) => F.refund(db, a || {}, ctx) },
  'fees.mockOnlinePayment': {
    slice: 'ledger', demoOnly: true, // records a payment with no money moving: never reachable in the real app
    authorize: (p, db, [{ studentId } = {}]) => { allow(p, 'admin', 'accountant', 'parent'); mustSee(p, db, studentId); },
    run: (db, [{ studentId, invoiceIds } = {}], ctx, p) => F.mockOnlinePayment(db, { studentId, invoiceIds, guardianId: p.role === 'parent' ? p.guardianId : null }, ctx),
  },
  // ---- UPI straight to the school (#81; src/domain/upi.js): a parent reports, the office confirms or rejects
  /** claimUpi({studentId, invoiceIds, amountPaise, reference, paidOn}) — a parent of the child; a pending claim, no receipt yet. */
  'fees.claimUpi': {
    slice: 'ledger',
    authorize: (p, db, [a = {}]) => { allow(p, 'parent'); mustSee(p, db, a?.studentId); },
    run: (db, [a], ctx, p) => UP.claimUpiPayment(db, a || {}, ctx, p.guardianId),
  },
  /** confirmClaim(claimId, {paidOn?}) → {claim, payment}: an ordinary 'upi' payment with the claim's reference. */
  'fees.confirmClaim': { slice: 'ledger', authorize: fin, run: (db, [id, a], ctx) => UP.confirmClaim(db, id, a || {}, ctx) },
  /** rejectClaim(claimId, reason) — the family sees the reason. */
  'fees.rejectClaim': { slice: 'ledger', authorize: fin, run: (db, [id, reason], ctx) => UP.rejectClaim(db, id, reason, ctx) },
  /** Amount and payer details for a new gateway order (the client's amount can only lower it). Read only. */
  'fees.gatewayOrderQuote': {
    slice: 'ledger', serverOnly: true, readOnly: true,
    authorize(p, db, [{ studentId } = {}]) {
      allow(p, 'admin', 'accountant', 'parent');
      mustSee(p, db, studentId);
    },
    run(db, [{ studentId, invoiceIds, amountPaise } = {}], ctx, p) {
      const q = G.orderAmount(db, { studentId, invoiceIds, amountPaise });
      const payer = p.role === 'parent' ? byId(db.guardians, p.guardianId) : null;
      return { ...q, studentId, guardianId: p.role === 'parent' ? p.guardianId : null, invoiceIds: q.balances.map(b => b.invoiceId),
        prefill: { name: payer ? fullName(payer) : '', email: ctx.userEmail || '' } };
    },
  },
  /** May this caller see/settle a gateway order for this student? (parent of the child, or finance staff) */
  'fees.gatewayOrderAccess': {
    slice: 'ledger', serverOnly: true, readOnly: true,
    authorize(p, db, [{ studentId } = {}]) { allow(p, 'admin', 'accountant', 'parent'); mustSee(p, db, studentId); },
    run: () => true,
  },
  /** Gateway capture → ledger. Called by pay-verify / rzp-webhook / pay-status only (system actor). */
  'fees.recordGatewayPayment': {
    slice: 'ledger', serverOnly: true,
    authorize: p => allow(p, 'system'),
    run: (db, [args], ctx) => G.recordGatewayPayment(db, args, ctx),
  },
  'fees.recordGatewayRefund': {
    slice: 'ledger', serverOnly: true,
    authorize: p => allow(p, 'system'),
    run: (db, [args], ctx) => G.recordGatewayRefund(db, args, ctx),
  },

  /** cron-trips: end a forgotten trip whose route is finished (T.autoEndReason) — system only; anything else is left running. */
  'transport.autoEndIfFinished': {
    slice: 'transport', serverOnly: true, load: ([tripId]) => ({ tripId }),
    authorize: p => allow(p, 'system'),
    run(db, [tripId], ctx) {
      const t = byId(db.trips, tripId);
      if (!t || t.status !== 'active') return { ended: false, reason: null, unmarked: 0 };
      const reason = T.autoEndReason(db, t, ctx.now);
      const unmarked = T.unmarkedChildren(db, t).length;
      if (!reason) return { ended: false, reason: null, unmarked };
      T.endTrip(db, tripId, ctx, { auto: true });
      t.autoEnded = reason;
      return { ended: true, reason, unmarked };
    },
  },
  /**
   * Phase 10: positions read from the bus's GPS device by cron-daily (step gps), or the short error code of the read
   * (T.recordGpsPositions). System only, and only that function runs it: POST /command refuses it.
   */
  'transport.recordGpsPositions': {
    slice: 'transport', serverOnly: true, functionOnly: 'cron-daily', load: ([tripId]) => ({ tripId }),
    authorize: p => allow(p, 'system'),
    run(db, [tripId, fixes, status = null], ctx) {
      const r = T.recordGpsPositions(db, tripId, fixes, status, ctx);
      const { positions, ...trip } = tripOut(db, r.trip);
      return { trip, newEvents: r.newEvents, accepted: r.accepted, rejected: r.rejected, stale: r.stale, gps: r.gps };
    },
  },
  /** cron-daily housekeeping: end a trip left running (> 3 h) — system only. */
  'transport.autoEndTrip': {
    slice: 'transport', serverOnly: true, load: ([tripId]) => ({ tripId }),
    authorize: p => allow(p, 'system'),
    run(db, [tripId, reason], ctx) {
      const t = T.endTrip(db, tripId, ctx, { auto: true });
      t.autoEnded = String(reason || 'ended automatically');
      return tripOut(db, t);
    },
  },

  // ---- attendance / diary (classroom)
  'attendance.mark': {
    slice: 'classroom', load: ([date]) => ({ attendanceDate: date }),
    authorize(p, db, [, entries]) { allow(p, 'admin', 'teacher'); for (const e of entries || []) mustSee(p, db, e.studentId); },
    run: (db, [date, entries], ctx) => A.markAttendance(db, date, entries, ctx),
  },
  'diary.add': {
    slice: 'classroom',
    authorize: (p, db, [entry]) => { allow(p, 'admin', 'teacher'); mustSee(p, db, entry && entry.studentId); },
    run: (db, [entry], ctx) => D.addDiaryEntry(db, entry, ctx),
  },
  'diary.addMany': {
    slice: 'classroom',
    authorize(p, db, [input]) {
      allow(p, 'admin', 'teacher');
      teachesProgram(p, input && input.programId);
      for (const id of (input && input.studentIds) || []) if (byId(db.students, id) && !sees(p, id)) deny('Not your student');
    },
    run: (db, [input], ctx) => D.addDiaryEntries(db, input || {}, ctx),
  },
  /** correct(entryId, {data}) / remove(entryId) — the teacher who wrote it within 24 hours, the principal at any time. */
  'diary.correct': {
    slice: 'classroom', load: ([entryId]) => ({ diaryEntryId: String(entryId ?? '') }),
    authorize: (p, db, [entryId]) => { allow(p, 'admin', 'teacher'); mustSee(p, db, diaryEntryOf(db, entryId).studentId); },
    run: (db, [entryId, a], ctx) => D.correctDiaryEntry(db, entryId, a || {}, ctx),
  },
  'diary.remove': {
    slice: 'classroom', load: ([entryId]) => ({ diaryEntryId: String(entryId ?? '') }),
    authorize: (p, db, [entryId]) => { allow(p, 'admin', 'teacher'); mustSee(p, db, diaryEntryOf(db, entryId).studentId); },
    run: (db, [entryId], ctx) => D.removeDiaryEntry(db, entryId, ctx),
  },
  /** removeMany(entryIds) — several entries (a whole-class entry) in one write, all or none, each by the rule of remove. */
  'diary.removeMany': {
    slice: 'classroom', load: ([ids]) => ({ diaryEntryIds: Array.isArray(ids) ? ids.map(String).slice(0, 200) : [] }),
    authorize(p, db, [ids]) {
      allow(p, 'admin', 'teacher');
      if (!Array.isArray(ids) || !ids.length) fail('VALIDATION', 'Choose the entries to remove');
      if (ids.length > 200) fail('VALIDATION', 'At most 200 entries at once');
      for (const id of ids) mustSee(p, db, diaryEntryOf(db, id).studentId);
    },
    run(db, [ids], ctx) {
      const unique = [...new Set(ids.map(String))];
      for (const id of unique) D.removeDiaryEntry(db, id, ctx); // any refusal throws: nothing is saved
      return { removed: unique.length, ids: unique };
    },
  },
  /** acknowledge(entryId) — a parent says they will send what a "please send" entry asks for. */
  'diary.acknowledge': {
    slice: 'classroom', load: ([entryId]) => ({ diaryEntryId: String(entryId ?? '') }),
    authorize: (p, db, [entryId]) => { allow(p, 'parent'); mustSee(p, db, diaryEntryOf(db, entryId).studentId); },
    run: (db, [entryId], ctx) => D.acknowledgeNeed(db, entryId, ctx),
  },
  /** markReceived(entryId) — staff (the principal or the child's teacher) record that what a "please send" entry asked for arrived. */
  'diary.markReceived': {
    slice: 'classroom', load: ([entryId]) => ({ diaryEntryId: String(entryId ?? '') }),
    authorize: (p, db, [entryId]) => { allow(p, 'admin', 'teacher'); mustSee(p, db, diaryEntryOf(db, entryId).studentId); },
    run: (db, [entryId], ctx) => D.markNeedReceived(db, entryId, ctx),
  },
  'diary.markRead': {
    slice: 'classroom', load: ([entryId]) => ({ diaryEntryId: entryId }),
    authorize(p, db, [entryId]) {
      allow(p, 'parent');
      const e = byId(db.diaryEntries, entryId);
      if (!e) fail('NOT_FOUND', 'Diary entry not found');
      mustSee(p, db, e.studentId);
    },
    run: (db, [entryId], ctx) => D.markDiaryRead(db, entryId, ctx),
  },

  // ---- care: absences reported in advance, who may collect a child, who did (slice 'care')
  'leave.request': {
    slice: 'care',
    authorize: (p, db, [a]) => { allow(p, 'parent'); mustSee(p, db, a && a.studentId); },
    run: (db, [a], ctx, p) => CA.requestLeave(db, a || {}, ctx, p.guardianId),
  },
  'leave.withdraw': {
    slice: 'care',
    authorize: (p, db, [id]) => { allow(p, 'parent'); mustSee(p, db, careRow(db, 'leaveRequests', id, 'Absence').studentId); },
    run: (db, [id], ctx) => CA.withdrawLeave(db, id, ctx),
  },
  'leave.markSeen': {
    slice: 'care',
    authorize: (p, db, [id]) => { allow(p, 'admin', 'teacher'); mustSee(p, db, careRow(db, 'leaveRequests', id, 'Absence').studentId); },
    run: (db, [id], ctx) => CA.markLeaveSeen(db, id, ctx),
  },
  'pickup.addContact': {
    slice: 'care',
    authorize: (p, db, [a]) => { allow(p, 'parent', 'admin'); mustSee(p, db, a && a.studentId); },
    run: (db, [a], ctx) => CA.addPickupContact(db, a || {}, ctx),
  },
  'pickup.removeContact': {
    slice: 'care',
    authorize: (p, db, [id]) => { allow(p, 'parent', 'admin'); mustSee(p, db, careRow(db, 'pickupContacts', id, 'Pick-up person').studentId); },
    run: (db, [id], ctx) => CA.removePickupContact(db, id, ctx),
  },
  'pickup.record': {
    slice: 'care',
    authorize: (p, db, [a]) => { allow(p, 'admin', 'teacher'); mustSee(p, db, a && a.studentId); },
    run: (db, [a], ctx) => CA.recordPickup(db, a || {}, ctx),
  },
  // schema v11: a parent's pick-up change for one day (late, early, or someone on the list collects); the child's teachers
  // and the principal mark it seen; drivers and the accountant never
  /** requestChange({studentId, date, kind:'late'|'early'|'collector', time?, contactId?, note?}) — a parent, own child, today or a later school day. */
  'pickup.requestChange': {
    slice: 'care',
    authorize: (p, db, [a]) => { allow(p, 'parent'); mustSee(p, db, a && a.studentId); },
    run: (db, [a], ctx, p) => CA.requestPickupChange(db, a || {}, ctx, p.guardianId),
  },
  'pickup.withdrawChange': {
    slice: 'care',
    authorize: (p, db, [id]) => { allow(p, 'parent'); mustSee(p, db, careRow(db, 'pickupChanges', id, 'Pick-up change').studentId); },
    run: (db, [id], ctx) => CA.withdrawPickupChange(db, id, ctx),
  },
  'pickup.markChangeSeen': {
    slice: 'care',
    authorize: (p, db, [id]) => { allow(p, 'admin', 'teacher'); mustSee(p, db, careRow(db, 'pickupChanges', id, 'Pick-up change').studentId); },
    run: (db, [id], ctx) => CA.markPickupChangeSeen(db, id, ctx),
  },

  // ---- staff leave (slice 'hr'; src/domain/hr.js): types and balances set by the principal; every staff member applies
  // for themselves; a principal sanctions (never their own while another principal exists)
  'hr.saveLeaveType': { slice: 'hr', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => HR.saveLeaveType(db, a || {}, ctx) },
  'hr.adjustBalance': { slice: 'hr', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => HR.adjustBalance(db, a || {}, ctx) },
  'hr.applyLeave': { slice: 'hr', authorize: p => allow(p, ...STAFF_ROLES), run: (db, [a], ctx, p) => HR.applyLeave(db, a || {}, ctx, p.staffId) },
  'hr.decideLeave': {
    slice: 'hr',
    authorize: (p, db, [id]) => { allow(p, 'admin'); careRow(db, 'staffLeaveRequests', id, 'Leave request'); },
    run: (db, [id, a], ctx, p) => HR.decideLeave(db, id, a || {}, ctx, p.staffId),
  },
  'hr.cancelLeave': {
    slice: 'hr',
    authorize: (p, db, [id]) => {
      allow(p, ...STAFF_ROLES);
      const r = careRow(db, 'staffLeaveRequests', id, 'Leave request');
      if (p.role !== 'admin' && r.staffId !== p.staffId) fail('NOT_FOUND', 'Leave request not found'); // as RLS: a colleague's leave does not exist
    },
    run: (db, [id, a], ctx, p) => HR.cancelLeave(db, id, a || {}, ctx, p),
  },

  // ---- medication (slice 'medication'; src/domain/medication.js): a parent authorises and stops; the principal or the
  // child's teacher records doses. The accountant and drivers never (as RLS, 0013).
  'medication.authorise': {
    slice: 'medication',
    authorize: (p, db, [a]) => { allow(p, 'parent'); mustSee(p, db, a && a.studentId); },
    run: (db, [a], ctx, p) => MD.authorise(db, a || {}, ctx, p.guardianId),
  },
  'medication.stop': {
    slice: 'medication',
    authorize: (p, db, [id]) => { allow(p, 'parent'); mustSee(p, db, careRow(db, 'medAuthorisations', id, 'Medicine').studentId); },
    run: (db, [id], ctx, p) => MD.stopAuthorisation(db, id, ctx, p.guardianId),
  },
  'medication.recordDose': {
    slice: 'medication',
    authorize: (p, db, [a]) => { allow(p, 'admin', 'teacher'); mustSee(p, db, careRow(db, 'medAuthorisations', a && a.authId, 'Medicine').studentId); },
    run: (db, [a], ctx, p) => MD.recordDose(db, a || {}, ctx, p.staffId),
  },

  // ---- staff documents (slice 'staffDocs'; src/domain/staff-docs.js): the principal only; a reference arrives cut to its last 4
  'staffDocs.save': { slice: 'staffDocs', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SD.saveStaffDoc(db, a || {}, ctx) },
  'staffDocs.remove': { slice: 'staffDocs', authorize: p => allow(p, 'admin'), run: (db, [id], ctx) => SD.removeStaffDoc(db, id, ctx) },

  // ---- admissions enquiries (slice 'admissions'; src/domain/admissions.js): the office (principal and accountant). The child
  // is added by the existing people.addStudent (principal); markAdmitted then links the enquiry and blanks its details.
  'admissions.save': { slice: 'admissions', authorize: p => allow(p, 'admin', 'accountant'), run: (db, [a], ctx) => AM.saveEnquiry(db, a || {}, ctx) },
  'admissions.addActivity': {
    slice: 'admissions', authorize: (p, db, [id]) => { allow(p, 'admin', 'accountant'); careRow(db, 'enquiries', id, 'Enquiry'); },
    run: (db, [id, a], ctx) => AM.addActivity(db, id, a || {}, ctx),
  },
  'admissions.setStatus': {
    slice: 'admissions', authorize: (p, db, [id]) => { allow(p, 'admin', 'accountant'); careRow(db, 'enquiries', id, 'Enquiry'); },
    run: (db, [id, a], ctx) => AM.setEnquiryStatus(db, id, a || {}, ctx),
  },
  'admissions.markAdmitted': {
    slice: 'admissions', authorize: (p, db, [id]) => { allow(p, 'admin'); careRow(db, 'enquiries', id, 'Enquiry'); },
    run: (db, [id, studentId], ctx) => AM.markAdmitted(db, id, studentId, ctx),
  },

  // ---- inventory (slice 'inventory'; src/domain/inventory.js): the principal keeps the items; the principal or a teacher
  // (their programmes' items and the whole school's) records stock in/out and condition checks
  'inventory.saveItem': { slice: 'inventory', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => INV.saveItem(db, a || {}, ctx) },
  'inventory.retire': { slice: 'inventory', authorize: p => allow(p, 'admin'), run: (db, [id], ctx) => INV.retireItem(db, id, ctx) },
  'inventory.record': {
    slice: 'inventory',
    authorize(p, db, [a]) {
      allow(p, 'admin', 'teacher');
      if (!INV.teacherMayUse(p, careRow(db, 'inventoryItems', a && a.itemId, 'Item'))) deny('Not an item of your class');
    },
    run: (db, [a], ctx) => INV.recordMovement(db, a || {}, ctx),
  },

  // ---- Phase 5 (schema v9). Incident reports (slice 'incidents'; src/domain/incidents.js): a teacher (a child of their
  // programme) or the principal records; the principal reviews; a parent of the child acknowledges a shared report.
  'incidents.record': {
    slice: 'incidents', authorize: (p, db, [a]) => { allow(p, 'admin', 'teacher'); mustSee(p, db, a && a.studentId); },
    run: (db, [a], ctx, p) => INC.recordIncident(db, a || {}, ctx, p.staffId),
  },
  'incidents.review': {
    slice: 'incidents', authorize: (p, db, [id]) => { allow(p, 'admin'); careRow(db, 'incidents', id, 'Report'); },
    run: (db, [id, a], ctx, p) => INC.reviewIncident(db, id, a || {}, ctx, p.staffId),
  },
  'incidents.acknowledge': {
    slice: 'incidents',
    authorize(p, db, [id]) {
      allow(p, 'parent');
      const r = careRow(db, 'incidents', id, 'Report');
      if (!r.sharedAt || !p.studentIds.includes(r.studentId)) fail('NOT_FOUND', 'Report not found');
    },
    run: (db, [id, a], ctx, p) => INC.acknowledgeIncident(db, id, a || {}, ctx, p.guardianId),
  },

  // ---- permission slips and RSVP (slice 'slips'; src/domain/slips.js): the principal any audience, a teacher their own
  // programmes; a parent answers for their own children the request goes to
  'slips.create': {
    slice: 'slips', authorize: p => allow(p, 'admin', 'teacher'),
    run: (db, [a], ctx, p) => SL.createSlip(db, a || {}, ctx, p.role === 'teacher' ? p.programIds : null),
  },
  'slips.close': {
    slice: 'slips',
    authorize(p, db, [id]) {
      allow(p, 'admin', 'teacher');
      const s = careRow(db, 'slips', id, 'Request');
      if (p.role === 'teacher' && s.createdBy !== p.staffId) deny('Only the principal or the teacher who asked can close it');
    },
    run: (db, [id], ctx) => SL.closeSlip(db, id, ctx),
  },
  'slips.reply': {
    slice: 'slips',
    authorize(p, db, [a]) {
      allow(p, 'parent'); mustSee(p, db, a && a.studentId);
      const s = careRow(db, 'slips', a && a.slipId, 'Request');
      if (!SL.slipTargets(s, byId(db.students, a.studentId))) fail('NOT_FOUND', 'Request not found');
    },
    run: (db, [a], ctx, p) => SL.replySlip(db, a || {}, ctx, p.guardianId),
  },

  // ---- weekly menu (slice 'menu'; src/domain/menu.js): the principal
  'menu.saveWeek': { slice: 'menu', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => MN.saveWeek(db, a || {}, ctx) },

  // ---- staff attendance and cover (slice 'staffAttendance'; src/domain/staff-attendance.js): the principal marks and
  // corrects; every staff member checks themself in for today; the principal assigns cover
  'staffAttendance.mark': { slice: 'staffAttendance', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SA.markStaff(db, a || {}, ctx) },
  'staffAttendance.checkIn': {
    slice: 'staffAttendance', authorize: p => allow(p, 'admin', 'teacher', 'accountant', 'driver'),
    run: (db, [a], ctx, p) => SA.checkIn(db, a || {}, ctx, p.staffId, nowHHMM(new Date(tsToMs(ctx.now)))),
  },
  'cover.assign': { slice: 'staffAttendance', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SA.assignCover(db, a || {}, ctx) },
  'cover.cancel': {
    slice: 'staffAttendance', authorize: (p, db, [id]) => { allow(p, 'admin'); careRow(db, 'coverAssignments', id, 'Cover'); },
    run: (db, [id], ctx) => SA.cancelCover(db, id, ctx),
  },
  // ---- contact-detail requests (slice 'contacts', schema v10; src/domain/contact-requests.js): a parent asks to change their
  // own phone, alternate phone or postal address; the principal approves (people.updateGuardian's logic) or declines.
  /** request({phone?, altPhone?, address?}) → the request — a parent, for themself only; one open at a time. */
  'contacts.request': { slice: 'contacts', authorize: p => allow(p, 'parent'), run: (db, [a], ctx, p) => CR.fileContactRequest(db, p.guardianId, a || {}, ctx) },
  'contacts.approve': {
    slice: 'contacts', authorize: (p, db, [id]) => { allow(p, 'admin'); careRow(db, 'contactRequests', id, 'Request'); },
    run: (db, [id], ctx) => CR.approveContactRequest(db, id, ctx),
  },
  'contacts.decline': {
    slice: 'contacts', authorize: (p, db, [id]) => { allow(p, 'admin'); careRow(db, 'contactRequests', id, 'Request'); },
    run: (db, [id, reason], ctx) => CR.declineContactRequest(db, id, reason, ctx),
  },

  // ---- health (slice 'health'; src/domain/health.js): allergies and medical alerts, set by the principal or a parent
  /** set({studentId, allergies?, medical?, notes?}) → {studentId, name, allergies, medical, notes, updatedAt, updatedByRole}. */
  'health.set': {
    slice: 'health',
    authorize: (p, db, [a = {}]) => { allow(p, 'admin', 'parent'); mustSee(p, db, a?.studentId); },
    run: (db, [a], ctx) => HL.setHealth(db, a || {}, ctx),
  },

  // ---- parent-teacher meeting slots (#88; slice 'care', src/domain/ptm.js)
  /** publishSlots({eventId, programId, date?, from, to, minutes, teacherId?}) → {created, slots} — a teacher of the programme or the principal. */
  'ptm.publishSlots': {
    slice: 'care',
    authorize: (p, db, [a = {}]) => { allow(p, 'admin', 'teacher'); if (!byId(db.programs, a?.programId)) fail('NOT_FOUND', 'Program not found'); teachesProgram(p, a.programId); },
    run: (db, [a], ctx) => PT.publishSlots(db, a || {}, ctx),
  },
  'ptm.cancelSlot': {
    slice: 'care',
    authorize: (p, db, [id]) => { allow(p, 'admin', 'teacher'); teachesProgram(p, careRow(db, 'ptmSlots', id, 'Slot').programId); },
    run: (db, [id], ctx) => PT.cancelSlot(db, id, ctx),
  },
  /** book(slotId, studentId) — a parent; one slot per child and meeting (booking another moves the child). */
  'ptm.book': {
    slice: 'care',
    authorize: (p, db, [id, studentId]) => { allow(p, 'parent'); careRow(db, 'ptmSlots', id, 'Slot'); mustSee(p, db, studentId); },
    run: (db, [id, studentId], ctx, p) => PT.bookSlot(db, id, studentId, ctx, p.guardianId),
  },
  /** cancelBooking(slotId) — the family (their own child's booking, until the day before), the programme's teacher, the principal. */
  'ptm.cancelBooking': {
    slice: 'care',
    authorize(p, db, [id]) {
      allow(p, 'admin', 'teacher', 'parent');
      const slot = careRow(db, 'ptmSlots', id, 'Slot');
      if (p.role === 'parent') { if (!slot.booking || !p.studentIds.includes(slot.booking.studentId)) deny('Not your booking'); } else teachesProgram(p, slot.programId);
    },
    run: (db, [id], ctx) => PT.cancelBooking(db, id, ctx),
  },

  // ---- gateway settlement report (CSV from the gateway dashboard)
  'fees.importSettlementCsv': {
    slice: 'settlement', serverOnly: true, authorize: p => allow(p, ...FIN),
    run(db, [text], ctx) {
      const parsed = G.parseSettlementCsv(text);
      const m = G.mergeSettlementLines(db.settlementLines, parsed);
      db.settlementLines.push(...m.added);
      const res = { inputRows: parsed.inputRows, imported: m.imported, duplicate: m.duplicate, rejected: [...parsed.rejected, ...m.rejected].sort((a, b) => a.line - b.line) };
      if (res.imported + res.duplicate + res.rejected.length !== res.inputRows) fail('VALIDATION', 'Settlement import counts do not reconcile');
      appendAudit(db, ctx, { entity: 'settlement', entityId: '-', action: 'import', summary: `input ${res.inputRows}, imported ${res.imported}, duplicate ${res.duplicate}, rejected ${res.rejected.length}` });
      return res;
    },
  },
  'fees.settlementReport': {
    slice: 'settlement', serverOnly: true, readOnly: true, authorize: p => allow(p, ...FIN),
    run: (db, [range]) => G.settlementReport(db, db.settlementLines, range || {}),
  },

  // ---- data import (staging is its own slice; commit writes the ledger: students, guardians, invoices, numbers)
  'import.stage': {
    slice: 'people', serverOnly: true, authorize: p => allow(p, 'admin', 'accountant'),
    run: (db, [{ kind, mapping, rows } = {}], ctx) => I.stageBatch(db, { kind, mapping, rows }, ctx),
  },
  'import.preview': {
    slice: 'ledger', serverOnly: true, readOnly: true, load: ([batchId]) => ({ importBatchId: batchId }),
    authorize: p => allow(p, 'admin', 'accountant'),
    run: (db, [batchId], ctx) => I.previewBatch(db, batchId, ctx.today),
  },
  'import.commit': {
    slice: 'ledger', serverOnly: true, load: ([batchId]) => ({ importBatchId: batchId }),
    authorize: p => allow(p, 'admin', 'accountant'),
    run: (db, [batchId], ctx) => I.commitBatch(db, batchId, ctx),
  },

  // ---- people
  'people.setStaffRole': {
    slice: 'ledger', serverOnly: true, authorize: p => allow(p, 'admin'),
    run(db, [{ staffId, role } = {}], ctx) {
      const s = byId(db.staff, staffId);
      if (!s) fail('NOT_FOUND', 'Staff member not found');
      if (!['admin', 'teacher', 'accountant', 'driver'].includes(role)) fail('VALIDATION', `Unknown role: ${role}`);
      if (s.id === ctx.actor.id && role !== 'admin') fail('VALIDATION', 'You cannot remove your own principal role');
      const before = s.role;
      s.role = role;
      appendAudit(db, ctx, { entity: 'staff', entityId: s.id, action: 'setRole', summary: `${before} → ${role}` });
      return { ...s, name: fullName(s) };
    },
  },
  /**
   * DPDP erasure of a guardian. Erased: the guardian's name/phone/email/relation, the messages and absence reasons they wrote, their
   * sign-in links (revoked here; the command function then deletes the sign-in itself, its push devices and the
   * payer details in stored gateway events), their open invites, and their columns in raw import rows.
   * Retained (and recorded on the request, with the reason): fee records, the children's school records, staff
   * messages, consent records and audit rows. Re-running it retries the server steps.
   */
  'people.anonymiseGuardian': {
    slice: 'erasure', serverOnly: true, authorize: p => allow(p, 'admin'), load: () => ({ importRowsAll: true }),
    run(db, [guardianId], ctx) {
      const g = byId(db.guardians, guardianId);
      if (!g) fail('NOT_FOUND', 'Guardian not found');
      const was = /^Erased-\d+$/.test(g.firstName);
      const n = was ? Number(g.firstName.slice(7)) : db.guardians.filter(x => /^Erased-\d+$/.test(x.firstName)).length + 1;
      const label = `Erased-${n}`;
      const kids = childrenOf(db, g.id);
      const prior = { firstName: g.firstName, lastName: g.lastName, phone: g.phone, email: g.email };
      Object.assign(g, { firstName: label, lastName: '', phone: '', email: '', relation: '', ...('altPhone' in g ? { altPhone: '' } : {}), ...('address' in g ? { address: '' } : {}) });
      const threadIds = new Set(db.threads.filter(t => t.guardianId === g.id).map(t => t.id));
      let messages = 0;
      for (const m of db.messages) {
        if (threadIds.has(m.threadId) && m.senderRole === 'parent' && m.senderId === g.id && m.body !== ERASED_MESSAGE) { m.body = ERASED_MESSAGE; messages++; }
      }
      let leaveReasons = 0;
      for (const r of db.leaveRequests || []) if (r.guardianId === g.id && r.reason && r.reason !== CA.ERASED_REASON) { r.reason = CA.ERASED_REASON; leaveReasons++; }
      // schema v9: the comments this guardian wrote acknowledging incident reports, and the notes with their slip answers
      let incidentComments = 0, slipNotes = 0;
      for (const r of db.incidents || []) if (r.ackBy === g.id && r.ackComment) { r.ackComment = ''; incidentComments++; }
      for (const r of db.slipReplies || []) if (r.guardianId === g.id && r.note) { r.note = ''; slipNotes++; }
      // schema v11: the notes this guardian wrote on pick-up changes (the change itself stays with the child's care records)
      let pickupChangeNotes = 0;
      for (const r of db.pickupChanges || []) if (r.guardianId === g.id && r.note) { r.note = ''; pickupChangeNotes++; }
      // schema v10: the guardian's requests to change their contact details are deleted (they hold the old and new details)
      const contactRequests = (db.contactRequests || []).filter(r => r.guardianId === g.id).length;
      if (contactRequests) db.contactRequests = db.contactRequests.filter(r => r.guardianId !== g.id);
      const revokedUserIds = [];
      for (const u of db.appUsers || []) if (u.guardianId === g.id) { u.status = 'revoked'; revokedUserIds.push(u.id); }
      let invitesRevoked = 0;
      for (const i of db.invites || []) if (i.guardianId === g.id && !i.redeemedAt && !i.revokedAt) { i.revokedAt = ctx.now; invitesRevoked++; }
      const importRows = was ? 0 : I.redactGuardianInImportRows(db, prior, kids.map(k => k.admissionNo));
      const erased = { guardianDetails: true, messages, leaveReasons, incidentComments, slipNotes, contactRequests, pickupChangeNotes, signIns: revokedUserIds.length, invitesRevoked, importRows };
      const retained = [
        `Fee records (invoices, payments, refunds, receipts) are kept as the law requires; the payer now shows as ${label}.`,
        "The children's own school records (enrolment, attendance, diary, fees, absences and pick-ups) stay under the school's retention schedule; the reasons this guardian gave for absences and the notes on pick-up changes were erased.",
        "People this guardian listed as allowed to collect a child stay on the list until the other guardian or the school removes them.",
        "UPI payments this guardian reported are kept with the fee records (amount, bank reference, date); meeting bookings, allergies and medical alerts stay with the child's records.",
        "Incident reports and permission-slip answers stay with the child's records (who acknowledged and when, the answer given); the comments and notes this guardian wrote were erased.",
        "Messages written by school staff in this guardian's conversations are kept; the guardian's own messages were erased.",
        'Consent records are kept as evidence of what was agreed and when (they carry ids, not names).',
        'Audit log entries are kept; they carry ids and amounts, not names.',
      ];
      // 'cleanup' until the command function (or cron, on a retry) has deleted the sign-ins and scrubbed gateway copies
      const reqs = (db.erasureRequests || []).filter(r => r.guardianId === guardianId && ['open', 'cleanup'].includes(r.status));
      if (!reqs.length) { const r = { id: newId('era'), guardianId, requestedAt: ctx.now, requestedBy: ctx.actor.id, status: 'open', doneAt: null, doneBy: null }; db.erasureRequests.push(r); reqs.push(r); }
      for (const r of reqs) Object.assign(r, { status: 'cleanup', erasedAt: ctx.now, doneBy: ctx.actor.id, erased, retained, pendingUserIds: [...new Set([...(r.pendingUserIds || []), ...revokedUserIds])] });
      // the data-rights desk's erasure requests: in progress now, done when people.finishErasure succeeds
      const dataRequestsInProgress = AD.advanceErasureRequests(db, g.id, false, ctx);
      appendAudit(db, ctx, { entity: 'guardian', entityId: g.id, action: 'anonymise', summary: `guardian erased (${label}): ${messages} message(s), ${revokedUserIds.length} sign-in(s), ${invitesRevoked} invite(s), ${importRows} import row(s), ${dataRequestsInProgress} data request(s) in progress; ledger kept` });
      return { guardianId: g.id, label, revokedUserIds, erased, retained, dataRequestsInProgress };
    },
  },
  /** Erasure clean-up outcome (command function / cron): done when no server step failed, else kept with the error. */
  'people.finishErasure': {
    slice: 'erasure', serverOnly: true, authorize: p => allow(p, 'system'),
    run(db, [guardianId, { errors = [] } = {}], ctx) {
      const reqs = (db.erasureRequests || []).filter(r => r.guardianId === guardianId && r.status === 'cleanup');
      for (const r of reqs) {
        r.cleanupAttempts = (r.cleanupAttempts || 0) + 1;
        if (errors.length) { r.lastError = String(errors.join('; ')).slice(0, 500); continue; }
        Object.assign(r, { status: 'done', doneAt: ctx.now, lastError: null, pendingUserIds: [] });
      }
      const dataRequestsDone = reqs.length && !errors.length ? AD.advanceErasureRequests(db, guardianId, true, ctx) : 0;
      if (reqs.length) appendAudit(db, ctx, { entity: 'guardian', entityId: guardianId, action: 'erasureCleanup', summary: errors.length ? `clean-up failed (${errors.length} step(s)); retried by cron` : 'sign-ins deleted and gateway copies scrubbed; erasure done' });
      return { guardianId, requests: reqs.length, done: !errors.length, dataRequestsDone };
    },
  },

  // ---- learning: curriculum, observations, photos, progress, termly reports (slice 'learning')
  // Hints name the one child whose records a command needs (the server loads that child's rows only).
  'curriculum.loadStarter': { slice: 'learning', authorize: p => allow(p, 'admin'), run: (db, args, ctx) => CU.loadStarter(db, ctx) },
  /** save({id?, area, name, sequence, ageFromMonths, ageToMonths, description}) — create, or edit (a rename keeps the id). */
  'curriculum.save': { slice: 'learning', authorize: p => allow(p, 'admin'), run: (db, [input], ctx) => CU.savePresentation(db, input || {}, ctx) },
  'curriculum.retire': { slice: 'learning', authorize: p => allow(p, 'admin'), run: (db, [id], ctx) => CU.setPresentationActive(db, id, false, ctx) },
  'curriculum.restore': { slice: 'learning', authorize: p => allow(p, 'admin'), run: (db, [id], ctx) => CU.setPresentationActive(db, id, true, ctx) },
  /**
   * importCsv(csvText) → {inputRows, imported, skippedDuplicate, rejected, rejectedRows}. The command previews the text
   * itself (previewCurriculumCsv) against the current list: counts never come from the client. At most 512 KB.
   */
  'curriculum.importCsv': {
    slice: 'learning', authorize: p => allow(p, 'admin'),
    run(db, [text], ctx) {
      if (typeof text !== 'string') fail('VALIDATION', 'Send the CSV text itself (the preview is made again on import)');
      if (new TextEncoder().encode(text).length > CSV_MAX_BYTES) fail('VALIDATION', 'The file is larger than 512 KB');
      return CU.importCurriculum(db, previewCurriculumCsv(db, text), ctx);
    },
  },

  /** add({studentId, date, area, presentationId?, text}) — staff-only until shared. */
  'observations.add': {
    slice: 'learning', load: ([i = {}]) => ({ learningStudentId: String(i?.studentId ?? '') }),
    authorize: (p, db, [i = {}]) => { staffLearning(p); O.mustSeeLearner(p, db, i?.studentId); },
    run: (db, [i], ctx) => O.observationView(db, O.addObservation(db, i || {}, ctx)),
  },
  /** edit(id, {date?, area?, presentationId?, text?, studentId?}) — only while unshared; studentId only without photos. */
  'observations.edit': {
    slice: 'learning', load: ([id]) => ({ observationId: String(id ?? '') }),
    authorize: (p, db, [id, patch]) => {
      staffLearning(p); O.mustSeeLearner(p, db, observationOf(db, id).studentId);
      if (patch && patch.studentId !== undefined) O.mustSeeLearner(p, db, patch.studentId);
    },
    run: (db, [id, patch], ctx) => O.observationView(db, O.editObservation(db, id, patch || {}, ctx)),
  },
  /** remove(id) — an unshared observation with no photo left. */
  'observations.remove': {
    slice: 'learning', load: ([id]) => ({ observationId: String(id ?? '') }),
    authorize: (p, db, [id]) => { staffLearning(p); O.mustSeeLearner(p, db, observationOf(db, id).studentId); },
    run: (db, [id], ctx) => O.removeObservation(db, id, ctx),
  },
  'observations.share': {
    slice: 'learning', load: ([id]) => ({ observationId: String(id ?? '') }),
    authorize: (p, db, [id]) => { staffLearning(p); O.mustSeeLearner(p, db, observationOf(db, id).studentId); },
    run: (db, [id], ctx) => O.observationView(db, O.shareObservation(db, id, ctx)),
  },
  /** A teacher within 24 hours of sharing; the principal at any time. */
  'observations.unshare': {
    slice: 'learning', load: ([id]) => ({ observationId: String(id ?? '') }),
    authorize: (p, db, [id]) => { staffLearning(p); O.mustSeeLearner(p, db, observationOf(db, id).studentId); },
    run: (db, [id], ctx) => O.observationView(db, O.unshareObservation(db, id, ctx)),
  },

  /**
   * register({observationId, soloConfirmed:true}) → {photo, path, upload}. Needs photo consent (photoConsentFor), the
   * teacher's "only this child is in the frame" and room under the per-child cap. The real app's command function
   * adds upload = {bucket, path, token, signedPath, expiresAt} (2 h); the copy kept for a replay of the request id
   * has no token (uploadWithheld), so a replay never re-issues a grant.
   */
  'photos.register': {
    slice: 'learning', load: ([a = {}]) => ({ observationId: String(a?.observationId ?? '') }),
    storedResult: r => ({ ...r, upload: null, uploadWithheld: true }),
    authorize: (p, db, [a = {}]) => { staffLearning(p); O.mustSeeLearner(p, db, observationOf(db, a?.observationId).studentId); },
    run(db, [a = {}], ctx) {
      const o = observationOf(db, a.observationId);
      if (byId(db.students, o.studentId).status !== 'active') fail('VALIDATION', 'Student is not active');
      if (a.soloConfirmed !== true) fail('VALIDATION', 'Confirm that only this child is in the photo');
      if (!photoConsentFor(db, o.studentId)) fail('VALIDATION', 'No photo consent for this child (every guardian using the app must agree to photos)');
      if (P.livePhotoCount(db, o.studentId) >= P.PHOTO_CAP) fail('VALIDATION', `This child already has ${P.PHOTO_CAP} photos; delete one to add another`);
      const ph = P.registerPhoto(db, { observationId: o.id }, ctx);
      return { photo: P.photoView(ph), path: ph.path, upload: null };
    },
  },
  /**
   * complete(photoId) → {photo} — the server first reads the uploaded object and passes what it found as
   * ctx.objectInfo (never from the client); a refused file is deleted and the row committed as rejected (then 422).
   * Demo: the api runs it with a synthetic objectInfo after storing the prepared blob.
   */
  'photos.complete': {
    slice: 'learning', load: ([id]) => ({ photoId: String(id ?? '') }),
    authorize: (p, db, [id]) => takerOf(p, db, id),
    run(db, [id], ctx) {
      const r = P.completePhoto(db, id, ctx.objectInfo, ctx, photoConsentFor(db, photoOf(db, id).studentId));
      return { photo: P.photoView(r.photo), ...(r.failure ? { failure: r.failure } : {}) };
    },
  },
  /**
   * Server step before complete: the object path of a photo the caller may complete, and whether photo consent still
   * holds (when not, the server deletes the object before complete rejects the row). Never returned to the browser.
   */
  'photos.uploadTarget': {
    slice: 'learning', serverOnly: true, readOnly: true, load: ([id]) => ({ photoId: String(id ?? '') }),
    authorize: (p, db, [id]) => takerOf(p, db, id),
    run: (db, [id]) => { const ph = byId(db.photos, id); return { photoId: ph.id, path: ph.path, status: ph.status, consentOk: photoConsentFor(db, ph.studentId) }; },
  },
  /**
   * consentStatus({programId} | {studentIds}) → {studentId: boolean} — may photos of these children be taken
   * (photoConsentFor, computed here over every guardian's consents). Staff never read the consent rows themselves.
   * A parent may ask about their own children ({studentIds} only), so the app can say why photos are hidden.
   */
  'photos.consentStatus': {
    slice: 'learning', serverOnly: true, readOnly: true,
    authorize(p, db, [q = {}]) {
      // a parent may ask only about their own children, by id: a yes/no per child, never whose consent is missing
      if (p && p.role === 'parent') {
        if (!q || q.programId || !Array.isArray(q.studentIds) || !q.studentIds.length) deny('Ask about your own children only');
        for (const sid of q.studentIds) if (!(p.studentIds || []).includes(sid)) deny('Not your child');
        return;
      }
      staffLearning(p);
      if (q && q.programId) { if (!byId(db.programs, q.programId)) fail('NOT_FOUND', 'Program not found'); teachesProgram(p, q.programId); return; }
      if (!q || !Array.isArray(q.studentIds) || !q.studentIds.length) fail('VALIDATION', 'Give a programId or studentIds');
      for (const sid of q.studentIds) O.mustSeeLearner(p, db, sid);
    },
    run(db, [q = {}]) {
      const ids = q.programId ? activeStudents(db, q.programId).map(s => s.id) : [...new Set(q.studentIds)];
      return Object.fromEntries(ids.map(sid => [sid, photoConsentFor(db, sid)]));
    },
  },
  /** remove(photoId, reason?) → deleting; the command function then deletes the object (cron retries). */
  'photos.remove': {
    slice: 'learning', load: ([id]) => ({ photoId: String(id ?? '') }),
    authorize: (p, db, [id]) => { staffLearning(p); O.mustSeeLearner(p, db, photoOf(db, id).studentId); },
    run: (db, [id, reason], ctx) => ({ photo: P.photoView(P.markDeleting(db, id, reason ? String(reason).slice(0, 200) : 'removed by staff', ctx)) }),
  },
  /**
   * The bytes of a ready photo, for a persona who may see it: staff of the child; a parent of the child once the
   * observation is shared. The command function turns {path} into a signed URL (120 s) that remote.js fetches at
   * once; readOnly, so nothing about it is stored.
   */
  'photos.viewUrl': {
    slice: 'learning', serverOnly: true, readOnly: true, load: ([id]) => ({ photoId: String(id ?? '') }),
    authorize(p, db, [id]) {
      allow(p, 'admin', 'teacher', 'parent');
      const ph = photoOf(db, id);
      O.mustSeeLearner(p, db, ph.studentId);
      if (p.role === 'parent' && !byId(db.observations, ph.observationId)?.sharedAt) deny('This photo has not been shared with you');
      if (ph.status !== 'ready' || !ph.path) fail('NOT_FOUND', 'Photo not available'); // demo rows have no stored object
      // nobody sees a photo while consent does not hold (the daily sweep then deletes it)
      if (!photoConsentFor(db, ph.studentId)) deny('Photo consent for this child no longer holds');
    },
    run: (db, [id]) => { const ph = byId(db.photos, id); return { photoId: ph.id, path: ph.path }; },
  },
  /** System (command function, cron; the demo api after deleting its blob): objects gone → deleted / expired. */
  'photos.finishDelete': {
    slice: 'learning', load: ([a = {}]) => ({ photoIds: Array.isArray(a?.photoIds) ? a.photoIds.map(String) : [] }),
    authorize: p => allow(p, 'system'),
    run: (db, [a = {}], ctx) => P.finishDelete(db, a.photoIds, ctx),
  },
  /** System (cron): pending rows whose upload never completed. */
  'photos.markRejected': {
    slice: 'learning', serverOnly: true, load: ([a = {}]) => ({ photoIds: Array.isArray(a?.photoIds) ? a.photoIds.map(String) : [] }),
    authorize: p => allow(p, 'system'),
    run: (db, [a = {}], ctx) => P.markRejected(db, a.photoIds, a.reason || 'abandoned: not uploaded within 2 hours', ctx),
  },
  /** System (cron): every child with live photos whose photo consent no longer holds → their photos deleting. */
  'photos.consentSweep': {
    slice: 'learning', serverOnly: true, load: () => ({ photosLive: true }),
    authorize: p => allow(p, 'system'),
    run: (db, args, ctx) => P.sweepConsent(db, sid => photoConsentFor(db, sid), ctx),
  },

  /** record({studentId, presentationId, status, date, note?, correction?, reason?}) — appends one event. */
  'progress.record': {
    slice: 'learning', load: ([i = {}]) => ({ learningStudentId: String(i?.studentId ?? '') }),
    authorize: (p, db, [i = {}]) => { staffLearning(p); O.mustSeeLearner(p, db, i?.studentId); },
    run: (db, [i], ctx) => PG.recordProgress(db, i || {}, ctx),
  },

  /** recordMany({entries:[{studentId, presentationId, status, date, note?, correction?, reason?}]}) — a group lesson, all or none. */
  'progress.recordMany': {
    slice: 'learning', load: ([a = {}]) => ({ learningStudentIds: Array.isArray(a?.entries) ? [...new Set(a.entries.map(e => String(e?.studentId ?? '')))].slice(0, 60) : [] }),
    authorize(p, db, [a = {}]) {
      staffLearning(p);
      if (!a || !Array.isArray(a.entries) || !a.entries.length) fail('VALIDATION', 'Choose at least one child');
      if (a.entries.length > 60) fail('VALIDATION', 'At most 60 records at once');
      for (const e of a.entries) O.mustSeeLearner(p, db, e?.studentId);
    },
    run(db, [a], ctx) {
      const events = a.entries.map(e => PG.recordProgress(db, e || {}, ctx)); // any refusal throws: nothing is saved
      return { recorded: events.length, events };
    },
  },
  /** generate({studentId, academicYearId, termName, fromDate, toDate}) — refused while that term's report is published. */
  'reports.generate': {
    slice: 'learning', load: ([i = {}]) => ({ learningStudentId: String(i?.studentId ?? '') }),
    authorize: (p, db, [i = {}]) => { staffLearning(p); O.mustSeeLearner(p, db, i?.studentId); },
    run: (db, [i], ctx) => RP.generateReport(db, i || {}, ctx),
  },
  /** saveNarratives(reportId, {narratives, revision}) — CONFLICT if the report moved since revision. */
  'reports.saveNarratives': {
    slice: 'learning', load: ([id]) => ({ reportId: String(id ?? '') }),
    authorize: (p, db, [id]) => { staffLearning(p); O.mustSeeLearner(p, db, reportOf(db, id).studentId); },
    run: (db, [id, a], ctx) => RP.saveNarratives(db, id, a || {}, ctx),
  },
  'reports.submit': {
    slice: 'learning', load: ([id]) => ({ reportId: String(id ?? '') }),
    authorize: (p, db, [id]) => { staffLearning(p); O.mustSeeLearner(p, db, reportOf(db, id).studentId); },
    run: (db, [id], ctx) => RP.submitReport(db, id, ctx),
  },
  'reports.publish': {
    slice: 'learning', load: ([id]) => ({ reportId: String(id ?? '') }),
    authorize: (p, db, [id]) => { allow(p, 'admin'); reportOf(db, id); },
    run: (db, [id], ctx) => RP.publishReport(db, id, ctx),
  },
  'reports.unpublish': {
    slice: 'learning', load: ([id]) => ({ reportId: String(id ?? '') }),
    authorize: (p, db, [id]) => { allow(p, 'admin'); reportOf(db, id); },
    run: (db, [id, reason], ctx) => RP.unpublishReport(db, id, reason, ctx),
  },

  // ---- weekly lesson planner (slice 'learning', schema v11; src/domain/planner.js): the programme's teachers and the principal
  /** add({programId, week, items:[{studentId, presentationId, day?, carriedFrom?}]}) → {inputRows, added, alreadyPlanned, items}. */
  'planner.add': {
    slice: 'learning',
    authorize(p, db, [a = {}]) {
      staffLearning(p);
      if (!byId(db.programs, a?.programId)) fail('NOT_FOUND', 'Program not found');
      teachesProgram(p, a.programId);
    },
    run: (db, [a], ctx) => PL.addPlanItems(db, a || {}, ctx),
  },
  'planner.remove': {
    slice: 'learning',
    authorize: (p, db, [id]) => { staffLearning(p); teachesProgram(p, planItemOf(db, id).programId); },
    run: (db, [id], ctx) => PL.removePlanItem(db, id, ctx),
  },
  /**
   * give({itemId, studentId, status?, date?, note?}) → {item, event}: records the lesson through progress.record (its own
   * authorize and run: the one way progress is written) and marks the item given, in one write. studentId is the item's
   * child (the server loads that child's progress); status defaults to the next one after the child's latest record.
   */
  'planner.give': {
    slice: 'learning', load: ([a = {}]) => ({ learningStudentId: String(a?.studentId ?? '') }),
    authorize(p, db, [a = {}], ctx) {
      staffLearning(p);
      const it = planItemOf(db, a?.itemId);
      teachesProgram(p, it.programId);
      if (a.studentId !== it.studentId) fail('VALIDATION', 'The child does not match the planned lesson');
      COMMANDS['progress.record'].authorize(p, db, [{ studentId: it.studentId, presentationId: it.presentationId }], ctx);
    },
    run(db, [a], ctx, p) {
      const { item, date } = PL.checkGive(db, a.itemId, a, ctx);
      const status = a.status || PL.nextStatusFor(db, item.studentId, item.presentationId);
      if (!status) fail('VALIDATION', 'This child has already mastered this presentation');
      const event = COMMANDS['progress.record'].run(db, [{ studentId: item.studentId, presentationId: item.presentationId, status, date, note: a.note || '' }], ctx, p);
      return { item: PL.markGiven(db, item.id, event, ctx), event };
    },
  },

  // ---- enrolment and retention
  /**
   * updateStudent({studentId, programId?, status?, leftOn?, routeId?, stopId?, feeCategory?, level?}) — the only way a child changes class
   * or leaves. status 'left' sets leftOn (given, else today); back to 'active' clears it; leftOn alone corrects the
   * date of a child who has left. level: 'toddlers'|'mont1'|'mont2'|'mont3'|null (the Progress Report form), for the current year.
   */
  'people.updateStudent': {
    slice: 'ledger', authorize: p => allow(p, 'admin'),
    run(db, [{ studentId, ...patch } = {}], ctx) {
      const s = byId(db.students, studentId);
      if (!s) fail('NOT_FOUND', 'Student not found');
      for (const k of Object.keys(patch)) if (!['programId', 'status', 'leftOn', 'routeId', 'stopId', 'feeCategory', 'level'].includes(k)) fail('VALIDATION', `Unknown field: ${k}`);
      const changes = [];
      const leftDate = d => {
        if (!isISODate(d)) fail('VALIDATION', `Invalid leaving date: ${d}`);
        if (compareISO(d, ctx.today) > 0) fail('VALIDATION', 'The leaving date is in the future');
        return d;
      };
      if ('programId' in patch && patch.programId !== s.programId) {
        if (!byId(db.programs, patch.programId)) fail('NOT_FOUND', 'Program not found');
        if (!SU.isOpen(byId(db.programs, patch.programId))) fail('VALIDATION', 'That class is closed');
        changes.push(`program ${s.programId} → ${patch.programId}`);
        s.programId = patch.programId;
      }
      if ('routeId' in patch || 'stopId' in patch) {
        const routeId = 'routeId' in patch ? patch.routeId || null : s.routeId, stopId = 'stopId' in patch ? patch.stopId || null : s.stopId;
        if (routeId) {
          const r = byId(db.routes, routeId);
          if (!r) fail('NOT_FOUND', 'Route not found');
          if (routeId !== s.routeId && !SU.isOpen(r)) fail('VALIDATION', 'That route is closed');
          if (!r.stops.some(x => x.id === stopId)) fail('VALIDATION', 'Choose a stop on that route');
        } else if (stopId) fail('VALIDATION', 'A stop needs a route');
        if (routeId !== s.routeId || stopId !== s.stopId) changes.push(`route ${s.routeId || '-'}/${s.stopId || '-'} → ${routeId || '-'}/${stopId || '-'}`);
        Object.assign(s, { routeId, stopId });
      }
      if ('status' in patch) {
        if (!['active', 'left'].includes(patch.status)) fail('VALIDATION', `Unknown status: ${patch.status}`);
        const leftOn = patch.status === 'left' ? leftDate(patch.leftOn ?? ctx.today) : null;
        if (patch.status !== s.status || leftOn !== (s.leftOn ?? null)) changes.push(`status ${s.status} → ${patch.status}${leftOn ? ` (left ${leftOn})` : ''}`);
        Object.assign(s, { status: patch.status, leftOn });
      } else if ('leftOn' in patch) {
        if (s.status !== 'left') fail('VALIDATION', 'Only a child who has left has a leaving date');
        const d = leftDate(patch.leftOn);
        if (d !== s.leftOn) changes.push(`leaving date ${s.leftOn || 'unknown'} → ${d}`);
        s.leftOn = d;
      }
      if ('feeCategory' in patch) { // decides the structure's staff-ward discount on invoices generated from now on
        if (!['regular', 'staffWard'].includes(patch.feeCategory)) fail('VALIDATION', `Unknown fee category: ${patch.feeCategory}`);
        if (patch.feeCategory !== (s.feeCategory || 'regular')) changes.push(`fee category ${s.feeCategory || 'regular'} → ${patch.feeCategory}`);
        s.feeCategory = patch.feeCategory;
      }
      if ('level' in patch) { // the Progress Report form the child is on, for the current academic year
        const lv = patch.level === '' ? null : patch.level;
        if (lv !== null && !EV.isLevel(lv)) fail('VALIDATION', `Unknown level: ${lv}`);
        if (lv !== (s.level ?? null)) changes.push(`level ${s.level || '-'} → ${lv || '-'}`);
        s.level = lv;
        s.levelAy = lv ? db.school.currentAcademicYearId || null : null;
      }
      appendAudit(db, ctx, { entity: 'student', entityId: s.id, action: 'update', summary: changes.join('; ') || 'no change' });
      return { ...s, name: fullName(s) };
    },
  },
  /** setRetention({photosMonthsAfterLeaving, …}) — whole months after leaving, or null (not decided). */
  'admin.setRetention': { slice: 'ledger', authorize: p => allow(p, 'admin'), run: (db, [r], ctx) => RT.setRetention(db, r || {}, ctx) },
  /** What retention would remove today (counts per category, and the children who left without a date). */
  'retention.preview': {
    slice: 'retention', serverOnly: true, readOnly: true, load: () => RETENTION_LOAD, authorize: p => allow(p, 'admin'),
    run(db, args, ctx) {
      const plan = RT.retentionPlan(db, ctx.today);
      return { asOf: plan.asOf, leftWithoutDate: plan.leftWithoutDate,
        categories: Object.fromEntries(Object.entries(plan.categories).map(([k, c]) => [k, { months: c.months, students: c.students.length, due: c.due }])),
        enquiries: { due: plan.enquiries.due } };
    },
  },
  /** System (cron retention step): {expire:[photoId], deletes:{collection:[key]}}, each re-checked as due today. */
  'retention.purge': {
    slice: 'retention', serverOnly: true, load: () => RETENTION_LOAD, authorize: p => allow(p, 'system'),
    run: (db, [request], ctx) => RT.purgeRetention(db, request || {}, ctx),
  },

  // ---- administration: data-rights desk, announcement, guardian corrections (both modes)
  /** file({kind:'export'|'erasure'|'correction', details?}) — a parent, about their own data; one open request per kind. */
  'rights.file': {
    slice: 'rights', beforeConsent: true, authorize: p => allow(p, 'parent'),
    run: (db, [a], ctx, p) => AD.fileDataRequest(db, p.guardianId, a || {}, ctx),
  },
  /** update(id, {status, resolution?}) — the principal; done/declined need a resolution and are final. */
  'rights.update': { slice: 'rights', authorize: p => allow(p, 'admin'), run: (db, [id, a], ctx) => AD.updateDataRequest(db, id, a || {}, ctx) },
  /** setAnnouncement({text, tone:'info'|'warn', until:'YYYY-MM-DD'|null}) → school.announcement (plain text, ≤ 280 characters). */
  'admin.setAnnouncement': { slice: 'ledger', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => AD.setAnnouncement(db, a || {}, ctx) },
  'admin.clearAnnouncement': { slice: 'ledger', authorize: p => allow(p, 'admin'), run: (db, args, ctx) => AD.clearAnnouncement(db, ctx) },
  /** updateGuardian({guardianId, firstName?, lastName?, phone?, relation?}) → guardian (the correction desk). */
  'people.updateGuardian': { slice: 'ledger', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => AD.updateGuardian(db, a || {}, ctx) },
  /** addStudent({admissionNo, firstName, dob, program, guardian1Name, …}) — one new admission, by the import's own rules. */
  'people.addStudent': { slice: 'ledger', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SU.admitChild(db, a || {}, ctx) },

  // ---- school set-up: classes, staff, bus routes and stops (src/domain/setup.js). Route commands load the route's running
  // trip (hint routeId) so a stop or driver never changes under a bus; removing a stop loads every trip (its history).
  'setup.saveProgram': { slice: 'setup', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SU.saveProgram(db, a || {}, ctx) },
  'setup.setProgramActive': { slice: 'setup', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SU.setProgramActive(db, a || {}, ctx) },
  'setup.saveStaff': { slice: 'setup', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SU.saveStaff(db, a || {}, ctx) },
  'setup.setStaffActive': { slice: 'setup', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SU.setStaffActive(db, a || {}, ctx) },
  /** importStaff(text) — staff from a CSV (the principal): the text is previewed again here (previewStaffCsv), never the client's counts. */
  'setup.importStaff': { slice: 'setup', authorize: p => allow(p, 'admin'), run: (db, [text], ctx) => SI.importStaff(db, text, ctx) },
  'setup.saveRoute': { slice: 'setup', load: ([a]) => ({ routeId: String(a?.id ?? '') }), authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SU.saveRoute(db, a || {}, ctx) },
  'setup.setRouteActive': { slice: 'setup', load: ([a]) => ({ routeId: String(a?.routeId ?? '') }), authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SU.setRouteActive(db, a || {}, ctx) },
  'setup.saveStop': { slice: 'setup', load: ([a]) => ({ routeId: String(a?.routeId ?? '') }), authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SU.saveStop(db, a || {}, ctx) },
  'setup.removeStop': { slice: 'setup', load: () => ({ tripsAll: true }), authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SU.removeStop(db, a || {}, ctx) },
  /** setStopPosition({routeId, stopId, lat, lng, accuracy}) — the principal, or a driver/attendant of the route, at the stop. */
  'setup.setStopPosition': {
    slice: 'setup', load: ([a]) => ({ routeId: String(a?.routeId ?? '') }),
    authorize: (p, db, [a]) => { allow(p, 'admin', 'driver'); mustRoute(p, db, a?.routeId); },
    run: (db, [a], ctx) => SU.setStopPosition(db, a || {}, ctx),
  },

  // ---- annual Progress Report (slice 'evaluations'; src/domain/evaluations.js). Hint evalAttendance: the register rows
  // the attendance figures need (one child's, or one programme's, for the academic year; none for the readers).
  /** start({studentId, academicYearId}) — a teacher of the child or the principal; the child needs a level. */
  'evaluations.start': {
    slice: 'evaluations', load: ([a = {}]) => ({ evalAttendance: { studentId: String(a?.studentId ?? ''), academicYearId: String(a?.academicYearId ?? '') } }),
    authorize: (p, db, [a = {}]) => { staffLearning(p); O.mustSeeLearner(p, db, a?.studentId); },
    run: (db, [a], ctx) => EV.evaluationView(db, EV.startEvaluation(db, a || {}, ctx)),
  },
  /** startClass({programId, academicYearId}) → {children, started, skippedExisting, skippedNoLevel, …}: counts add up. */
  'evaluations.startClass': {
    slice: 'evaluations', load: ([a = {}]) => ({ evalAttendance: { programId: String(a?.programId ?? ''), academicYearId: String(a?.academicYearId ?? '') } }),
    authorize: (p, db, [a = {}]) => { staffLearning(p); if (!byId(db.programs, a?.programId)) fail('NOT_FOUND', 'Program not found'); teachesProgram(p, a.programId); },
    run: (db, [a], ctx) => EV.startClassEvaluations(db, a || {}, ctx),
  },
  /** save(id, {ratings?, remarks?, attendance?, revision}) — CONFLICT if the report moved since revision. */
  'evaluations.save': {
    slice: 'evaluations', load: ([id]) => ({ evalAttendance: { evaluationId: String(id ?? '') } }),
    authorize: (p, db, [id]) => { staffLearning(p); O.mustSeeLearner(p, db, evaluationOf(db, id).studentId); },
    run: (db, [id, a], ctx) => EV.evaluationView(db, EV.saveEvaluation(db, id, a || {}, ctx)),
  },
  /** submit(id, {revision?}) — every item rated, else VALIDATION with details.missing [{key, label, section}]. */
  'evaluations.submit': {
    slice: 'evaluations', load: ([id]) => ({ evalAttendance: { evaluationId: String(id ?? '') } }),
    authorize: (p, db, [id]) => { staffLearning(p); O.mustSeeLearner(p, db, evaluationOf(db, id).studentId); },
    run: (db, [id, a], ctx) => EV.evaluationView(db, EV.submitEvaluation(db, id, a || {}, ctx)),
  },
  'evaluations.publish': {
    slice: 'evaluations', load: () => ({ evalAttendance: { none: true } }),
    authorize: (p, db, [id]) => { allow(p, 'admin'); evaluationOf(db, id); },
    run: (db, [id, a], ctx) => EV.evaluationView(db, EV.publishEvaluation(db, id, a || {}, ctx)),
  },
  'evaluations.unpublish': {
    slice: 'evaluations', load: () => ({ evalAttendance: { none: true } }),
    authorize: (p, db, [id]) => { allow(p, 'admin'); evaluationOf(db, id); },
    run: (db, [id, reason], ctx) => EV.evaluationView(db, EV.unpublishEvaluation(db, id, reason, ctx)),
  },
  /**
   * The signature images a print of this report needs: [{role, staffId, name, signatureId, path}] for signers with a
   * signature on file. Staff of the child; a parent only for a PUBLISHED report of their own child. The command function
   * turns each path into a 60-second signed path that remote.js fetches at once (Blobs only reach the page).
   */
  'evaluations.signatures': {
    slice: 'evaluations', serverOnly: true, readOnly: true, load: () => ({ evalAttendance: { none: true } }),
    authorize(p, db, [id]) {
      allow(p, 'admin', 'teacher', 'parent');
      const e = evaluationOf(db, id);
      O.mustSeeLearner(p, db, e.studentId);
      if (p.role === 'parent' && e.status !== 'published') fail('NOT_FOUND', 'Progress report not found');
    },
    run(db, [id]) {
      const e = byId(db.evaluations, id);
      return EV.evaluationSigners(db, e).map(x => {
        const sig = SG.currentSignature(db, x.role === 'director' ? { kind: 'director' } : { kind: 'staff', staffId: x.staffId });
        return sig ? { role: x.role, staffId: x.staffId, name: x.name, signatureId: sig.id, path: sig.path } : null;
      }).filter(Boolean);
    },
  },

  // ---- signatures (slice 'signatures'; src/domain/signatures.js): the principal for anyone and the director, a teacher their own
  /**
   * upload({owner:{kind:'staff', staffId}|{kind:'director'}}) — the image travels beside the command (the command function
   * checks the bytes, stores them in the private bucket and passes ctx.fileInfo; the demo passes its own).
   */
  'signatures.upload': {
    slice: 'signatures',
    authorize: (p, db, [a = {}]) => { allow(p, 'admin', 'teacher'); const o = SG.cleanOwner(db, a?.owner); if (!SG.mayManageSignature(p, o)) deny('You can upload only your own signature'); },
    run: (db, [a], ctx) => SG.saveSignature(db, a || {}, ctx.fileInfo, ctx),
  },
  /** The same check as upload, run before the server touches Storage. */
  'signatures.uploadCheck': {
    slice: 'signatures', serverOnly: true, readOnly: true,
    authorize: (p, db, [a = {}]) => { allow(p, 'admin', 'teacher'); const o = SG.cleanOwner(db, a?.owner); if (!SG.mayManageSignature(p, o)) deny('You can upload only your own signature'); },
    run: () => ({ ok: true }),
  },
  'signatures.remove': {
    slice: 'signatures',
    authorize: (p, db, [a = {}]) => { allow(p, 'admin', 'teacher'); const o = SG.cleanOwner(db, a?.owner); if (!SG.mayManageSignature(p, o)) deny('You can remove only your own signature'); },
    run: (db, [a], ctx) => SG.removeSignature(db, a || {}, ctx),
  },
  /** A preview of one signature for whoever manages it (the principal; the teacher it belongs to). */
  'signatures.viewUrl': {
    slice: 'signatures', serverOnly: true, readOnly: true,
    authorize(p, db, [id]) {
      allow(p, 'admin', 'teacher');
      const x = byId(db.signatures || [], id);
      if (!x || x.status !== 'ready') fail('NOT_FOUND', 'Signature not found');
      if (!SG.mayManageSignature(p, { kind: x.ownerKind, staffId: x.staffId })) deny('Not your signature');
    },
    run: (db, [id]) => { const x = byId(db.signatures, id); return { signatureId: x.id, path: x.path }; },
  },
  /** System (command function, cron): the objects of these removed signatures are deleted. */
  'signatures.finishDelete': {
    slice: 'signatures', authorize: p => allow(p, 'system'),
    run: (db, [a = {}], ctx) => SG.finishSignatureDelete(db, Array.isArray(a?.signatureIds) ? a.signatureIds : [], ctx),
  },

  // ---- school settings (v5) and level promotion
  /** setSchoolDetails({reportFooter?, directorName?, privacyContact?, officeHours?, upi?}) — the principal; null clears one. */
  'admin.setSchoolDetails': { slice: 'ledger', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => SC.setSchoolDetails(db, a, ctx) },
  /** promoteLevels({toAcademicYearId, skip:[studentId]}) — once per year (preview: api.people.promotionPreview). */
  'people.promoteLevels': { slice: 'ledger', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => EV.promoteLevels(db, a || {}, ctx) },

  // ---- administration: sign-in accounts (server only; the admin-accounts function pairs each with the auth server)
  /** blockUser(userId) → {userId, status:'blocked'} — never yourself, never the last active principal. */
  'admin.blockUser': { slice: 'account', serverOnly: true, functionOnly: 'admin-accounts', authorize: p => allow(p, 'admin'), run: (db, [userId], ctx, p) => AD.blockUser(db, userId, ctx, p) },
  'admin.unblockUser': { slice: 'account', serverOnly: true, functionOnly: 'admin-accounts', authorize: p => allow(p, 'admin'), run: (db, [userId], ctx) => AD.unblockUser(db, userId, ctx) },
  /** changeSignInEmail({userId, email}) — after the auth server took the new address; refused when another person uses it. */
  'admin.changeSignInEmail': { slice: 'account', serverOnly: true, functionOnly: 'admin-accounts', authorize: p => allow(p, 'admin'), run: (db, [a], ctx) => AD.changeSignInEmail(db, a || {}, ctx) },
  /** System (admin-accounts function): the audit row of an auth-server-only action, attributed to the principal (by). */
  'admin.noteAccountAction': { slice: 'account', serverOnly: true, functionOnly: 'admin-accounts', authorize: p => allow(p, 'system'), run: (db, [a], ctx) => AD.noteAccountAction(db, a || {}, ctx) },
  /** System (cron-daily, full run): noteNightlyRun({ok, failedSteps}) → one audit row the principal's home reads (slice: any small one; it writes audit only). */
  'admin.noteNightlyRun': { slice: 'rights', serverOnly: true, authorize: p => allow(p, 'system'), run: (db, [a], ctx) => AD.noteNightlyRun(db, a || {}, ctx) },

  // ---- account: consent, invites (server only: these tables do not exist in the demo document)
  'consent.give': {
    slice: 'account', serverOnly: true, beforeConsent: true, authorize: p => allow(p, 'parent'),
    /**
     * give({purposes, perChild?, version, textHash?}) — purposes apply to every child of the parent; perChild
     * ({studentId: [purpose]}) adds optional purposes for one child only (siblings may differ, e.g. photos).
     * app_account is never per child (required until every child has it); an optional purpose for a child needs
     * that child's app_account at this version (given in the same call or already live).
     * textHash: optional SHA-256 hex of the notice text the parent saw.
     */
    run(db, [{ purposes, perChild = null, version, textHash = null } = {}], ctx, p) {
      if (version !== CONSENT_VERSION) fail('VALIDATION', `Unknown privacy notice version: ${version}`);
      const list = [...new Set(purposes || [])];
      if (perChild !== null && (typeof perChild !== 'object' || Array.isArray(perChild))) fail('VALIDATION', 'perChild must be {studentId: [purpose]}');
      const extra = Object.entries(perChild || {}).map(([sid, ps]) => {
        if (!p.studentIds.includes(sid)) deny('Not your child');
        if (!Array.isArray(ps)) fail('VALIDATION', 'perChild must be {studentId: [purpose]}');
        if (ps.includes('app_account')) fail('VALIDATION', 'The app account purpose is given for all your children together');
        return [sid, [...new Set(ps)]];
      });
      if (!list.length && !extra.some(([, ps]) => ps.length)) fail('VALIDATION', 'Choose at least one purpose');
      // app_account is the base purpose: required until every child has it; optional purposes can be added later
      const hasBase = consentStatus(db, p).purposes.app_account.given;
      if (!hasBase && !list.includes('app_account')) fail('VALIDATION', 'The app account purpose is required to use the app');
      for (const x of [...list, ...extra.flatMap(([, ps]) => ps)]) if (!CONSENT_PURPOSES.includes(x)) fail('VALIDATION', `Unknown purpose: ${x}`);
      if (textHash !== null && !/^[0-9a-f]{64}$/.test(String(textHash))) fail('VALIDATION', 'textHash must be a SHA-256 hex digest');
      const live = (studentId, purpose) => (db.consents || []).find(c => c.guardianId === p.guardianId && c.studentId === studentId && c.purpose === purpose && c.version === version && !c.withdrawnAt);
      const wanted = new Map(p.studentIds.map(sid => [sid, new Set(list)]));
      for (const [sid, ps] of extra) for (const x of ps) wanted.get(sid).add(x);
      for (const [sid, ps] of wanted) {
        if ([...ps].some(x => x !== 'app_account') && !ps.has('app_account') && !live(sid, 'app_account')) fail('VALIDATION', `Give the app account purpose for child ${sid} first`);
      }
      const invite = (db.invites || []).find(i => i.guardianId === p.guardianId && i.redeemedBy && i.redeemedBy === ctx.userId);
      const evidence = { method: 'invite_code+child_dob+email_otp', inviteId: invite ? invite.id : null };
      let given = 0;
      for (const [studentId, ps] of wanted) {
        for (const purpose of ['app_account', ...[...ps].filter(x => x !== 'app_account')].filter(x => ps.has(x))) {
          if (live(studentId, purpose)) continue;
          db.consents.push({ id: newId('cns'), guardianId: p.guardianId, studentId, purpose, version, textHash, givenAt: ctx.now, withdrawnAt: null, evidence });
          given++;
        }
      }
      const per = extra.filter(([, ps]) => ps.length).map(([sid, ps]) => `${sid}:${ps.join('+')}`).join(' ');
      appendAudit(db, ctx, { entity: 'consent', entityId: p.guardianId, action: 'give', summary: `${list.join(',') || '-'}${per ? ` per child ${per}` : ''} ${version}: ${given} new record(s) for ${p.studentIds.length} child(ren)` });
      return consentStatus(db, p);
    },
  },
  // withdraw(purpose, {studentIds?}) — studentIds (photos only): withdraw for those children alone. Withdrawing photos
  // (or the app account) also marks the photos of every child whose photo consent no longer holds as deleting, in the
  // same transaction; the objects go with cron's photosCleanup
  'consent.withdraw': {
    slice: 'account', serverOnly: true, beforeConsent: true, authorize: p => allow(p, 'parent'),
    load: ([purpose]) => (['photos', 'app_account'].includes(purpose) ? { photosOfCaller: true } : {}),
    run(db, [purpose, { studentIds = null } = {}], ctx, p) {
      if (!CONSENT_PURPOSES.includes(purpose)) fail('VALIDATION', `Unknown purpose: ${purpose}`);
      if (studentIds !== null) {
        if (purpose !== 'photos') fail('VALIDATION', 'Only photo consent can be withdrawn for one child');
        if (!Array.isArray(studentIds) || !studentIds.length) fail('VALIDATION', 'studentIds must list at least one child');
        for (const sid of studentIds) if (!p.studentIds.includes(sid)) deny('Not your child');
      }
      const only = studentIds === null ? null : new Set(studentIds);
      let n = 0;
      for (const c of db.consents || []) if (c.guardianId === p.guardianId && c.purpose === purpose && !c.withdrawnAt && (!only || only.has(c.studentId))) { c.withdrawnAt = ctx.now; n++; }
      if (purpose === 'app_account') {
        for (const u of db.appUsers || []) if (u.guardianId === p.guardianId && u.status === 'active') u.status = 'withdrawn';
        db.erasureRequests.push({ id: newId('era'), guardianId: p.guardianId, requestedAt: ctx.now, status: 'open', doneAt: null, doneBy: null });
      }
      appendAudit(db, ctx, { entity: 'consent', entityId: p.guardianId, action: 'withdraw', summary: `${purpose}${only ? ` for ${[...only].join(',')}` : ''}: ${n} record(s) withdrawn` });
      if (['photos', 'app_account'].includes(purpose)) P.sweepConsent(db, sid => photoConsentFor(db, sid), ctx, only ? [...only] : p.studentIds);
      return consentStatus(db, p);
    },
  },
  'admin.inviteCode': {
    slice: 'account', serverOnly: true, authorize: (p, db, [guardianId]) => { allow(p, 'admin', 'accountant'); if (!byId(db.guardians, guardianId)) fail('NOT_FOUND', 'Guardian not found'); },
    // the plain code is shown once: the copy kept for a replay of the request id has no code, so a replay neither
    // re-reveals it nor issues another one (the office issues a new code if the first answer was lost)
    storedResult: r => ({ ...r, code: null, codeWithheld: true }),
    // ctx.inviteCode / ctx.inviteCodeHash are made by the server (crypto); the plain code is returned once and never stored.
    run(db, [guardianId], ctx) {
      for (const i of db.invites || []) if (i.guardianId === guardianId && !i.redeemedAt && !i.revokedAt) i.revokedAt = ctx.now; // one live code per guardian
      const expiresAt = new Date(tsToMs(ctx.now) + 14 * 86400000).toISOString();
      const inv = { id: newId('inv-code'), codeHash: ctx.inviteCodeHash, guardianId, expiresAt, redeemedAt: null, redeemedBy: null, revokedAt: null, createdBy: ctx.actor.id, createdAt: ctx.now, failedAttempts: 0 };
      db.invites.push(inv);
      appendAudit(db, ctx, { entity: 'invite', entityId: inv.id, action: 'issue', summary: `invite for guardian ${guardianId}, expires ${expiresAt.slice(0, 10)}` });
      return { code: ctx.inviteCode, expiresAt };
    },
  },
  'admin.invites': {
    slice: 'account', serverOnly: true, readOnly: true, authorize: p => allow(p, 'admin', 'accountant'),
    // redeemedUserStatus: for a redeemed code, the redeeming sign-in's link status now ('active' | 'revoked' |
    // 'withdrawn' | 'pending'), or 'missing' when that sign-in no longer links this family; null when not redeemed.
    run: (db, args, ctx) => (db.invites || []).map(i => {
      const u = i.redeemedBy ? (db.appUsers || []).find(x => x.id === i.redeemedBy && x.guardianId === i.guardianId) : null;
      return {
        id: i.id, guardianId: i.guardianId, guardianName: fullName(byId(db.guardians, i.guardianId)), createdAt: i.createdAt, createdBy: i.createdBy,
        expiresAt: i.expiresAt, redeemedAt: i.redeemedAt, revokedAt: i.revokedAt, failedAttempts: i.failedAttempts || 0,
        status: i.redeemedAt ? 'redeemed' : i.revokedAt ? 'revoked' : (i.failedAttempts || 0) >= MAX_INVITE_FAILURES ? 'locked' : tsToMs(i.expiresAt) < tsToMs(ctx.now) ? 'expired' : 'open',
        redeemedUserStatus: i.redeemedBy ? (u ? u.status : 'missing') : null,
      };
    }).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
  },
  'admin.revokeInvite': {
    slice: 'account', serverOnly: true, authorize: p => allow(p, 'admin', 'accountant'),
    run(db, [inviteId], ctx) {
      const i = (db.invites || []).find(x => x.id === inviteId);
      if (!i) fail('NOT_FOUND', 'Invite not found');
      if (i.redeemedAt) fail('VALIDATION', 'This invite was already used; revoke the user instead');
      if (!i.revokedAt) i.revokedAt = ctx.now;
      appendAudit(db, ctx, { entity: 'invite', entityId: i.id, action: 'revoke', summary: `invite for guardian ${i.guardianId} revoked` });
      return { id: i.id, revokedAt: i.revokedAt };
    },
  },
  'admin.users': {
    slice: 'account', serverOnly: true, readOnly: true, authorize: p => allow(p, 'admin'),
    run: db => (db.appUsers || []).map(u => ({ ...u, name: fullName(u.staffId ? byId(db.staff, u.staffId) : byId(db.guardians, u.guardianId)) })),
  },
  'admin.erasureRequests': {
    slice: 'account', serverOnly: true, readOnly: true, authorize: p => allow(p, 'admin'),
    run: db => (db.erasureRequests || []).map(r => ({ ...r, guardianName: fullName(byId(db.guardians, r.guardianId)) })),
  },
  /** DPDP access request: a guardian's data as JSON — the principal for anyone, a parent for themself only. Audited. */
  'admin.dataExport': {
    slice: 'export', serverOnly: true, beforeConsent: true,
    load: ([guardianId]) => ({ attendanceAll: true, diaryAll: true, tripsAll: true, importRowsAll: true, exportGuardianId: String(guardianId ?? '') }),
    authorize(p, db, [guardianId]) {
      allow(p, 'admin', 'parent');
      if (p.role === 'parent' && guardianId !== p.guardianId) deny('You can download only your own data');
      if (!byId(db.guardians, guardianId)) fail('NOT_FOUND', 'Guardian not found');
    },
    // the principal's export is the full record; a parent's holds what the parent can see in the app (audit #1)
    run(db, [guardianId], ctx, p) {
      const full = p.role === 'admin';
      appendAudit(db, ctx, { entity: 'guardian', entityId: guardianId, action: 'dataExport', summary: `personal data export generated (${full ? 'full record' : 'as the parent sees it'})` });
      return JSON.stringify(guardianExport(db, guardianId, full ? { full: true } : { full: false, photoOk: sid => photoConsentFor(db, sid) }), null, 2);
    },
  },
  'admin.revokeUser': {
    slice: 'account', serverOnly: true, authorize: p => allow(p, 'admin'),
    run(db, [userId], ctx) {
      const u = (db.appUsers || []).find(x => x.id === userId);
      if (!u) fail('NOT_FOUND', 'User not found');
      if (u.staffId && u.staffId === ctx.actor.id) fail('VALIDATION', 'You cannot revoke your own access');
      u.status = 'revoked';
      appendAudit(db, ctx, { entity: 'appUser', entityId: userId, action: 'revoke', summary: `${u.role} access revoked` });
      return { userId, status: u.status };
    },
  },
  /**
   * Redeem an invite after OTP sign-in. ctx.userId/ctx.userEmail/ctx.inviteCodeHash come from the server.
   * Failed attempts are recorded (and counted) even though the call fails: run returns {failure} instead of throwing.
   */
  'auth.redeemInvite': {
    slice: 'account', serverOnly: true, allowUnlinked: true, beforeConsent: true,
    authorize(p, db, args, ctx) {
      if (p) fail('VALIDATION', 'This account is already linked');
      const recent = (db.auditLog || []).filter(r => r.entity === 'invite' && r.action === 'redeemFailed' && r.actorId === ctx.userId).length;
      if (recent >= 5) deny('Too many failed attempts; ask the school office for a new code');
    },
    run(db, [, childDob], ctx) {
      const failure = message => { appendAudit(db, ctx, { entity: 'invite', entityId: '-', action: 'redeemFailed', summary: message }); return { failure: { code: 'VALIDATION', message } }; };
      const inv = (db.invites || []).find(i => i.codeHash === ctx.inviteCodeHash);
      if (!inv || inv.revokedAt) return failure('Invite code not recognised');
      if (inv.redeemedAt) return failure('This invite code has already been used');
      // per code, whichever accounts tried: guessing dates of birth across many sign-ins does not get past this
      if ((inv.failedAttempts || 0) >= MAX_INVITE_FAILURES) return failure(`This invite code is locked after ${MAX_INVITE_FAILURES} wrong dates of birth; ask the school office for a new code`);
      if (tsToMs(inv.expiresAt) < tsToMs(ctx.now)) return failure('This invite code has expired; ask the school office for a new one');
      const kids = childrenOf(db, inv.guardianId);
      if (!kids.some(k => k.dob === childDob)) {
        inv.failedAttempts = (inv.failedAttempts || 0) + 1;
        return failure("The date of birth does not match any of this guardian's children");
      }
      inv.redeemedAt = ctx.now;
      inv.redeemedBy = ctx.userId;
      const g = byId(db.guardians, inv.guardianId);
      g.email = ctx.userEmail;
      const existing = (db.appUsers || []).find(u => u.id === ctx.userId);
      const link = { id: ctx.userId, role: 'parent', staffId: null, guardianId: inv.guardianId, status: 'active', linkedAt: ctx.now };
      if (existing) Object.assign(existing, link); else db.appUsers.push(link);
      appendAudit(db, ctx, { entity: 'invite', entityId: inv.id, action: 'redeem', summary: `guardian ${inv.guardianId} linked to user ${ctx.userId}` });
      return { guardianId: inv.guardianId, children: kids.map(k => ({ id: k.id, firstName: k.firstName })), inviteId: inv.id };
    },
  },
};

/**
 * May photos of this child be taken and kept? Every guardian of the child who holds live app_account consent for the
 * child also holds live photos consent for the child, at the current notice version — and at least one such guardian
 * exists. Per child: a sibling's consent does not count. (Conservative on purpose; the school may relax it to any one.)
 */
export function photoConsentFor(db, studentId) {
  const s = byId(db.students, studentId);
  if (!s) return false;
  const live = (c, purpose) => c.studentId === studentId && c.purpose === purpose && c.version === CONSENT_VERSION && !c.withdrawnAt;
  const consents = db.consents || [];
  const holders = [...new Set(consents.filter(c => live(c, 'app_account') && (s.guardianIds || []).includes(c.guardianId)).map(c => c.guardianId))];
  return holders.length > 0 && holders.every(g => consents.some(c => c.guardianId === g && live(c, 'photos')));
}

/**
 * {version, purposes:{app_account, push, bus_live, photos}: {given, at}, byChild:{studentId: [purpose]}} — a purpose
 * counts as given when every child has it; byChild lists the live purposes of each child (photos may differ by child).
 */
export function consentStatus(db, p) {
  const purposes = {};
  const liveRow = (sid, purpose) => (db.consents || []).find(c => c.guardianId === p.guardianId && c.studentId === sid && c.purpose === purpose && c.version === CONSENT_VERSION && !c.withdrawnAt);
  for (const purpose of CONSENT_PURPOSES) {
    const rows = p.studentIds.map(sid => liveRow(sid, purpose));
    const given = p.studentIds.length > 0 && rows.every(Boolean);
    purposes[purpose] = { given, at: given ? rows.map(r => r.givenAt).sort()[0] : null };
  }
  const byChild = Object.fromEntries(p.studentIds.map(sid => [sid, CONSENT_PURPOSES.filter(x => liveRow(sid, x))]));
  return { version: CONSENT_VERSION, purposes, byChild };
}

const staffLearning = p => allow(p, 'admin', 'teacher');
function observationOf(db, id) { const o = byId(db.observations, id); if (!o) fail('NOT_FOUND', 'Observation not found'); return o; }
function photoOf(db, id) { const x = byId(db.photos, id); if (!x) fail('NOT_FOUND', 'Photo not found'); return x; }
function reportOf(db, id) { const r = byId(db.reports, id); if (!r) fail('NOT_FOUND', 'Report not found'); return r; }
function planItemOf(db, id) { const r = byId(db.lessonPlans || [], id); if (!r) fail('NOT_FOUND', 'Planned lesson not found'); return r; }
function evaluationOf(db, id) { const r = byId(db.evaluations || [], id); if (!r) fail('NOT_FOUND', 'Progress report not found'); return r; }
/** The principal, or the staff member who took the photo (and still sees the child). */
function takerOf(p, db, id) {
  staffLearning(p);
  const ph = photoOf(db, id);
  O.mustSeeLearner(p, db, ph.studentId);
  if (p.role !== 'admin' && ph.takenBy !== p.staffId) deny('Only the person who took the photo can finish its upload');
  return ph;
}
const LATE_TEXT = {
  late10: { title: 'bus running about 10 minutes late', body: 'The school bus is running about 10 minutes late today. Thank you for your patience.' },
  late20: { title: 'bus running about 20 minutes late', body: 'The school bus is running about 20 minutes late today. Thank you for your patience.' },
  late30: { title: 'bus running about 30 minutes late', body: 'The school bus is running about 30 minutes late or more today. Thank you for your patience.' },
  breakdown: { title: 'bus breakdown', body: 'The school bus has broken down. The children are safe with the staff; the school will call you about the arrangements.' },
};
export const RUNNING_LATE_KINDS = Object.keys(LATE_TEXT);
/** May persona p have the bytes of this notice file? (staged: uploader/principal; attached: who reads the notice) */
function mayReadNoticeFile(p, db, id) {
  allow(p, 'admin', 'accountant', 'teacher', 'parent');
  const f = byId(db.noticeFiles || [], id);
  if (!f || f.status === 'removed') fail('NOT_FOUND', 'File not found');
  if (f.status === 'staged') { if (p.role !== 'admin' && f.uploadedBy !== p.staffId) deny('Not your file'); return f; }
  const n = byId(db.notices, f.noticeId);
  if (!n) fail('NOT_FOUND', 'Notice not found');
  if (STAFF_SEES_ALL.includes(p.role)) return f;
  if (p.role === 'teacher') {
    const ps = M.audiencePrograms(db, n.audience);
    const mine = ps !== null && (ps.length === 0 || ps.some(x => p.programIds.includes(x)) || n.createdBy === p.staffId);
    if (!mine) deny('Not your notice');
    return f;
  }
  const r = db.noticeReceipts.find(x => x.noticeId === n.id && x.guardianId === p.guardianId && (x.studentIds || []).some(sid => p.studentIds.includes(sid)));
  if (!r) deny('This notice was not sent to you');
  if (n.withdrawnAt) fail('NOT_FOUND', 'This notice was withdrawn');
  return f;
}

/** A teacher marks a call only for a family with a child in their programmes (the principal: any family of the notice). */
function callerSeesFamily(p, db, noticeId, guardianId) {
  if (p.role === 'admin') return;
  const r = db.noticeReceipts.find(x => x.noticeId === noticeId && x.guardianId === guardianId);
  if (!r) fail('NOT_FOUND', 'This notice was not sent to that family');
  if (!(r.studentIds || []).some(id => p.studentIds.includes(id))) deny('Not a family of your class');
}
function careRow(db, collection, id, label) {
  const r = byId(db[collection] || [], id);
  if (!r) fail('NOT_FOUND', `${label} not found`);
  return r;
}
const RETENTION_LOAD = { learningAll: true, diaryAll: true, attendanceAll: true };
const CSV_MAX_BYTES = 512 * 1024;

/** The DB slice each command needs on the server, and the collections it may write. */
const BASE = ['academicYears', 'programs', 'students', 'guardians', 'staff', 'routes', 'feeHeads'];
const LEARNING = ['presentations', 'observations', 'photos', 'progressEvents', 'reports'];
const CARE = ['leaveRequests', 'pickupContacts', 'pickups', 'ptmSlots', 'pickupChanges']; // pickupChanges: schema v11
const STAFF_LEAVE = ['leaveTypes', 'staffLeaveRequests', 'leaveAdjustments'];
const MEDICATION = ['medAuthorisations', 'medDoses'];
export const SLICES = {
  ledger: { reads: [...BASE, 'calendarEvents', 'feeStructures', 'invoices', 'payments', 'refunds', 'credits', 'importBatches', 'importRows', 'erasureRequests', 'paymentClaims'],
    writes: ['school', 'counters', 'academicYears', 'students', 'guardians', 'staff', 'feeHeads', 'feeStructures', 'invoices', 'payments', 'refunds', 'credits', 'importBatches', 'erasureRequests', 'paymentClaims'] },
  // noticeFiles (wave 2): attachments, staged by their uploader and bound when a notice is sent or corrected
  // noticeStaffReceipts (schema v10): staff circulars' receipts
  messaging: { reads: [...BASE, 'notices', 'noticeReceipts', 'threads', 'messages', 'noticeFiles', 'noticeStaffReceipts'], writes: ['notices', 'noticeReceipts', 'threads', 'messages', 'noticeFiles', 'noticeStaffReceipts'] },
  calendar: { reads: [...BASE, 'calendarEvents'], writes: ['calendarEvents'] },
  // pickupContacts: a drop records who received the child (someone on the family's list)
  transport: { reads: [...BASE, 'calendarEvents', 'trips', 'pickupContacts'], writes: ['trips'] },
  classroom: { reads: [...BASE, 'calendarEvents', 'attendance', 'diaryEntries'], writes: ['attendance', 'diaryEntries'] },
  people: { reads: [...BASE, 'invoices', 'importBatches'], writes: ['importBatches', 'importRows'] },
  // staff: admin.changeSignInEmail writes the staff member's sign-in email (staff_contacts)
  account: { reads: [...BASE, 'consents', 'invites', 'appUsers', 'erasureRequests', 'photos'], writes: ['staff', 'guardians', 'consents', 'invites', 'appUsers', 'erasureRequests', 'photos'] },
  settlement: { reads: [...BASE, 'invoices', 'payments', 'refunds', 'settlementLines'], writes: ['settlementLines'] },
  export: { reads: [...BASE, 'invoices', 'payments', 'refunds', 'credits', 'notices', 'noticeReceipts', 'threads', 'messages', 'attendance', 'diaryEntries', 'consents',
    'trips', 'appUsers', 'invites', 'erasureRequests', 'importBatches', 'importRows', 'remindersSent', 'pushSubscriptions', 'gatewayOrders', 'gatewayEvents',
    'dataRequests', ...LEARNING, ...CARE, 'evaluations', 'noticeFiles', 'paymentClaims', ...MEDICATION, 'incidents', 'slips', 'slipReplies', 'contactRequests'], writes: [] },
  // erasure scrubs the absence reasons the guardian wrote (leaveRequests)
  erasure: { reads: [...BASE, 'threads', 'messages', 'appUsers', 'invites', 'erasureRequests', 'importBatches', 'importRows', 'dataRequests', 'leaveRequests', 'incidents', 'slipReplies', 'contactRequests', 'pickupChanges'],
    writes: ['guardians', 'messages', 'appUsers', 'invites', 'erasureRequests', 'importRows', 'dataRequests', 'leaveRequests', 'incidents', 'slipReplies', 'contactRequests', 'pickupChanges'] },
  // the data-rights desk (schema v3); erasure also writes it (anonymise closes the guardian's erasure requests)
  rights: { reads: [...BASE, 'dataRequests', 'erasureRequests', 'consents'], writes: ['dataRequests'] },
  // learning records are loaded per child (hints) except for system sweeps; consents are read for the photo rule
  // lessonPlans (schema v11): the weekly planner (planner.give records progress through progress.record); the server loads
  // weeks from 63 days back plus every plan of the learningStudentId child, all with learningAll (migration 0018)
  learning: { reads: [...BASE, 'consents', ...LEARNING, 'lessonPlans'], writes: [...LEARNING, 'lessonPlans'] },
  // the only slice whose command removes rows (retention.purge, system only); persist's allow-list matches PURGEABLE
  retention: { reads: [...BASE, ...LEARNING, 'lessonPlans', 'diaryEntries', 'attendance', 'threads', 'messages', ...CARE, 'evaluations', ...MEDICATION, 'enquiries', 'incidents', 'slipReplies', 'contactRequests'], writes: RT.PURGEABLE },
  // schema v4: absences reported in advance, pick-up people and the pick-up log (loaded whole, except the pick-up log: the
  // last 30 days on the server, all with attendanceAll, migration 0018; a pick-up is recorded at most 7 days late)
  // ptmSlots (wave 2): meeting slots and their bookings; calendarEvents: the meeting each slot belongs to
  care: { reads: [...BASE, ...CARE, 'calendarEvents'], writes: CARE },
  // school set-up (classes, staff, routes and stops); trips are read only to refuse changes under a running bus
  setup: { reads: [...BASE, 'trips'], writes: ['programs', 'staff', 'routes'] },
  // schema v5: the annual Progress Report (evaluations are small: loaded whole; attendance by the evalAttendance hint)
  evaluations: { reads: [...BASE, 'calendarEvents', 'attendance', 'evaluations', 'signatures'], writes: ['evaluations'] },
  signatures: { reads: [...BASE, 'signatures'], writes: ['signatures'] },
  // allergies and medical alerts (students: student_health in SQL)
  health: { reads: [...BASE], writes: ['students'] },
  // schema v6: staff leave (small tables: loaded whole); calendarEvents: leave is counted in working days
  hr: { reads: [...BASE, 'calendarEvents', ...STAFF_LEAVE], writes: STAFF_LEAVE },
  // schema v7: medicines a family authorises and the doses staff record; staff documents (small tables: loaded whole)
  medication: { reads: [...BASE, ...MEDICATION], writes: MEDICATION },
  staffDocs: { reads: [...BASE, 'staffDocuments'], writes: ['staffDocuments'] },
  // schema v8: admissions enquiries (office only) and the inventory (small tables: loaded whole)
  admissions: { reads: [...BASE, 'enquiries'], writes: ['enquiries'] },
  inventory: { reads: [...BASE, 'inventoryItems', 'inventoryMovements'], writes: ['inventoryItems', 'inventoryMovements'] },
  // schema v9 (Phase 5; small tables: loaded whole): incident reports; permission slips and their answers (calendar events
  // to link one); the weekly menu; staff attendance and cover (approved staff leave and the calendar decide working days)
  incidents: { reads: [...BASE, 'incidents'], writes: ['incidents'] },
  slips: { reads: [...BASE, 'calendarEvents', 'slips', 'slipReplies'], writes: ['slips', 'slipReplies'] },
  menu: { reads: [...BASE, 'menuWeeks'], writes: ['menuWeeks'] },
  staffAttendance: { reads: [...BASE, 'calendarEvents', 'staffLeaveRequests', 'staffAttendance', 'coverAssignments'], writes: ['staffAttendance', 'coverAssignments'] },
  // schema v10: a parent's request to change their own contact details; approving it writes the guardian (people.updateGuardian)
  contacts: { reads: [...BASE, 'contactRequests'], writes: ['contactRequests', 'guardians'] },
};
/** Server-only collections (not part of the Db document; consents joined it in schema v2). */
export const SERVER_COLLECTIONS = ['invites', 'appUsers', 'erasureRequests', 'importBatches', 'importRows', 'settlementLines', 'remindersSent', 'pushSubscriptions', 'gatewayOrders', 'gatewayEvents'];

/**
 * Other slices whose revision must also be checked (and moved) when a command of slice `primary` changes these
 * collections: every slice that writes one of them, so two slices can never overwrite each other's copy of the
 * same row (finding 13). A staff change also moves app_users (role), which the account slice writes.
 * Transport is guarded per route and shares no collection with any other slice.
 */
export function guardSlices(primary, changedCollections) {
  const changed = new Set(changedCollections);
  const out = new Set();
  for (const [name, sl] of Object.entries(SLICES)) {
    if (name === primary || name === 'transport') continue;
    if (sl.writes.some(w => changed.has(w))) out.add(name);
  }
  if (changed.has('staff') && primary !== 'account') out.add('account');
  return [...out].sort();
}

/**
 * The server-side parent persona for a command: only children whose guardian has current app_account consent for
 * them (finding 6). Commands marked beforeConsent use the full persona.
 */
export function consentScopedPersona(db, p, consents) {
  const ok = new Set((consents || []).filter(c => c.guardianId === p.guardianId && c.purpose === 'app_account' && c.version === CONSENT_VERSION && !c.withdrawnAt).map(c => c.studentId));
  const studentIds = p.studentIds.filter(id => ok.has(id));
  return { ...p, studentIds, activeStudentIds: (p.activeStudentIds || []).filter(id => ok.has(id)),
    programIds: [...new Set(studentIds.map(id => byId(db.students, id)?.programId).filter(Boolean))] };
}

/** Revision key: transport is guarded per route so two buses never conflict with each other. */
export function revKey(name, db, args) {
  const cmd = COMMANDS[name];
  if (cmd.slice !== 'transport') return cmd.slice;
  const routeId = name === 'transport.startTrip' ? args[0]?.routeId : byId(db.trips, args[0])?.routeId;
  return `transport:${routeId || '-'}`;
}

/**
 * Run one command against a draft db (both modes). Throws DomainError on refusal; returns run's result.
 * @param {object} p  persona (null only for allowUnlinked commands)
 */
export function execute(name, db, args, ctx, p) {
  const cmd = COMMANDS[name];
  if (!cmd) fail('NOT_FOUND', `Unknown command: ${name}`);
  if (!p && !cmd.allowUnlinked) deny('Sign in first');
  cmd.authorize(p, db, args, ctx);
  return cmd.run(db, args, ctx, p);
}
