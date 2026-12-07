// Inventory of materials and supplies (schema v8, slice 'inventory'). No prices in this phase.
// Items: a Montessori material, a consumable supply, furniture or other, for one programme or the whole school (programId
// null), with a quantity, a unit, a reorder level (consumables) and a condition (materials). Movements: stock in (purchase,
// donation), stock out (used, damaged, lost) and condition checks, each dated, by someone, with a note. The quantity never
// goes below 0. The principal keeps the items; a teacher records movements and checks for their programmes' items and the
// whole-school ones; the accountant reads (purchases); drivers and parents nothing (RLS, 0014).

import { fail, newId } from './ids.js';
import { isISODate, compareISO } from './dates.js';
import { byId, mustGet } from './people.js';
import { appendAudit } from './audit.js';

export const ITEM_KINDS = [
  { key: 'material', label: 'Montessori material' }, { key: 'consumable', label: 'Consumable supply' },
  { key: 'furniture', label: 'Furniture' }, { key: 'other', label: 'Other' },
];
export const CONDITIONS = [
  { key: 'good', label: 'Good' }, { key: 'worn', label: 'Worn' }, { key: 'damaged', label: 'Damaged' }, { key: 'missingPieces', label: 'Missing pieces' },
];
export const REPAIR_CONDITIONS = ['damaged', 'missingPieces'];
export const MOVEMENT_KINDS = { in: ['purchase', 'donation'], out: ['used', 'damaged', 'lost'] };
export const MOVEMENT_LABELS = { purchase: 'Bought', donation: 'Donated', used: 'Used up', damaged: 'Damaged', lost: 'Lost', check: 'Condition check' };
export const QTY_MAX = 100000;

export const kindLabel = key => ITEM_KINDS.find(k => k.key === key)?.label ?? key;
export const conditionLabel = key => CONDITIONS.find(k => k.key === key)?.label ?? null;
const text = (v, label, min, max) => {
  const t = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (t.length < min) fail('VALIDATION', min <= 1 ? `${label} is required` : `${label} must be at least ${min} characters`);
  if (t.length > max) fail('VALIDATION', `${label} must be at most ${max} characters`);
  return t;
};
const count = (v, label, min) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n < min || n > QTY_MAX) fail('VALIDATION', `${label} must be a whole number from ${min} to ${QTY_MAX}`);
  return n;
};

export const isLowStock = i => i.status === 'active' && i.kind === 'consumable' && Number.isSafeInteger(i.reorderLevel) && i.quantity <= i.reorderLevel;
export const needsRepair = i => i.status === 'active' && i.kind === 'material' && REPAIR_CONDITIONS.includes(i.condition);

const FIELDS = ['id', 'name', 'kind', 'programId', 'quantity', 'unit', 'reorderLevel', 'condition', 'location', 'note'];

/**
 * saveItem({id?, name, kind, programId|null, quantity (new items only), unit, reorderLevel? (consumables), condition?
 * (materials), location?, note?}) → the item. After it is added, the quantity changes only through movements.
 */
export function saveItem(db, input = {}, ctx) {
  for (const k of Object.keys(input)) if (!FIELDS.includes(k)) fail('VALIDATION', `Unknown field: ${k}`);
  const old = input.id ? mustGet(db, 'inventoryItems', input.id, 'Item') : null;
  if (old && 'quantity' in input && input.quantity !== old.quantity) fail('VALIDATION', 'Change the quantity by recording stock in or out');
  const pick = k => (k in input ? input[k] : old ? old[k] : undefined);
  const name = text(pick('name'), 'The name', 2, 80);
  const kind = pick('kind');
  if (!ITEM_KINDS.some(k => k.key === kind)) fail('VALIDATION', 'Choose the kind of item');
  const programId = pick('programId') || null;
  if (programId && !byId(db.programs, programId)) fail('VALIDATION', 'Choose a programme, or the whole school');
  const unit = text(pick('unit'), 'The unit', 1, 20);
  const rl = pick('reorderLevel');
  const reorderLevel = kind === 'consumable' && rl !== undefined && rl !== null && rl !== '' ? count(rl, 'The reorder level', 0) : null;
  const cond = pick('condition');
  let condition = null;
  if (kind === 'material') {
    condition = cond === undefined || cond === null || cond === '' ? 'good' : cond;
    if (!CONDITIONS.some(c => c.key === condition)) fail('VALIDATION', 'Choose the condition');
  }
  const location = text(pick('location'), 'The location', 0, 80);
  const note = text(pick('note'), 'The note', 0, 200);
  if (db.inventoryItems.some(x => x.id !== old?.id && x.status === 'active' && x.name.toLowerCase() === name.toLowerCase() && (x.programId || null) === programId)) {
    fail('VALIDATION', `There is already an item called ${name} here`);
  }
  if (old) {
    const next = { name, kind, programId, unit, reorderLevel, condition, location, note };
    const changed = Object.keys(next).filter(k => JSON.stringify(next[k]) !== JSON.stringify(old[k] ?? null));
    if (!changed.length) return old;
    Object.assign(old, next, { updatedAt: ctx.now, updatedBy: ctx.actor.id });
    appendAudit(db, ctx, { entity: 'inventory', entityId: old.id, action: 'update', summary: `item changed: ${changed.join(', ')}` });
    return old;
  }
  const item = { id: newId('inv'), name, kind, programId, quantity: count(input.quantity ?? 0, 'The quantity', 0), unit, reorderLevel, condition, location, note,
    status: 'active', createdBy: ctx.actor.id, createdAt: ctx.now, updatedAt: ctx.now, updatedBy: ctx.actor.id };
  db.inventoryItems.push(item);
  appendAudit(db, ctx, { entity: 'inventory', entityId: item.id, action: 'add', summary: `item added: ${item.kind}, quantity ${item.quantity}` });
  return item;
}

