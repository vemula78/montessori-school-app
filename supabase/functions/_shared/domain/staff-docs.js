// Staff documents (schema v7, slice 'staffDocs'): the principal records each staff member's certificates and checks
// (first aid, police verification, driving licence, medical fitness, training, other) with issue and expiry dates. No
// file is ever taken, and of a reference number only its last 4 characters are kept: the api cuts it before the command
// is sent, and the command refuses anything longer. A removed row stays (status 'removed'). The principal reads every
// row; any other staff member their own; parents nothing. Audit summaries carry ids, the type and dates, never the note
// or the reference (entity 'staffDocument' is the principal's: the accountant does not read it).

import { fail, newId } from './ids.js';
import { isISODate, compareISO, diffDays } from './dates.js';
import { mustGet } from './people.js';
import { appendAudit } from './audit.js';

export const STAFF_DOC_TYPES = [
  { key: 'firstAid', label: 'First aid' }, { key: 'policeVerification', label: 'Police verification' },
  { key: 'drivingLicence', label: 'Driving licence' }, { key: 'medicalFitness', label: 'Medical fitness' },
  { key: 'training', label: 'Training certificate' }, { key: 'other', label: 'Other' },
];
export const DOC_EXPIRING_DAYS = 30;
export const DOC_NOTE_MAX = 200;
export const docTypeLabel = key => STAFF_DOC_TYPES.find(t => t.key === key)?.label ?? key;

/** The only part of a reference number that is ever kept: its last 4 characters (spaces at the ends dropped). */
export const refLast4 = reference => String(reference ?? '').trim().slice(-4);

/** {state:'expired'|'expiring'|'valid'|'noExpiry', daysLeft:number|null}: a document is valid on its expiry day. */
export function docState(d, today) {
  if (!d.expiresOn) return { state: 'noExpiry', daysLeft: null };
  const daysLeft = diffDays(today, d.expiresOn);
  return { state: daysLeft < 0 ? 'expired' : daysLeft <= DOC_EXPIRING_DAYS ? 'expiring' : 'valid', daysLeft };
}

/** Active drivers with no active driving licence valid today. */
export function driversMissingLicence(db, today) {
  return db.staff.filter(s => s.role === 'driver' && s.active !== false)
    .filter(s => !(db.staffDocuments || []).some(d => d.staffId === s.id && d.status === 'active' && d.type === 'drivingLicence'
      && (!d.expiresOn || compareISO(d.expiresOn, today) >= 0)));
}

const optDate = (v, label) => {
  if (v === undefined || v === null || v === '') return null;
  if (!isISODate(v)) fail('VALIDATION', `${label} is not a date`);
  return v;
};

/** save({id?, staffId, type, refLast4?, issuedOn?, expiresOn?, note?}) → the row. refLast4 omitted on an edit keeps the stored one. */
export function saveStaffDoc(db, input = {}, ctx) {
  const s = mustGet(db, 'staff', input.staffId, 'Staff member');
  if (!STAFF_DOC_TYPES.some(t => t.key === input.type)) fail('VALIDATION', 'Choose the kind of document');
  if (input.refLast4 !== undefined && input.refLast4 !== null && (typeof input.refLast4 !== 'string' || input.refLast4.length > 4)) {
    fail('VALIDATION', 'Only the last 4 characters of a reference number are kept');
  }
  const issuedOn = optDate(input.issuedOn, 'The issue date');
  const expiresOn = optDate(input.expiresOn, 'The expiry date');
  if (issuedOn && compareISO(issuedOn, ctx.today) > 0) fail('VALIDATION', 'The issue date cannot be in the future');
  if (issuedOn && expiresOn && compareISO(expiresOn, issuedOn) < 0) fail('VALIDATION', 'The expiry date is before the issue date');
  const note = String(input.note ?? '').trim();
  if (note.length > DOC_NOTE_MAX) fail('VALIDATION', `The note must be at most ${DOC_NOTE_MAX} characters`);
  let d;
  if (input.id) {
    d = mustGet(db, 'staffDocuments', input.id, 'Document');
    if (d.status !== 'active') fail('VALIDATION', 'This document was removed');
    Object.assign(d, { staffId: s.id, type: input.type, issuedOn, expiresOn, note, updatedBy: ctx.actor.id, updatedAt: ctx.now,
      ...(typeof input.refLast4 === 'string' ? { refLast4: input.refLast4 } : {}) });
  } else {
    d = { id: newId('sdc'), staffId: s.id, type: input.type, refLast4: typeof input.refLast4 === 'string' ? input.refLast4 : '', issuedOn, expiresOn, note,
      status: 'active', createdBy: ctx.actor.id, createdAt: ctx.now, updatedBy: null, updatedAt: null, removedBy: null, removedAt: null };
    db.staffDocuments.push(d);
  }
  appendAudit(db, ctx, { entity: 'staffDocument', entityId: d.id, action: input.id ? 'update' : 'create',
    summary: `${docTypeLabel(d.type)} of ${d.staffId}: issued ${d.issuedOn || '-'}, expires ${d.expiresOn || '-'}` });
  return d;
}

/** remove(id): the row stays, marked removed. */
export function removeStaffDoc(db, id, ctx) {
  const d = mustGet(db, 'staffDocuments', id, 'Document');
  if (d.status !== 'active') fail('VALIDATION', 'This document was already removed');
  Object.assign(d, { status: 'removed', removedBy: ctx.actor.id, removedAt: ctx.now });
  appendAudit(db, ctx, { entity: 'staffDocument', entityId: d.id, action: 'remove', summary: `${docTypeLabel(d.type)} of ${d.staffId} removed` });
  return d;
}
