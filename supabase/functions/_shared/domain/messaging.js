// Notices (broadcast with per-guardian receipts) and parent ↔ staff threads.

import { fail, newId } from './ids.js';
import { byId, mustGet, activeStudents, fullName, guardiansOf } from './people.js';
import { appendAudit } from './audit.js';
import { tsToMs } from './dates.js';

const STAFF_ROLES = ['admin', 'teacher', 'accountant', 'driver'];

/**
 * Audience → Map(guardianId → studentIds concerned). One entry per guardian even when siblings
 * fall in two targeted programs; a student with two guardians yields two entries.
 */
export function resolveAudience(db, audience) {
  let students;
  if (!audience || !audience.scope) fail('VALIDATION', 'Audience is required');
  if (audience.scope === 'school') students = activeStudents(db);
  else if (audience.scope === 'program') {
    const ids = audience.programIds || [];
    if (!ids.length) fail('VALIDATION', 'Choose at least one program');
    for (const p of ids) if (!byId(db.programs, p)) fail('VALIDATION', `Unknown program: ${p}`);
    students = activeStudents(db).filter(s => ids.includes(s.programId));
  } else if (audience.scope === 'students') {
    const ids = audience.studentIds || [];
    if (!ids.length) fail('VALIDATION', 'Choose at least one child');
    students = ids.map(id => mustGet(db, 'students', id, 'Student')).filter(s => s.status === 'active');
  } else if (audience.scope === 'staff') { // a staff circular (schema v10) reaches staff, never a family
    return new Map();
  } else if (audience.scope === 'route') { // the families of the children who ride these bus routes (wave 2, #85)
    const ids = audience.routeIds || [];
    if (!ids.length) fail('VALIDATION', 'Choose at least one bus route');
    for (const r of ids) if (!byId(db.routes, r)) fail('VALIDATION', `Unknown route: ${r}`);
    students = activeStudents(db).filter(s => ids.includes(s.routeId));
  } else fail('VALIDATION', `Unknown audience scope: ${audience.scope}`);
  const map = new Map();
  for (const s of students) {
    for (const g of guardiansOf(db, s.id)) {
      if (!map.has(g.id)) map.set(g.id, []);
      map.get(g.id).push(s.id);
    }
  }
  return map;
}

/** Program ids an audience touches (used for teacher scoping). Empty array = whole school. A bus-route audience is the
 * principal's and the driver's: it touches no programme a teacher manages (null). */
export function audiencePrograms(db, audience) {
  if (audience.scope === 'school') return [];
  if (audience.scope === 'route' || audience.scope === 'staff') return null;
  if (audience.scope === 'program') return [...audience.programIds];
  return [...new Set(audience.studentIds.map(id => byId(db.students, id)?.programId).filter(Boolean))];
}

export const NOTICE_REASON_MAX = 200;

// ---------------- staff circulars (schema v10) ----------------
// audience {scope:'staff', roles?:['teacher','accountant','driver']}: the principal only. No roles = every active staff
// member but the sender. Receipts per staff member in noticeStaffReceipts (id `nsr-<noticeId>-<staffId>`); parents never
// see a circular (it has no family receipt; RLS reads a family's notices through their receipts only). Kept like staff
// records: never in a family's export, never under the families' retention periods.
export const CIRCULAR_ROLES = ['teacher', 'accountant', 'driver'];
export const isStaffCircular = n => !!n && !!n.audience && n.audience.scope === 'staff';
export const staffReceiptId = (noticeId, staffId) => `nsr-${noticeId}-${staffId}`;

/** The staff a circular reaches: active staff in the chosen roles (none chosen: every active staff member but the sender). */
export function resolveStaffAudience(db, audience, senderStaffId = null) {
  const roles = audience.roles;
  if (roles !== undefined && roles !== null) {
    if (!Array.isArray(roles) || !roles.length) fail('VALIDATION', 'Choose at least one staff role, or none for all staff');
    for (const r of roles) if (!CIRCULAR_ROLES.includes(r)) fail('VALIDATION', `Unknown staff role: ${r}`);
  }
  return db.staff.filter(s => s.active !== false && s.id !== senderStaffId && (roles ? roles.includes(s.role) : true)).map(s => s.id);
}

