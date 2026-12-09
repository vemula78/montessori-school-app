// Staff from a CSV (the principal): many staff records at once, each added exactly as Setup > Staff adds one (saveStaff),
// so the email, role and class rules live in one place. No passwords: each person signs in with the email given here
// and an emailed code; the real app links that first sign-in to their staff record (app.link_new_auth_user).
//   previewStaffCsv(db, text)  → {rows:[{line, status:'ok'|'duplicate'|'quarantined', reason, target}], counts}; pure
//   importStaff(db, text, ctx) → previews the same text again (never trusts client counts) and adds the 'ok' rows
// Every data row ends in exactly one status, so   inputRows = ok + duplicate + quarantined   always holds.
// The rows travel inside the command and are not kept (unlike import_rows, which the accountant can read: staff
// emails and phones are the principal's only). Audit rows carry ids and counts, never names, phones or emails.

import { fail } from './ids.js';
import { normHeader, parseCsvObjects } from './csv.js';
import { normalisePhone } from './import-people.js';
import { saveStaff, isOpen } from './setup.js';
import { appendAudit } from './audit.js';

export const STAFF_CSV_MAX_BYTES = 512 * 1024;
export const STAFF_CSV_MAX_ROWS = 500;
/** The columns the file may have (header names are matched without case, spaces or punctuation). */
const COLUMNS = {
  firstName: ['firstname', 'givenname', 'first'],
  lastName: ['lastname', 'surname', 'familyname', 'last'],
  name: ['name', 'fullname', 'staffname'],
  role: ['role', 'designation', 'position', 'jobrole'],
  email: ['email', 'emailaddress', 'signinemail', 'mail'],
  phone: ['phone', 'mobile', 'phonenumber', 'mobilenumber', 'mobileno', 'phoneno'],
  classes: ['classes', 'class', 'programme', 'programmes', 'program', 'programs'],
};
const ROLE_ALIASES = {
  admin: 'admin', principal: 'admin', headofschool: 'admin', centrehead: 'admin', centerhead: 'admin',
  teacher: 'teacher', guide: 'teacher', montessoriguide: 'teacher',
  accountant: 'accountant', accounts: 'accountant',
  driver: 'driver', busdriver: 'driver',
};
/** The header row of a blank file the principal can fill in (the screen offers it as a download). */
export const STAFF_CSV_TEMPLATE = 'First name,Last name,Role,Email,Phone,Classes';
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const splitName = full => {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: '', lastName: '' };
  return parts.length === 1 ? { firstName: parts[0], lastName: '' } : { firstName: parts.slice(0, -1).join(' '), lastName: parts.at(-1) };
};
const sameName = (a, b) => normHeader(`${a.firstName}${a.lastName}`) === normHeader(`${b.firstName}${b.lastName}`);
const sameText = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const sig = t => JSON.stringify([normHeader(`${t.firstName}${t.lastName}`), t.role, t.email, t.phone, [...t.programIds].sort()]);

function findProgram(db, raw) {
  const n = normHeader(raw);
  return db.programs.find(p => normHeader(p.id) === n || normHeader(p.name) === n) || null;
}

/** One data row → {target} or {reason}. */
function staffRow(db, cell) {
  const nm = cell('firstName') ? { firstName: cell('firstName'), lastName: cell('lastName') } : splitName(cell('name'));
  if (!nm.firstName) return { reason: 'the name is empty' };
  if (nm.firstName.length > 80 || nm.lastName.length > 80) return { reason: 'the name is longer than 80 characters' };
  const roleRaw = cell('role');
  if (!roleRaw) return { reason: 'the role is empty (use principal, teacher, accountant or driver)' };
  const role = ROLE_ALIASES[normHeader(roleRaw)];
  if (!role) return { reason: `unknown role "${roleRaw}" (use principal, teacher, accountant or driver)` };
  const email = cell('email').toLowerCase();
  if (!email && role !== 'driver') return { reason: 'the email is empty (everyone except a driver signs in with their email)' };
  if (email && (email.length > 120 || !EMAIL_RE.test(email))) return { reason: `the email "${cell('email')}" is not valid` };
  const phoneRaw = cell('phone');
  const phone = phoneRaw ? normalisePhone(phoneRaw) : '';
  if (phoneRaw && !phone) return { reason: `the phone "${phoneRaw}" is not a 10-digit Indian mobile number` };
  const names = cell('classes').split(/[;|,]/).map(s => s.trim()).filter(Boolean);
  if (names.length && role !== 'teacher') return { reason: 'classes are given only for teachers; leave the column empty for this role' };
  const programIds = [];
  for (const n of names) {
    const p = findProgram(db, n);
    if (!p) return { reason: `unknown class "${n}"` };
    if (!isOpen(p)) return { reason: `the class ${p.name} is closed` };
    if (!programIds.includes(p.id)) programIds.push(p.id);
  }
  return { target: { ...nm, role, email, phone, programIds } };
}

/**
 * previewStaffCsv(db, text) — what an import of this text would do now. Nothing is written.
 * @returns {{rows:[{line, status, reason, target}], counts:{inputRows, ok, duplicate, quarantined}}}
 */
