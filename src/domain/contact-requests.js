// Parent requests to update their own contact details (schema v10, slice 'contacts').
// A parent asks to change THEIR OWN guardian details: phone, alternate phone, postal address. Never the sign-in email (the
// account desk changes that) and never a child's details. One open request per guardian at a time. The principal approves
// (the change is applied by the same logic as the correction desk, people.updateGuardian, so the same validation) or
// declines with a reason; the parent sees the status. Audit rows carry field names, never the values.
// RLS (0016): the parent their own requests, the principal all, nobody else. Retention: deleted CONTACT_REQUEST_KEEP_DAYS
// after the decision (cron-daily, counted in its report); in the family's export; deleted when the guardian is erased.

import { fail, newId } from './ids.js';
import { byId, mustGet, fullName } from './people.js';
import { appendAudit } from './audit.js';
import { cleanGuardianPatch, updateGuardian } from './admin.js';

export const CONTACT_FIELDS = ['phone', 'altPhone', 'address'];
export const CONTACT_FIELD_LABEL = { phone: 'Phone', altPhone: 'Alternate phone', address: 'Postal address' };
// the retention rule lives in retention.js (it may not import this module: admin.js imports the command registry)
export { CONTACT_REQUEST_KEEP_DAYS, contactRequestsDue } from './retention.js';
export const DECLINE_REASON_MAX = 200;

const openOf = (db, guardianId) => (db.contactRequests || []).find(r => r.guardianId === guardianId && r.status === 'open') || null;

/** request({phone?, altPhone?, address?}) for guardianId — at least one field, each different from what the school has. */
export function fileContactRequest(db, guardianId, input = {}, ctx) {
  const g = mustGet(db, 'guardians', guardianId, 'Guardian');
  if (openOf(db, guardianId)) fail('VALIDATION', 'You already have a request waiting for the school; wait for its answer first');
  const asked = {};
  for (const [k, v] of Object.entries(input || {})) {
    if (v === undefined || v === null) continue;
    if (!CONTACT_FIELDS.includes(k)) fail('VALIDATION', k === 'email' ? 'The sign-in email is changed by the school office (account desk), not here' : `Only your phone, alternate phone and postal address can be changed here`);
    asked[k] = v;
  }
  if (!Object.keys(asked).length) fail('VALIDATION', 'Write the new phone, alternate phone or address');
  const clean = cleanGuardianPatch(asked);
  if (clean.phone === '') fail('VALIDATION', 'The school needs a phone number; write the new one');
  const changes = Object.fromEntries(Object.entries(clean).filter(([k, v]) => v !== (g[k] ?? '')));
  if (!Object.keys(changes).length) fail('VALIDATION', 'These are the details the school already has');
  const r = { id: newId('ctr'), guardianId, changes, status: 'open', filedAt: ctx.now, decidedAt: null, decidedBy: null, reason: null };
  db.contactRequests.push(r);
  appendAudit(db, ctx, { entity: 'contactRequest', entityId: r.id, action: 'file', summary: `asks to change: ${Object.keys(changes).join(', ')}` });
  return r;
}

function openRequest(db, id) {
  const r = mustGet(db, 'contactRequests', id, 'Request');
  if (r.status !== 'open') fail('VALIDATION', 'This request was already answered');
  return r;
}

/** approve(id) — the principal; the change goes through people.updateGuardian (its validation and its audit row). */
export function approveContactRequest(db, id, ctx) {
  const r = openRequest(db, id);
  updateGuardian(db, { guardianId: r.guardianId, ...r.changes }, ctx);
  Object.assign(r, { status: 'approved', decidedAt: ctx.now, decidedBy: ctx.actor.id });
  appendAudit(db, ctx, { entity: 'contactRequest', entityId: r.id, action: 'approve', summary: `applied: ${Object.keys(r.changes).join(', ')}` });
  return r;
}

/** decline(id, reason) — the principal; the parent sees the reason. */
export function declineContactRequest(db, id, reason, ctx) {
  const r = openRequest(db, id);
  const why = String(reason ?? '').trim().replace(/\s+/g, ' ');
  if (!why) fail('VALIDATION', 'Give the reason');
  if (why.length > DECLINE_REASON_MAX) fail('VALIDATION', `The reason must be at most ${DECLINE_REASON_MAX} characters`);
  Object.assign(r, { status: 'declined', decidedAt: ctx.now, decidedBy: ctx.actor.id, reason: why });
  appendAudit(db, ctx, { entity: 'contactRequest', entityId: r.id, action: 'decline', summary: 'declined' });
  return r;
}

/** Request as shown: the guardian's name and, for the principal, what the school has now beside what was asked. */
export function contactRequestView(db, r, { withCurrent = false } = {}) {
  const g = byId(db.guardians, r.guardianId);
  return { ...r, changes: { ...r.changes }, guardianName: fullName(g), fields: Object.keys(r.changes).map(k => ({ key: k, label: CONTACT_FIELD_LABEL[k], value: r.changes[k],
    ...(withCurrent ? { current: g ? (g[k] ?? '') : '' } : {}) })) };
}