// ---------------- scheduled notices (schema v10) ----------------
// A notice may carry sendAt (an IST date and time on a quarter hour, in the future). Until it goes out it is a scheduled
// draft: no receipts, readable only by its author and principals (RLS 0016); the author or a principal edits or cancels
// it. notices.sendDue (cron-trips every 15 minutes; the demo on load and on the notices screen) sends every draft whose
// sendAt has come, exactly once: receipts, sentAt, push as a normal send. Urgent notices are never scheduled.
export const SCHEDULE_STEP_MIN = 15;
export const isScheduledDraft = n => !!n && !!n.sendAt && !n.sentAt;
const LOCAL_DT = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;

/** 'YYYY-MM-DDTHH:MM' (IST wall time) → ISO instant; on a quarter hour and after now. */
export function scheduleInstant(local, now) {
  const m = LOCAL_DT.exec(String(local ?? ''));
  if (!m) fail('VALIDATION', 'Choose the date and time to send it');
  if (Number(m[3]) % SCHEDULE_STEP_MIN !== 0) fail('VALIDATION', 'Choose a time on the quarter hour (:00, :15, :30, :45)');
  const ms = tsToMs(`${local}:00+05:30`);
  if (ms === null) fail('VALIDATION', 'Choose a real date and time');
  if (ms <= tsToMs(now)) fail('VALIDATION', 'Choose a time in the future');
  return new Date(ms).toISOString();
}

function checkNoticeFields({ title, body, audience, urgent }, scheduled) {
  if (!title || !String(title).trim()) fail('VALIDATION', 'Title is required');
  if (!body || !String(body).trim()) fail('VALIDATION', 'Message body is required');
  if (!audience || !audience.scope) fail('VALIDATION', 'Audience is required');
  if (urgent === true && scheduled) fail('VALIDATION', 'An urgent notice goes now; it cannot be scheduled');
  if (urgent === true && audience.scope === 'staff') fail('VALIDATION', 'Urgent is for families; send the staff circular as important instead');
}

/** Receipts for a notice going out now (families by guardian, or staff by staff member); returns the recipient count. */
function deliverNotice(db, notice) {
  if (isStaffCircular(notice)) {
    const ids = resolveStaffAudience(db, notice.audience, notice.createdBy);
    if (!Array.isArray(db.noticeStaffReceipts)) db.noticeStaffReceipts = [];
    for (const staffId of ids) db.noticeStaffReceipts.push({ id: staffReceiptId(notice.id, staffId), noticeId: notice.id, staffId, readAt: null, ackAt: null });
    return ids.length;
  }
  const recipients = resolveAudience(db, notice.audience);
  for (const [guardianId, studentIds] of recipients) {
    db.noticeReceipts.push({ noticeId: notice.id, guardianId, studentIds, readAt: null, ackAt: null });
  }
  return recipients.size;
}

function recipientCount(db, audience, senderStaffId) {
  return audience.scope === 'staff' ? resolveStaffAudience(db, audience, senderStaffId).length : resolveAudience(db, audience).size;
}
const noOne = audience => (audience.scope === 'staff' ? 'This audience has no staff' : 'This audience has no guardians');

export function sendNotice(db, { title, body, audience, requiresAck = false, important = false, urgent = false, sendAt = null }, ctx) {
  const scheduling = sendAt !== null && sendAt !== undefined && sendAt !== '';
  checkNoticeFields({ title, body, audience, urgent }, scheduling);
  const scheduled = scheduling ? scheduleInstant(sendAt, ctx.now) : null;
  if (recipientCount(db, audience, ctx.actor.id) === 0) fail('VALIDATION', noOne(audience));
  const notice = {
    id: newId('ntc'), title: String(title).trim(), body: String(body), audience: structuredClone(audience),
    requiresAck: !!requiresAck, important: !!important || urgent === true, createdBy: ctx.actor.id, createdAt: ctx.now,
    ...(urgent === true ? { urgent: true } : {}),
    ...(scheduled ? { sendAt: scheduled, sentAt: null, cancelledAt: null, cancelledBy: null } : {}),
  };
  db.notices.push(notice);
  if (scheduled) {
    // entity scheduledNotice: the principal's alone in the audit log (0016), so no other staff member learns a draft exists
    appendAudit(db, ctx, { entity: 'scheduledNotice', entityId: notice.id, action: 'schedule', summary: `audience ${audience.scope}, sends ${scheduled}` });
    return notice;
  }
  const n = deliverNotice(db, notice);
  appendAudit(db, ctx, { entity: 'notice', entityId: notice.id, action: 'send', summary: `audience ${audience.scope}, ${n} ${audience.scope === 'staff' ? 'staff' : 'guardians'}` });
  return notice;
}