export function previewStaffCsv(db, text) {
  if (typeof text !== 'string') fail('VALIDATION', 'Send the CSV text itself');
  if (new TextEncoder().encode(text).length > STAFF_CSV_MAX_BYTES) fail('VALIDATION', 'The file is larger than 512 KB');
  // the browser decodes a file that is not UTF-8 with replacement characters; refuse it rather than import altered names
  if (text.includes('�')) fail('VALIDATION', 'The file is not UTF-8 text. Save it as "CSV UTF-8" and try again');
  const parsed = parseCsvObjects(text);
  if (!parsed.headers.length || !parsed.rows.length) fail('VALIDATION', 'No data rows found. The first row must hold the column names, followed by at least one row of staff');
  const col = {};
  for (const h of parsed.headers) for (const [k, list] of Object.entries(COLUMNS)) if (col[k] === undefined && list.includes(normHeader(h))) col[k] = h;
  if (col.firstName === undefined && col.name === undefined) fail('VALIDATION', 'The first row must name the columns: a "First name" (or "Name") column is missing');
  if (col.role === undefined) fail('VALIDATION', 'The first row must name the columns: a "Role" column is missing');
  if (col.email === undefined) fail('VALIDATION', 'The first row must name the columns: an "Email" column is missing');
  if (parsed.rows.length > STAFF_CSV_MAX_ROWS) fail('VALIDATION', `The file has ${parsed.rows.length} rows; the limit is ${STAFF_CSV_MAX_ROWS}`);

  const rows = parsed.rows.map(r => {
    if (r.problem) return { line: r.line, status: 'quarantined', reason: r.problem, target: null };
    const cell = k => (col[k] === undefined ? '' : String(r.values[col[k]] ?? '').trim());
    const res = staffRow(db, cell);
    return res.target ? { line: r.line, status: 'ok', reason: null, target: res.target } : { line: r.line, status: 'quarantined', reason: res.reason, target: null };
  });
  const ok = () => rows.filter(r => r.status === 'ok');

  // against the app: the same person already on the staff is a duplicate; anything else that shares the email is a conflict
  for (const r of ok()) {
    const t = r.target;
    if (t.email && db.guardians.some(g => sameText(g.email, t.email))) { Object.assign(r, { status: 'quarantined', reason: 'conflict: a parent already uses this email; staff need their own' }); continue; }
    const s = t.email ? db.staff.find(x => sameText(x.email, t.email)) : db.staff.find(x => !x.email && x.role === t.role && sameName(x, t));
    if (!s) continue;
    if (!sameName(s, t) || s.role !== t.role) Object.assign(r, { status: 'quarantined', reason: 'conflict: this email already belongs to a staff member with a different name or role; change them in Setup > Staff instead' });
    else if (!isOpen(s)) Object.assign(r, { status: 'quarantined', reason: 'this person is on the staff list as Left; use Bring back in Setup > Staff' });
    else Object.assign(r, { status: 'duplicate', reason: 'already on the staff' });
  }
  // within the file: identical repeats are duplicates; repeats that differ are all quarantined
  const groups = new Map();
  for (const r of ok()) {
    const k = r.target.email ? `e:${r.target.email}` : `n:${normHeader(`${r.target.firstName}${r.target.lastName}`)}|${r.target.role}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    if (g.every(r => sig(r.target) === sig(g[0].target))) {
      for (const r of g.slice(1)) Object.assign(r, { status: 'duplicate', reason: `repeated in this file (same as line ${g[0].line})` });
    } else {
      const lines = g.map(r => r.line).join(', ');
      for (const r of g) Object.assign(r, { status: 'quarantined', reason: `conflict: lines ${lines} are the same person with different details` });
    }
  }
  const counts = { inputRows: rows.length, ok: 0, duplicate: 0, quarantined: 0 };
  for (const r of rows) counts[r.status]++;
  if (counts.ok + counts.duplicate + counts.quarantined !== counts.inputRows) fail('VALIDATION', 'Import counts do not reconcile');
  return { rows, counts };
}

/**
 * importStaff(db, text, ctx) — add the 'ok' rows of a fresh preview of the text, each through saveStaff.
 * @returns {{inputRows, ok, duplicate, quarantined, created:number, staffIds:string[], rows:[{line, status, reason}]}}
 */
export function importStaff(db, text, ctx) {
  const v = previewStaffCsv(db, text);
  const staffIds = [];
  for (const r of v.rows) {
    if (r.status !== 'ok') continue;
    const { firstName, lastName, role, email, phone, programIds } = r.target;
    staffIds.push(saveStaff(db, { firstName, lastName, role, email, phone, programIds }, ctx).id);
  }
  if (staffIds.length !== v.counts.ok) fail('VALIDATION', 'Import counts do not reconcile');
  const c = v.counts;
  appendAudit(db, ctx, { entity: 'import', entityId: '-', action: 'staff',
    summary: `staff: input ${c.inputRows}, ok ${c.ok}, duplicate ${c.duplicate}, quarantined ${c.quarantined}; created staff ${staffIds.length}` });
  return { ...c, created: staffIds.length, staffIds, rows: v.rows.map(r => ({ line: r.line, status: r.status, reason: r.reason })) };
}
