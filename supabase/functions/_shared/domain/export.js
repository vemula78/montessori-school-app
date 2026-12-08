// DPDP access request: everything the app holds about one guardian and their children, as plain data.
// Bus positions are the bus's, not the family's, and are not included (the children's own boarding/drop-off events
// are); other families never appear. Server-only collections (sign-in links, invites, erasure requests, reminders,
// push devices, payment orders, raw import rows) are present in the real app and empty in the demo.
// Learning records (owner decision, audit #1): the principal's export ({full:true}) is the child's whole record — every
// observation, photo metadata (the bytes stay in the app), progress events, every report. A parent's own export holds
// what the parent can see in the app: shared observations, metadata of ready photos of those while photo consent holds
// (photoOk), published reports; no progress events, no unshared notes, no draft reports (learningNote says how to ask).

import { fail } from './ids.js';
import { byId, childrenOf } from './people.js';
import { invoiceAmounts } from './fees.js';
import { normalisePhone } from './import-people.js';

/** @param {{full?:boolean, photoOk?:(studentId:string)=>boolean}} [opts]  default: the parent's view, no photos */
export function guardianExport(db, guardianId, { full = false, photoOk = () => false } = {}) {
  const g = byId(db.guardians, guardianId);
  if (!g) fail('NOT_FOUND', 'Guardian not found');
  const kids = childrenOf(db, guardianId);
  const ids = new Set(kids.map(k => k.id));
  const mine = x => ids.has(x.studentId);
  const threads = db.threads.filter(t => t.guardianId === guardianId);
  const threadIds = new Set(threads.map(t => t.id));
  const receipts = db.noticeReceipts.filter(r => r.guardianId === guardianId);
  const noticeIds = new Set(receipts.map(r => r.noticeId));
  const sharedObs = new Set((db.observations || []).filter(o => ids.has(o.studentId) && o.sharedAt).map(o => o.id));
  return {
    exportedFor: guardianId,
    note: 'Personal data held by the school app for this guardian and their children. Fee records are retained as the law requires.',
    guardian: { id: g.id, firstName: g.firstName, lastName: g.lastName, relation: g.relation, phone: g.phone, email: g.email, altPhone: g.altPhone ?? '', address: g.address ?? '' },
    children: kids.map(k => ({ id: k.id, firstName: k.firstName, lastName: k.lastName, dob: k.dob, admissionNo: k.admissionNo, programId: k.programId, status: k.status, routeId: k.routeId, stopId: k.stopId, healthNotes: k.healthNotes ?? null, healthAlerts: k.healthAlerts ?? null, level: k.level ?? null })),
    invoices: db.invoices.filter(mine).map(i => ({ ...i, ...invoiceAmounts(db, i) })),
    payments: db.payments.filter(mine),
    refunds: db.refunds.filter(r => ids.has(byId(db.payments, r.paymentId)?.studentId)),
    credits: db.credits.filter(mine),
    notices: db.notices.filter(n => noticeIds.has(n.id)).map(n => ({ id: n.id, title: n.title, body: n.body, createdAt: n.createdAt, receipt: receipts.find(r => r.noticeId === n.id),
      ...(n.correctedAt ? { correctedAt: n.correctedAt } : {}), ...(n.withdrawnAt ? { withdrawnAt: n.withdrawnAt } : {}),
      attachments: (db.noticeFiles || []).filter(f => f.noticeId === n.id && f.status === 'attached').map(f => ({ name: f.name, mime: f.mime, bytes: f.bytes })) })),
    threads: threads.map(t => ({ ...t, messages: db.messages.filter(m => m.threadId === t.id) })),
    attendance: db.attendance.filter(mine),
    absencesReported: (db.leaveRequests || []).filter(mine),
    pickupPeople: (db.pickupContacts || []).filter(mine),
    pickups: (db.pickups || []).filter(mine),
    // schema v11: pick-up changes the family sent for a day (the weekly lesson planner is staff working notes: not exported)
    pickupChanges: (db.pickupChanges || []).filter(mine),
    diary: db.diaryEntries.filter(mine),
    observations: (db.observations || []).filter(o => mine(o) && (full || o.sharedAt)),
    photos: (db.photos || []).filter(x => mine(x) && (full || (x.status === 'ready' && sharedObs.has(x.observationId) && photoOk(x.studentId)))).map(x => ({ id: x.id, observationId: x.observationId, studentId: x.studentId, status: x.status, bytes: x.bytes,
      width: x.width, height: x.height, createdAt: x.createdAt, readyAt: x.readyAt, deleteReason: x.deleteReason ?? null, objectDeletedAt: x.objectDeletedAt ?? null })),
    photosNote: 'Photo files are not inside this export; the school can show or hand over the photos that are still kept.',
    progressEvents: full ? (db.progressEvents || []).filter(mine) : [],
    reports: (db.reports || []).filter(r => mine(r) && (full || r.status === 'published')),
    progressReports: (db.evaluations || []).filter(e => mine(e) && (full || e.status === 'published')),
    upiPaymentsReported: (db.paymentClaims || []).filter(mine),
    // schema v7: the medicines the family authorised and every dose recorded (parents see the full log in the app too)
    medicinesAuthorised: (db.medAuthorisations || []).filter(mine),
    medicineDoses: (db.medDoses || []).filter(mine),
    // schema v9: incident reports shared with the family (the principal's export: every report), and the family's answers
    // to permission slips / RSVPs with the request each answers
    incidentReports: (db.incidents || []).filter(r => mine(r) && (full || r.sharedAt)),
    permissionSlipAnswers: (db.slipReplies || []).filter(mine).map(r => { const s = byId(db.slips || [], r.slipId); return { ...r, request: s ? { title: s.title, kind: s.kind, eventDate: s.eventDate, replyBy: s.replyBy } : null }; }),
    // schema v10: the guardian's requests to change their contact details (kept 90 days after the decision)
    contactRequests: (db.contactRequests || []).filter(r => r.guardianId === guardianId),
    meetingBookings: (db.ptmSlots || []).filter(x => x.booking && ids.has(x.booking.studentId)).map(x => ({ slotId: x.id, eventId: x.eventId, date: x.date, start: x.start, end: x.end, studentId: x.booking.studentId, bookedAt: x.booking.bookedAt })),
    ...(full ? {} : { learningNote: 'Notes the teacher has not shared, progress records and draft reports (termly and annual) are given by the principal on a written request.' }),
    consents: (db.consents || []).filter(c => c.guardianId === guardianId),
    messagesCounted: db.messages.filter(m => threadIds.has(m.threadId)).length,
    transportEvents: (db.trips || []).flatMap(t => (t.childEvents || []).filter(e => ids.has(e.studentId))
      .map(e => ({ tripId: t.id, date: t.date, routeId: t.routeId, direction: t.direction, studentId: e.studentId, stopId: e.stopId, type: e.type, ts: e.ts }))),
    account: (db.appUsers || []).filter(u => u.guardianId === guardianId).map(u => ({ userId: u.id, role: u.role, status: u.status, linkedAt: u.linkedAt ?? null })),
    invites: (db.invites || []).filter(i => i.guardianId === guardianId)
      .map(i => ({ id: i.id, createdAt: i.createdAt ?? null, expiresAt: i.expiresAt, redeemedAt: i.redeemedAt, revokedAt: i.revokedAt, failedAttempts: i.failedAttempts || 0 })),
    erasureRequests: (db.erasureRequests || []).filter(r => r.guardianId === guardianId),
    reminders: (db.remindersSent || []).filter(r => ids.has(byId(db.invoices, r.invoiceId)?.studentId)),
    // the endpoint itself is a capability URL for the device: only the push service and the date are exported
    pushDevices: (db.pushSubscriptions || []).filter(x => (db.appUsers || []).some(u => u.id === x.userId && u.guardianId === guardianId))
      .map(x => ({ service: hostOf(x.endpoint), createdAt: x.createdAt })),
    paymentOrders: (db.gatewayOrders || []).filter(o => o.guardianId === guardianId || ids.has(o.studentId)),
    // stored payment-gateway events of this guardian's own payments (as kept; erasure scrubs payer details)
    gatewayEvents: gatewayEventsFor(db, guardianId),
    importRecords: importRecordsFor(db, kids.map(k => k.admissionNo), g),
  };
}