function draftOf(db, id) {
  const n = mustGet(db, 'notices', id, 'Notice');
  if (!n.sendAt) fail('VALIDATION', 'This notice was not scheduled');
  if (n.sentAt) fail('VALIDATION', 'This notice has already gone out');
  if (n.cancelledAt) fail('VALIDATION', 'This scheduled notice was cancelled');
  return n;
}

/** editScheduled(id, {title?, body?, audience?, requiresAck?, important?, sendAt?}) — before it goes out. */
export function editScheduledNotice(db, id, patch = {}, ctx) {
  const n = draftOf(db, id);
  const next = {
    title: patch.title === undefined ? n.title : patch.title, body: patch.body === undefined ? n.body : patch.body,
    audience: patch.audience === undefined ? n.audience : patch.audience, urgent: patch.urgent,
  };
  checkNoticeFields(next, true);
  if ((next.audience.scope === 'staff') !== isStaffCircular(n)) fail('VALIDATION', 'A family notice and a staff circular cannot be turned into each other');
  const sendAt = patch.sendAt === undefined ? n.sendAt : scheduleInstant(patch.sendAt, ctx.now);
  if (recipientCount(db, next.audience, n.createdBy) === 0) fail('VALIDATION', noOne(next.audience));
  Object.assign(n, { title: String(next.title).trim(), body: String(next.body), audience: structuredClone(next.audience), sendAt,
    ...(patch.requiresAck !== undefined ? { requiresAck: !!patch.requiresAck } : {}), ...(patch.important !== undefined ? { important: !!patch.important } : {}),
    editedAt: ctx.now, editedBy: ctx.actor.id });
  appendAudit(db, ctx, { entity: 'scheduledNotice', entityId: n.id, action: 'edit', summary: `sends ${sendAt}` });
  return n;
}

/** cancelScheduled(id) — the draft never goes out; it stays visible to its author and principals, marked cancelled. */
export function cancelScheduledNotice(db, id, ctx) {
  const n = draftOf(db, id);
  Object.assign(n, { cancelledAt: ctx.now, cancelledBy: ctx.actor.id });
  appendAudit(db, ctx, { entity: 'scheduledNotice', entityId: n.id, action: 'cancel', summary: 'scheduled notice cancelled' });
  return n;
}

/** The drafts due at ctx.now, each sent once (a rerun finds none): {count, sent:[notice]}. */
export function sendDueNotices(db, ctx) {
  const nowMs = tsToMs(ctx.now);
  const due = db.notices.filter(n => isScheduledDraft(n) && !n.cancelledAt && tsToMs(n.sendAt) <= nowMs)
    .sort((a, b) => (a.sendAt < b.sendAt ? -1 : a.sendAt > b.sendAt ? 1 : 0));
  const sent = [];
  for (const n of due) {
    // createdAt becomes the moment it went out (lists, the call list and parents read createdAt as "sent"); the draft's
    // own creation time is kept in draftedAt
    Object.assign(n, { draftedAt: n.createdAt, createdAt: ctx.now, sentAt: ctx.now });
    const count = deliverNotice(db, n);
    appendAudit(db, ctx, { entity: 'notice', entityId: n.id, action: 'send', summary: `scheduled; audience ${n.audience.scope}, ${count} ${isStaffCircular(n) ? 'staff' : 'guardians'}` });
    sent.push(n);
  }
  return { count: sent.length, sent };
}

/** A staff member's circulars, each with their receipt. */
export function noticesForStaff(db, staffId) {
  return (db.noticeStaffReceipts || []).filter(r => r.staffId === staffId)
    .map(r => ({ ...byId(db.notices, r.noticeId), receipt: { ...r } })).filter(n => n.id);
}