/** retireItem(id) — the item leaves the lists (it was thrown away or given away); its movements stay. */
export function retireItem(db, id, ctx) {
  const i = mustGet(db, 'inventoryItems', id, 'Item');
  if (i.status === 'retired') fail('VALIDATION', 'This item was already removed');
  Object.assign(i, { status: 'retired', updatedAt: ctx.now, updatedBy: ctx.actor.id });
  appendAudit(db, ctx, { entity: 'inventory', entityId: i.id, action: 'retire', summary: 'item removed from the list' });
  return i;
}

/**
 * recordMovement({itemId, kind:'in'|'out'|'check', reason? (in: purchase|donation; out: used|damaged|lost), quantity?
 * (in/out), condition? (check), date?, note?}) by ctx.actor → the movement; the item's quantity or condition follows.
 */
export function recordMovement(db, input = {}, ctx) {
  const item = mustGet(db, 'inventoryItems', input.itemId, 'Item');
  if (item.status !== 'active') fail('VALIDATION', 'This item was removed from the list');
  const date = input.date === undefined || input.date === null || input.date === '' ? ctx.today : input.date;
  if (!isISODate(date) || compareISO(date, ctx.today) > 0) fail('VALIDATION', 'The date cannot be in the future');
  const note = text(input.note, 'The note', 0, 200);
  let m;
  if (input.kind === 'check') {
    if (item.kind !== 'material') fail('VALIDATION', 'Condition checks are for Montessori materials');
    if (!CONDITIONS.some(c => c.key === input.condition)) fail('VALIDATION', 'Choose the condition');
    m = { kind: 'check', reason: null, quantity: 0, condition: input.condition, before: item.condition };
    item.condition = input.condition;
  } else if (input.kind === 'in' || input.kind === 'out') {
    if (!MOVEMENT_KINDS[input.kind].includes(input.reason)) fail('VALIDATION', input.kind === 'in' ? 'Choose bought or donated' : 'Choose used, damaged or lost');
    const q = count(input.quantity, 'The quantity', 1);
    if (input.kind === 'out' && q > item.quantity) fail('VALIDATION', `Only ${item.quantity} ${item.unit} on record: the quantity cannot go below 0`);
    if (input.kind === 'in' && item.quantity + q > QTY_MAX) fail('VALIDATION', `At most ${QTY_MAX} of one item`);
    m = { kind: input.kind, reason: input.reason, quantity: q, condition: null, before: item.quantity };
    item.quantity += input.kind === 'in' ? q : -q;
  } else fail('VALIDATION', 'Choose stock in, stock out or a condition check');
  const row = { id: newId('ivm'), itemId: item.id, ...m, after: m.kind === 'check' ? item.condition : item.quantity, date, note, by: ctx.actor.id, byRole: ctx.actor.role, at: ctx.now };
  db.inventoryMovements.push(row);
  Object.assign(item, { updatedAt: ctx.now, updatedBy: ctx.actor.id });
  appendAudit(db, ctx, { entity: 'inventory', entityId: item.id, action: m.kind === 'check' ? 'check' : `stock${m.kind === 'in' ? 'In' : 'Out'}`,
    summary: m.kind === 'check' ? `condition ${m.before ?? 'none'} → ${item.condition}` : `${m.reason} ${m.quantity}: ${m.before} → ${item.quantity}` });
  return row;
}

/** May this persona record movements for the item? The principal any; a teacher their programmes' items and whole-school ones. */
export const teacherMayUse = (p, item) => p.role === 'admin' || (p.role === 'teacher' && (!item.programId || (p.programIds || []).includes(item.programId)));
