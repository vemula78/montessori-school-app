// Phase 6B, security fix: the accountant reads staff attendance as monthly COUNTS only. Since schema v10 their copy of the
// rows is date and status (SA.accountantRow; in SQL the trigger-kept staff_attendance_days, 0016): no correction note, no
// history, no time, no who-marked. The counts still match the principal's sheet, in the demo and from a real-app snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { monthlySheet, accountantRow } from '../src/domain/staff-attendance.js';
import { todayISO } from '../src/domain/dates.js';

const NOW = new Date(2026, 9, 2, 10, 0, 0);
const TODAY = todayISO(NOW);
const ADMIN = 'persona-stf-principal', ACCOUNTANT = 'persona-stf-accountant';
const NOTE = 'Fake test note: came back from the clinic';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

async function mkApi() {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => NOW });
  await api.ready();
  return api;
}
const counts = rows => rows.map(({ days: _d, ...r }) => r);

test('accountantRow keeps only id, staff, date and status', () => {
  const full = { id: 'sat-2026-10-01-stf-x', staffId: 'stf-x', date: '2026-10-01', status: 'late', time: '09:40', note: NOTE, markedBy: 'stf-principal',
    markedByRole: 'admin', markedAt: '2026-10-01T04:00:00.000Z', self: false, history: [{ status: 'present', note: 'older note' }] };
  assert.deepEqual(accountantRow(full), { id: full.id, staffId: 'stf-x', date: '2026-10-01', status: 'late' });
});

test('monthly sheet: the accountant gets the same counts as the principal, and no note, time, history or day list', async () => {
  const api = await mkApi();
  api.session.set(ADMIN);
  const staff = (await api.staffAttendance.day({ date: TODAY })).rows.find(r => r.role === 'teacher');
  await api.staffAttendance.mark({ staffId: staff.staffId, date: TODAY, status: 'late', time: '09:40', note: NOTE });
  await api.staffAttendance.mark({ staffId: staff.staffId, date: TODAY, status: 'halfDay', note: NOTE });
  const principal = await api.staffAttendance.monthly({ month: TODAY.slice(0, 7) });
  api.session.set(ACCOUNTANT);
  const acc = await api.staffAttendance.monthly({ month: TODAY.slice(0, 7) });
  assert.deepEqual(acc.rows, counts(principal.rows), 'same counts per staff member');
  const text = JSON.stringify(acc);
  assert.ok(!text.includes(NOTE) && !text.includes('older') && !text.includes('09:40') && !text.includes('"days"'), 'nothing but counts');
  assert.ok(principal.rows.find(r => r.staffId === staff.staffId).halfDay >= 1);
});

test('a real-app accountant snapshot (reduced rows only) gives the same counts as the full rows', () => {
  const db = buildSeed(NOW);
  const reduced = { ...db, staffAttendance: db.staffAttendance.map(accountantRow) };
  assert.ok(db.staffAttendance.length > 0, 'the seed has staff attendance');
  const month = TODAY.slice(0, 7);
  assert.deepEqual(counts(monthlySheet(reduced, month, TODAY).rows), counts(monthlySheet(db, month, TODAY).rows));
  assert.ok(reduced.staffAttendance.every(r => Object.keys(r).join() === 'id,staffId,date,status'));
});

test('0016: the accountant leaves the staff_attendance policy and reads staff_attendance_days (no note column); my_snapshot gives them those rows', () => {
  const sql = read('supabase/migrations/0016_scheduled_notices_circulars_contact_requests.sql');
  const policy = sql.slice(sql.indexOf('create policy read_scoped on public.staff_attendance '), sql.indexOf(';', sql.indexOf('create policy read_scoped on public.staff_attendance ')));
  assert.ok(policy.length > 0 && !/accountant/.test(policy), 'no accountant case on staff_attendance');
  const table = sql.slice(sql.indexOf('create table public.staff_attendance_days'), sql.indexOf(');', sql.indexOf('create table public.staff_attendance_days')));
  assert.ok(table.length > 0 && !/note|history|marked/i.test(table), 'the days table has no note, history or who-marked');
  assert.match(sql, /staff_attendance_days_sync/);
  assert.match(sql, /'staffAttendance', coalesce\(\(select jsonb_agg\(d\.doc order by d\.id\) from public\.staff_attendance_days d\)/);
});