function gatewayEventsFor(db, guardianId) {
  const orders = new Set((db.gatewayOrders || []).filter(o => o.guardianId === guardianId).map(o => o.id));
  const pays = new Set((db.payments || []).filter(p => p.gatewayOrderId && orders.has(p.gatewayOrderId)).map(p => p.gatewayPaymentId));
  return (db.gatewayEvents || []).filter(e => {
    const p = e.payload?.payload || {};
    const ent = p.payment?.entity || p.refund?.entity || {};
    return orders.has(ent.order_id) || pays.has(ent.payment_id) || pays.has(ent.id);
  }).map(e => ({ eventId: e.eventId, event: e.event, receivedAt: e.receivedAt, payload: e.payload }));
}

const hostOf = url => { try { return new URL(url).host; } catch { return null; } };

/**
 * Raw import rows (as read from the file) about these children: children rows and fee rows by admission number.
 * Another guardian's columns on the same row (the co-parent) are another person's data and are blanked.
 */
function importRecordsFor(db, admissionNos, g) {
  const out = [];
  const phone = normalisePhone(g.phone), email = String(g.email || '').toLowerCase();
  for (const r of db.importRows || []) {
    const b = byId(db.importBatches || [], r.batchId);
    const m = (b && b.mapping) || {};
    if (!m.admissionNo || !admissionNos.includes(String(r.values?.[m.admissionNo] ?? '').trim())) continue;
    const values = { ...r.values };
    for (const n of [1, 2]) {
      const v = f => String(values[m[`guardian${n}${f}`]] ?? '').trim();
      const mine = (phone && normalisePhone(v('Phone')) === phone) || (email && v('Email').toLowerCase() === email)
        || (!v('Phone') && !v('Email') && v('Name').toLowerCase() === `${g.firstName} ${g.lastName}`.trim().toLowerCase());
      if (!mine) for (const f of ['Name', 'Relation', 'Phone', 'Email']) if (m[`guardian${n}${f}`] in values) values[m[`guardian${n}${f}`]] = '';
    }
    out.push({ batchId: r.batchId, kind: b.kind, line: r.line, values });
  }
  return out;
}