function staffReceiptFor(db, noticeId, staffId) {
  const r = (db.noticeStaffReceipts || []).find(x => x.noticeId === noticeId && x.staffId === staffId);
  if (!r) fail('NOT_FOUND', 'This circular was not sent to you');
  return r;
}
export function markStaffNoticeRead(db, noticeId, staffId, ctx) {
  const r = staffReceiptFor(db, noticeId, staffId);
  if (!r.readAt) r.readAt = ctx.now;
  return r;
}
export function acknowledgeStaffNotice(db, noticeId, staffId, ctx) {
  const n = mustGet(db, 'notices', noticeId, 'Notice');
  if (!n.requiresAck) fail('VALIDATION', 'This notice does not ask for acknowledgement');
  const r = staffReceiptFor(db, noticeId, staffId);
  if (!r.readAt) r.readAt = ctx.now;
  if (!r.ackAt) {
    r.ackAt = ctx.now;
    appendAudit(db, ctx, { entity: 'notice', entityId: noticeId, action: 'acknowledge', summary: `staff ${staffId}` });
  }
  return r;
}
/** Who a circular reached and who has read / acknowledged it (the principal). */
export function staffCircularReport(db, noticeId) {
  mustGet(db, 'notices', noticeId, 'Notice');
  const rows = (db.noticeStaffReceipts || []).filter(r => r.noticeId === noticeId).map(r => {
    const s = byId(db.staff, r.staffId);
    return { staffId: r.staffId, name: fullName(s), role: s ? s.role : null, readAt: r.readAt, ackAt: r.ackAt };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { counts: { recipients: rows.length, read: rows.filter(r => r.readAt).length, acknowledged: rows.filter(r => r.ackAt).length }, rows };
}

function receiptFor(db, noticeId, guardianId) {
  const r = db.noticeReceipts.find(x => x.noticeId === noticeId && x.guardianId === guardianId);
  if (!r) fail('NOT_FOUND', 'This notice was not sent to you');
  return r;
}

export function markNoticeRead(db, noticeId, guardianId, ctx) {
  const r = receiptFor(db, noticeId, guardianId);
  if (!r.readAt) r.readAt = ctx.now;
  return r;
}

export function acknowledgeNotice(db, noticeId, guardianId, ctx) {
  const n = mustGet(db, 'notices', noticeId, 'Notice');
  if (!n.requiresAck) fail('VALIDATION', 'This notice does not ask for acknowledgement');
  const r = receiptFor(db, noticeId, guardianId);
  if (!r.readAt) r.readAt = ctx.now;
  if (!r.ackAt) {
    r.ackAt = ctx.now;
    appendAudit(db, ctx, { entity: 'notice', entityId: noticeId, action: 'acknowledge', summary: `guardian ${guardianId}` });
  }
  return r;
}

// ---------------- urgent notices: the call list (batch 2) ----------------
// An urgent notice (always important, always pushed) gets a call list: 30 minutes after sending, the sender sees the
// families who have not read it and marks each one called (receipt.calledAt / calledBy).
export const CALL_LIST_AFTER_MIN = 30;
/** When the call list of notice n opens (ISO), or its createdAt for an ordinary notice. */
export function callListFrom(n) {
  if (!n.urgent) return n.createdAt;
  return new Date(tsToMs(n.createdAt) + CALL_LIST_AFTER_MIN * 60000).toISOString();
}

/** markCalled(noticeId, guardianId, on): on = true stamps calledAt/calledBy; false clears them. */
export function markNoticeCalled(db, noticeId, guardianId, on, ctx) {
  const n = mustGet(db, 'notices', noticeId, 'Notice');
  if (!n.urgent) fail('VALIDATION', 'Only an urgent notice has a call list');
  if (n.withdrawnAt) fail('VALIDATION', 'This notice was withdrawn');
  const r = db.noticeReceipts.find(x => x.noticeId === noticeId && x.guardianId === guardianId);
  if (!r) fail('NOT_FOUND', 'This notice was not sent to that family');
  if (on) {
    if (r.readAt) fail('VALIDATION', 'This family has already read the notice');
    if (tsToMs(ctx.now) < tsToMs(callListFrom(n))) fail('VALIDATION', `The call list opens ${CALL_LIST_AFTER_MIN} minutes after sending`);
    Object.assign(r, { calledAt: ctx.now, calledBy: ctx.actor.id });
  } else {
    Object.assign(r, { calledAt: null, calledBy: null });
  }
  appendAudit(db, ctx, { entity: 'notice', entityId: noticeId, action: on ? 'markCalled' : 'unmarkCalled', summary: `guardian ${guardianId}` });
  return r;
}

export function noticeRecipients(db, noticeId) {
  mustGet(db, 'notices', noticeId, 'Notice');
  return db.noticeReceipts.filter(r => r.noticeId === noticeId).map(r => ({
    guardianId: r.guardianId,
    guardianName: fullName(byId(db.guardians, r.guardianId)),
    studentIds: [...r.studentIds],
    readAt: r.readAt,
    ackAt: r.ackAt,
  }));
}

/** Counts are per guardian (receipt), never per child. */
export function noticeStats(db, noticeId) {
  const rs = [...db.noticeReceipts, ...(db.noticeStaffReceipts || [])].filter(r => r.noticeId === noticeId);
  return { recipientCount: rs.length, readCount: rs.filter(r => r.readAt).length, ackCount: rs.filter(r => r.ackAt).length };
}

export function noticesForGuardian(db, guardianId) {
  const mine = db.noticeReceipts.filter(r => r.guardianId === guardianId);
  return mine.map(r => ({ ...byId(db.notices, r.noticeId), receipt: { ...r } })).filter(n => n.id);
}

/** Teacher sees school-wide notices plus those touching any of their programs (never a bus-route notice or a staff
 * circular: their own circulars come from noticesForStaff). A scheduled draft only when they wrote it (staffId). */
export function noticesForPrograms(db, programIds, staffId = null) {
  return db.notices.filter(n => {
    if (isScheduledDraft(n)) return staffId !== null && n.createdBy === staffId && audiencePrograms(db, n.audience) !== null;
    const ps = audiencePrograms(db, n.audience);
    return ps !== null && (ps.length === 0 || ps.some(p => programIds.includes(p)));
  });
}

const reasonText = reason => {
  const why = String(reason ?? '').trim().replace(/\s+/g, ' ');
  if (!why) fail('VALIDATION', 'Give the reason');
  if (why.length > NOTICE_REASON_MAX) fail('VALIDATION', `The reason must be at most ${NOTICE_REASON_MAX} characters`);
  return why;
};

/**
 * correct(noticeId, {title?, body?, reason}) — fix a sent notice; what it said before is kept in history (oldest first),
 * correctedAt shows parents that it changed. Receipts (read, acknowledged) stay as they were.
 */
export function correctNotice(db, noticeId, { title, body, reason } = {}, ctx) {
  const n = mustGet(db, 'notices', noticeId, 'Notice');
  if (isScheduledDraft(n)) fail('VALIDATION', 'This notice has not gone out yet: edit it instead');
  if (n.withdrawnAt) fail('VALIDATION', 'This notice was withdrawn');
  const why = reasonText(reason);
  const t = title === undefined ? n.title : String(title).trim();
  const b = body === undefined ? n.body : String(body);
  if (!t) fail('VALIDATION', 'Title is required');
  if (!b.trim()) fail('VALIDATION', 'Message body is required');
  n.history = [...(n.history || []), { title: n.title, body: n.body, at: n.correctedAt || n.createdAt, by: n.correctedBy || n.createdBy, reason: why }];
  Object.assign(n, { title: t, body: b, correctedAt: ctx.now, correctedBy: ctx.actor.id });
  appendAudit(db, ctx, { entity: 'notice', entityId: n.id, action: 'correct', summary: `notice corrected (${n.history.length} earlier version(s) kept)` });
  return n;
}

/** withdraw(noticeId, reason) — the notice stays, marked withdrawn for parents (its files are no longer served to them). */
export function withdrawNotice(db, noticeId, reason, ctx) {
  const n = mustGet(db, 'notices', noticeId, 'Notice');
  if (isScheduledDraft(n)) fail('VALIDATION', 'This notice has not gone out yet: cancel it instead');
  if (n.withdrawnAt) fail('VALIDATION', 'This notice was already withdrawn');
  Object.assign(n, { withdrawnAt: ctx.now, withdrawnBy: ctx.actor.id, withdrawReason: reasonText(reason) });
  appendAudit(db, ctx, { entity: 'notice', entityId: n.id, action: 'withdraw', summary: 'notice withdrawn' });
  return n;
}

/**
 * Who has not read / not acknowledged a notice (#86), per guardian: {counts:{recipients, read, acknowledged},
 * notRead:[row], notAcknowledged:[row]}, row = {guardianId, guardianName, phone|null, studentIds}. phone only when withPhone.
 */
export function unreadReport(db, noticeId, { withPhone = false, studentFilter = null } = {}) {
  const n = mustGet(db, 'notices', noticeId, 'Notice');
  const rows = db.noticeReceipts.filter(r => r.noticeId === noticeId).map(r => {
    const g = byId(db.guardians, r.guardianId);
    return { guardianId: r.guardianId, guardianName: fullName(g), phone: withPhone && g ? g.phone || null : null,
      studentIds: studentFilter ? r.studentIds.filter(studentFilter) : [...r.studentIds], readAt: r.readAt, ackAt: r.ackAt,
      calledAt: r.calledAt || null, calledBy: r.calledBy || null };
  }).filter(r => r.studentIds.length);
  const strip = ({ readAt, ackAt, ...x }) => x;
  return {
    counts: { recipients: rows.length, read: rows.filter(r => r.readAt).length, acknowledged: rows.filter(r => r.ackAt).length },
    notRead: rows.filter(r => !r.readAt).map(strip),
    notAcknowledged: n.requiresAck ? rows.filter(r => !r.ackAt).map(strip) : [],
  };
}

// ---------------- threads ----------------

const side = role => (role === 'parent' ? 'parent' : 'staff');

/**
 * Who a conversation is with (#11): 'teacher' (the child's programme; the default), 'accountant' (fees: the accountant and
 * the principal read it) or 'principal' (the principal only). Teachers never read the office's conversations.
 */
export const THREAD_TARGETS = ['teacher', 'accountant', 'principal'];
export const threadTarget = t => t.to || 'teacher';

export function openThread(db, { guardianId, studentId, subject, body, to = 'teacher' }, ctx) {
  if (!THREAD_TARGETS.includes(to)) fail('VALIDATION', `Unknown recipient: ${to}`);
  const g = mustGet(db, 'guardians', guardianId, 'Guardian');
  const s = mustGet(db, 'students', studentId, 'Student');
  if (!g.studentIds.includes(s.id) || !s.guardianIds.includes(g.id)) fail('VALIDATION', 'Guardian is not linked to this child');
  if (!subject || !String(subject).trim()) fail('VALIDATION', 'Subject is required');
  if (!body || !String(body).trim()) fail('VALIDATION', 'Message is required');
  const thread = { id: newId('thr'), guardianId, studentId, programId: s.programId, subject: String(subject).trim(), status: 'open', createdAt: ctx.now, ...(to !== 'teacher' ? { to } : {}) };
  db.threads.push(thread);
  const message = pushMessage(db, thread, body, ctx);
  return { thread, messages: [message] };
}

function pushMessage(db, thread, body, ctx) {
  if (!body || !String(body).trim()) fail('VALIDATION', 'Message is required');
  if (![...STAFF_ROLES, 'parent'].includes(ctx.actor.role)) fail('NOT_ALLOWED', 'Unknown sender role');
  const m = { id: newId('msg'), threadId: thread.id, senderRole: ctx.actor.role, senderId: ctx.actor.id, body: String(body), sentAt: ctx.now, readAt: null };
  db.messages.push(m);
  return m;
}

export function replyThread(db, threadId, body, ctx) {
  const t = mustGet(db, 'threads', threadId, 'Thread');
  if (t.status === 'closed') fail('VALIDATION', 'This conversation is closed');
  return pushMessage(db, t, body, ctx);
}

/** Marks messages from the OTHER side as read. The sender's own view never marks read. */
export function markThreadRead(db, threadId, ctx) {
  mustGet(db, 'threads', threadId, 'Thread');
  const me = side(ctx.actor.role);
  let n = 0;
  for (const m of db.messages) {
    if (m.threadId === threadId && !m.readAt && side(m.senderRole) !== me) { m.readAt = ctx.now; n++; }
  }
  return n;
}

export function closeThread(db, threadId, ctx) {
  const t = mustGet(db, 'threads', threadId, 'Thread');
  t.status = 'closed';
  appendAudit(db, ctx, { entity: 'thread', entityId: threadId, action: 'close', summary: 'closed' });
  return t;
}

export function threadMessages(db, threadId) {
  return db.messages.filter(m => m.threadId === threadId).sort((a, b) => (a.sentAt < b.sentAt ? -1 : a.sentAt > b.sentAt ? 1 : 0));
}

/** Thread summary for lists; unreadCount is from the viewer's side. */
export function threadView(db, t, viewerRole) {
  const msgs = threadMessages(db, t.id);
  const me = side(viewerRole);
  return {
    ...t,
    guardianName: fullName(byId(db.guardians, t.guardianId)),
    studentName: fullName(byId(db.students, t.studentId)),
    programName: byId(db.programs, t.programId)?.name ?? '—',
    lastMessage: msgs.length ? msgs[msgs.length - 1] : null,
    messageCount: msgs.length,
    unreadCount: msgs.filter(m => !m.readAt && side(m.senderRole) !== me).length,
  };
}
