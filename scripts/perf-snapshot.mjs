#!/usr/bin/env node
// Snapshot performance at a realistic one-school size (LOCAL database only; fake data only).
//   npm run perf                       → load the year (once) and time every role
//   node scripts/perf-snapshot.mjs --no-load   → time only (the year is already loaded)
//   --breakdown                        → also the bytes of each collection in each role's snapshot
// Needs the local stack (`supabase start`) freshly reset with its seed (`npm run test:db`). Loading adds, on top of the
// demo seed, a year of school life: 150 children in 6 programmes, ~140 guardians with app accounts and consents, 15 staff,
// attendance, diary (4 entries per child per school day), observations, progress, notices with receipts, incidents, slips,
// menus, staff attendance and leave, medicines, pick-ups and pick-up changes, lesson plans, contact requests, fees.
// Every row is generated here from FAKE_SURNAMES / +91-90000-00NNN / @example.com and written through public.persist()
// (the path the command function uses), so triggers and flag tables fill as in use. Nothing is written to
// supabase/seed.sql. Run `npm run test:db` afterwards to put the local database back to the plain seed.
// Times: my_snapshot() as each role inside the database (set local role authenticated + request.jwt.claims, as PostgREST
// does), 5 runs, median; the same over HTTP (PostgREST rpc with a real sign-in token); load_slice() per slice as the
// service role; one command round trip if `npm run functions` is serving.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { buildSeed } from '../src/seed/seed-data.js';
import { FAKE_SURNAMES, fakePhone } from '../src/seed/names.js';
import { addDays, isWeekend, todayISO } from '../src/domain/dates.js';
import { CONSENT_VERSION, SLICES } from '../src/domain/commands.js';

const RUNS = 5;
const args = new Set(process.argv.slice(2));
const CONTAINER = 'supabase_db_montessori-school-app';

function psql(sql) {
  return execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-tAq', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();
}
const dollar = json => {
  const s = JSON.stringify(json);
  if (s.includes('$perf$')) throw new Error('JSON contains the dollar-quote tag');
  return `$perf$${s}$perf$::jsonb`;
};
const median = xs => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const pad = (n, w = 3) => String(n).padStart(w, '0');

// deterministic generator: the same year every time
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 0x19660d) + 0x3c6ef35f) >>> 0; return s / 0x100000000; }; }
const rnd = lcg(20261208);
const pick = arr => arr[Math.floor(rnd() * arr.length)];
const isoAt = (date, hh, mm = 0) => new Date(`${date}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`).toISOString();

// ---------------------------------------------------------------- the year
export function buildYear(now = new Date()) {
  const today = todayISO(now);
  const seed = buildSeed(now);
  const AY = 'AY2026-27';
  const ayOf = d => (d >= '2026-06-01' ? AY : 'AY2025-26');
  const days = [];
  for (let d = addDays(today, -364); d <= today; d = addDays(d, 1)) if (!isWeekend(d)) days.push(d);
  const pastDays = days.filter(d => d < today);

  // programmes: the seed's 3 and 3 more; 25 children in each
  const programs = [
    { id: 'prog-perf-1', name: 'Toddler Community 2', ageRange: '1.5 to 3 years', teacherIds: ['stf-perf-01'], capacity: 25 },
    { id: 'prog-perf-2', name: 'Primary C', ageRange: '3 to 6 years', teacherIds: ['stf-perf-02', 'stf-perf-04'], capacity: 25 },
    { id: 'prog-perf-3', name: 'Primary D', ageRange: '3 to 6 years', teacherIds: ['stf-perf-03', 'stf-perf-04'], capacity: 25 },
  ];
  const allPrograms = [...seed.programs.map(p => p.id), ...programs.map(p => p.id)];
  const staffNew = [
    ['stf-perf-01', 'teacher', ['prog-perf-1']], ['stf-perf-02', 'teacher', ['prog-perf-2']], ['stf-perf-03', 'teacher', ['prog-perf-3']],
    ['stf-perf-04', 'teacher', ['prog-perf-2', 'prog-perf-3']], ['stf-perf-05', 'teacher', ['prog-primary-a']], ['stf-perf-06', 'teacher', ['prog-toddler']],
    ['stf-perf-07', 'driver', []],
  ].map(([id, role, programIds], i) => ({ id, firstName: ['Asha', 'Bina', 'Chitra', 'Dinesh', 'Esha', 'Gopal', 'Hari'][i], lastName: FAKE_SURNAMES[i % FAKE_SURNAMES.length],
    role, programIds, phone: fakePhone(120 + i), email: `perf-staff-${pad(i + 1, 2)}@example.com` }));
  const staffAll = [...seed.staff, ...staffNew];
  const teacherOf = pid => staffAll.find(s => s.role === 'teacher' && s.programIds.includes(pid))?.id || 'stf-principal';

  // children: fill every programme to 25; 116 new families, the first 10 with two children
  const count = Object.fromEntries(allPrograms.map(p => [p, seed.students.filter(s => s.programId === p).length]));
  const slots = [];
  for (const p of allPrograms) for (let k = count[p]; k < 25; k++) slots.push(p);
  const FIRST = ['Aarohi', 'Advik', 'Bhavya', 'Charvi', 'Daksh', 'Eshan', 'Gauri', 'Hriday', 'Ishita', 'Jai', 'Kavin', 'Lavanya', 'Manan', 'Nitya', 'Ojas', 'Pari', 'Rehan', 'Siya', 'Tanvi', 'Udit', 'Vanya', 'Yuvan'];
  const GFIRST = ['Anjali', 'Bharat', 'Chetan', 'Divya', 'Gita', 'Harsh', 'Jaya', 'Kiran', 'Latha', 'Manoj', 'Neha', 'Prakash', 'Rani', 'Suresh', 'Uma', 'Varun'];
  const students = [], guardians = [];
  let sn = 0;
  for (let f = 1; slots.length; f++) {
    const last = FAKE_SURNAMES[f % FAKE_SURNAMES.length];
    const g = { id: `grd-p${pad(f)}`, firstName: GFIRST[f % GFIRST.length], lastName: last, relation: f % 3 ? 'Mother' : 'Father', phone: fakePhone(300 + f),
      email: `perf-guardian-${pad(f)}@example.com`, studentIds: [] };
    guardians.push(g);
    for (let k = 0; k < (f <= 10 ? 2 : 1) && slots.length; k++) {
      sn += 1;
      const programId = slots.shift();
      const toddler = programId === 'prog-toddler' || programId === 'prog-perf-1';
      const s = { id: `stu-p${pad(sn)}`, firstName: FIRST[sn % FIRST.length], lastName: last, dob: toddler ? '2024-06-15' : `202${1 + (sn % 3)}-03-10`, programId,
        admissionNo: `ADM-PF-${pad(sn)}`, status: 'active', guardianIds: [g.id], routeId: null, stopId: null, feeCategory: k ? 'sibling' : 'regular',
        healthNotes: null, leftOn: null, level: toddler ? 'toddlers' : ['mont1', 'mont2', 'mont3'][sn % 3], levelAy: AY };
      students.push(s);
      g.studentIds.push(s.id);
    }
  }
  const kids = [...seed.students.filter(s => s.status === 'active'), ...students];
  const guardiansAll = [...seed.guardians, ...guardians];

  // sign-ins: every guardian has an app account (the seed's two keep theirs); consents app_account + photos (+ push)
  const seedLinked = new Set(['grd-01', 'grd-02']);
  const parentUsers = guardiansAll.filter(g => !seedLinked.has(g.id)).map((g, i) => ({ id: `00000000-0000-4000-9000-${pad(i + 1, 12)}`, email: `perf-parent-${pad(i + 1)}@example.com`, guardianId: g.id }));
  const appUsers = parentUsers.map(u => ({ id: u.id, role: 'parent', staffId: null, guardianId: u.guardianId, status: 'active' }));
  const consents = [];
  const at0 = isoAt('2026-06-01', 10);
  for (const g of guardiansAll.filter(x => !seedLinked.has(x.id))) for (const sid of g.studentIds) for (const purpose of ['app_account', 'photos', 'push']) {
    consents.push({ id: `cns-perf-${g.id}-${sid}-${purpose}`, guardianId: g.id, studentId: sid, purpose, version: CONSENT_VERSION, textHash: null, givenAt: at0, withdrawnAt: null,
      evidence: { method: 'perf script (fake data)', inviteId: null } });
  }
  const guardianOf = Object.fromEntries(guardiansAll.flatMap(g => g.studentIds.map(s => [s, g.id])));

  const rows = {};
  const put = (c, r) => (rows[c] ||= []).push(r);
  let n = 0;
  const id = p => `${p}-perf-${(++n).toString(36)}`;

  // attendance + diary + pick-ups: every school day of the year
  const seedDiary = seed.diaryEntries;
  const diaryTemplates = [...new Map(seedDiary.map(e => [e.type + (e.data?.meal || ''), e])).values()];
  const existingAtt = new Set(seed.attendance.map(a => `${a.date}|${a.studentId}`));
  const existingPck = new Set(seed.pickups.map(p => p.id));
  for (const d of days) {
    for (const s of kids) {
      const teacher = teacherOf(s.programId);
      const absent = rnd() < 0.07;
      if (!existingAtt.has(`${d}|${s.id}`)) put('attendance', { date: d, studentId: s.id, status: absent ? 'absent' : 'present', markedBy: teacher, markedAt: isoAt(d, 9, 15) });
      if (absent) continue;
      for (let k = 0; k < 4; k++) {
        const t = diaryTemplates[k % diaryTemplates.length];
        put('diaryEntries', { ...t, id: id('dia'), studentId: s.id, date: d, createdBy: teacher, createdAt: isoAt(d, 10 + k), parentReadAt: rnd() < 0.6 ? isoAt(d, 19) : null });
      }
      const pid = `pck-${d}-${s.id}`;
      if (d < today && !existingPck.has(pid)) put('pickups', { id: pid, studentId: s.id, date: d, kind: 'guardian', personId: guardianOf[s.id], name: null, note: '', time: '15:30',
        at: isoAt(d, 15, 30), recordedBy: teacher, correctedAt: null, history: [] });
    }
  }

  // learning: observations 2 per child per week, progress events ~3 per child per week, lesson plans 3 per child per week
  const pres = seed.presentations;
  const weeks = days.filter(d => new Date(`${d}T00:00:00Z`).getUTCDay() === 1);
  const seq = new Map();
  for (const w of weeks) {
    for (const s of kids) {
      const teacher = teacherOf(s.programId);
      for (let k = 0; k < 2; k++) {
        const p = pick(pres);
        const date = addDays(w, k * 2 + 1);
        if (date > today) continue;
        const shared = rnd() < 0.5;
        put('observations', { id: id('obs'), studentId: s.id, programId: s.programId, date, area: p.area, presentationId: p.id, text: `Worked with ${p.name} (sample).`,
          createdBy: teacher, createdAt: isoAt(date, 11), sharedAt: shared ? isoAt(date, 16) : null, sharedBy: shared ? teacher : null });
      }
      for (let k = 0; k < 3; k++) {
        const p = pick(pres);
        const date = addDays(w, k);
        if (date > today) continue;
        const key = `${s.id}|${p.id}`;
        const sq = (seq.get(key) || 0) + 1;
        seq.set(key, sq);
        // seed children already have events: their perf events start well above any seed seq
        put('progressEvents', { id: id('prg'), studentId: s.id, presentationId: p.id, seq: s.id.startsWith('stu-p') ? sq : 100 + sq,
          status: ['introduced', 'practising', 'mastered'][Math.min(2, sq - 1)], date, note: '', correction: false, reason: null, recordedBy: teacher, recordedAt: isoAt(date, 12) });
      }
      const used = new Set();
      for (let k = 0; k < 3; k++) {
        const p = pick(pres);
        if (used.has(p.id)) continue;
        used.add(p.id);
        const lid = `pln-${w}-${s.id}-${p.id}`;
        const given = w < addDays(today, -6);
        put('lessonPlans', { id: lid, week: w, programId: s.programId, studentId: s.id, presentationId: p.id, day: addDays(w, k), status: given ? 'given' : 'planned', carriedFrom: null,
          addedBy: teacher, addedAt: isoAt(addDays(w, -2), 11), givenAt: given ? isoAt(addDays(w, k), 11) : null, givenBy: given ? teacher : null, progressEventId: given ? `prg-perf-plan-${lid}` : null });
      }
    }
  }

  // notices: 250 over the year, to everyone or one programme; a receipt per guardian addressed (most read)
  for (let k = 0; k < 250; k++) {
    const d = days[Math.floor(k * days.length / 250)];
    const scopeAll = rnd() < 0.5;
    const programIds = scopeAll ? [] : [pick(allPrograms)];
    const nid = id('ntc');
    put('notices', { id: nid, title: `School notice of ${d} (sample)`, body: 'Sample text for the performance test.', audience: scopeAll ? { scope: 'school' } : { scope: 'program', programIds },
      requiresAck: rnd() < 0.2, important: false, createdBy: 'stf-principal', createdAt: isoAt(d, 9) });
    for (const g of guardiansAll) {
      const sids = g.studentIds.filter(sid => scopeAll || programIds.includes(kids.find(k => k.id === sid)?.programId));
      if (!sids.length) continue;
      put('noticeReceipts', { noticeId: nid, guardianId: g.id, studentIds: sids, readAt: rnd() < 0.8 ? isoAt(d, 18) : null, ackAt: null });
    }
  }

  // threads and messages: ~2 threads per family over the year, 4 messages each
  for (const g of guardiansAll) for (let k = 0; k < 2; k++) {
    const d = pick(pastDays), sid = g.studentIds[0], s = kids.find(x => x.id === sid);
    if (!s) continue;
    const tid = id('thr');
    put('threads', { id: tid, guardianId: g.id, studentId: sid, programId: s.programId, subject: 'A question (sample)', status: 'closed', createdAt: isoAt(d, 8) });
    for (let m = 0; m < 4; m++) put('messages', { id: id('msg'), threadId: tid, senderRole: m % 2 ? 'teacher' : 'parent', senderId: m % 2 ? teacherOf(s.programId) : g.id,
      body: 'Sample message for the performance test.', sentAt: isoAt(d, 8 + m), readAt: isoAt(d, 9 + m) });
  }

  // incidents (~1 per school day), slips (30, every family in the programme answers), menu weeks, contact requests
  const incTemplate = seed.incidents[0];
  for (const d of pastDays) {
    const s = pick(kids), teacher = teacherOf(s.programId);
    const injured = rnd() < 0.5;
    put('incidents', { ...incTemplate, id: id('inc'), studentId: s.id, programId: s.programId, date: d, injury: injured ? 'graze' : 'none', firstAidBy: teacher, recordedBy: teacher,
      recordedAt: isoAt(d, 12), reviewedBy: 'stf-principal', reviewedAt: isoAt(d, 15), sharedAt: isoAt(d, 12), ackBy: guardianOf[s.id], ackAt: isoAt(d, 19), ackComment: '' });
  }
  for (let k = 0; k < 30; k++) {
    const d = pastDays[Math.floor(k * pastDays.length / 30)];
    const programIds = [pick(allPrograms)];
    const sid = id('slp');
    put('slips', { id: sid, title: `Outing ${k + 1} (sample)`, details: 'Sample slip.', eventDate: addDays(d, 7), calendarEventId: null, programIds, kind: k % 2 ? 'rsvp' : 'permission',
      replyBy: addDays(d, 5), status: 'closed', createdBy: 'stf-principal', createdByRole: 'admin', createdAt: isoAt(d, 9), closedAt: isoAt(addDays(d, 6), 9) });
    for (const s of kids.filter(x => programIds.includes(x.programId))) put('slipReplies', { id: `slr-${sid}-${s.id}`, slipId: sid, studentId: s.id, guardianId: guardianOf[s.id],
      answer: 'yes', attending: k % 2 ? 2 : null, note: '', at: isoAt(addDays(d, 1), 20), changes: 0 });
  }
  const menuTpl = seed.menuWeeks[0];
  const tplDays = Object.values(menuTpl.days);
  const seedMenus = new Set(seed.menuWeeks.map(m => m.id));
  for (const w of weeks) {
    if (seedMenus.has(`mnu-${w}-all`)) continue;
    const daysObj = Object.fromEntries(tplDays.map((v, i) => [addDays(w, i), v]));
    put('menuWeeks', { ...menuTpl, id: `mnu-${w}-all`, weekStart: w, programId: null, days: daysObj, updatedAt: isoAt(addDays(w, -3), 12) });
  }
  guardians.slice(0, 40).forEach((g, i) => {
    const d = pastDays[i * 5];
    put('contactRequests', { id: id('ctr'), guardianId: g.id, changes: { altPhone: fakePhone(700 + i) }, status: i % 4 ? 'approved' : 'declined', filedAt: isoAt(d, 13),
      decidedAt: isoAt(addDays(d, 1), 10), decidedBy: 'stf-principal', reason: i % 4 ? null : 'Please call the office (sample)' });
  });

  // staff: attendance every school day; leave (sick leave type of the seed), ~4 requests each
  const existingSat = new Set(seed.staffAttendance.map(a => a.id));
  for (const d of pastDays) for (const st of staffAll) {
    const sat = `sat-${d}-${st.id}`;
    if (existingSat.has(sat)) continue;
    put('staffAttendance', { id: sat, staffId: st.id, date: d, status: rnd() < 0.95 ? 'present' : 'late', time: null, note: '', markedBy: 'stf-principal', markedByRole: 'admin',
      markedAt: isoAt(d, 9, 30), self: false, history: [] });
  }
  const leaveType = seed.leaveTypes[0];
  for (const st of staffAll) for (let k = 0; k < 4; k++) {
    const d = pick(pastDays);
    put('staffLeaveRequests', { id: id('slv'), staffId: st.id, typeId: leaveType.id, academicYearId: ayOf(d), fromDate: d, toDate: d, halfDay: false, days: 1, reason: 'Unwell (sample)',
      status: 'approved', appliedAt: isoAt(addDays(d, -2), 10), decidedBy: 'stf-principal', decidedAt: isoAt(addDays(d, -1), 10), decisionNote: null, selfApproved: false,
      cancelledBy: null, cancelledAt: null, cancelReason: null });
  }

  // medicines: 20 children with a daily medicine for ~2 months, a dose each school day
  kids.slice(0, 20).forEach((s, i) => {
    const from = pastDays[i * 9], to = addDays(from, 60);
    const aid = id('med');
    put('medAuthorisations', { id: aid, studentId: s.id, guardianId: guardianOf[s.id], medicine: 'Syrup (sample)', dose: '5 ml', route: 'oral', schedule: { kind: 'times', times: ['13:00'] },
      fromDate: from, toDate: to, storage: 'Class fridge', declaredAt: isoAt(from, 8), status: to < today ? 'stopped' : 'active', createdAt: isoAt(from, 8),
      stoppedAt: to < today ? isoAt(to, 18) : null, stoppedBy: to < today ? guardianOf[s.id] : null });
    for (const d of pastDays.filter(x => x >= from && x <= to)) put('medDoses', { id: id('mdd'), authId: aid, studentId: s.id, date: d, time: '13:05', slot: '13:00', outcome: 'given',
      dose: '5 ml', reason: null, givenBy: teacherOf(s.programId), witnessId: null, note: '', recordedAt: isoAt(d, 13, 6) });
  });

  // pick-up changes: ~3 per school day
  const pkx = new Set(seed.pickupChanges.map(p => `${p.studentId}|${p.date}`));
  for (const d of days) for (let k = 0; k < 3; k++) {
    const s = pick(kids);
    if (pkx.has(`${s.id}|${d}`)) continue;
    pkx.add(`${s.id}|${d}`);
    put('pickupChanges', { id: id('pkx'), studentId: s.id, guardianId: guardianOf[s.id], date: d, kind: 'late', time: '16:15', contactId: null, note: 'Late today (sample)', status: 'active',
      createdAt: isoAt(addDays(d, -1), 20), seenBy: teacherOf(s.programId), seenAt: isoAt(d, 9), withdrawnAt: null });
  }

  // fees: three instalments per child for both years, the past ones paid
  const counters = { invoice: {}, receipt: {} };
  for (const ay of ['AY2025-26', AY]) {
    let inv = 1000, rcp = 1000;
    const due = ay === AY ? ['2026-06-12', '2026-10-15', '2027-01-15'] : ['2025-06-12', '2025-10-15', '2026-01-15'];
    for (const s of kids.filter(k => k.id.startsWith('stu-p'))) due.forEach((dd, i) => {
      const issue = addDays(dd, -11);
      if (issue > today) return;
      const iid = id('inv'), number = `INV/${ay.slice(4, 6)}-${ay.slice(7)}/${pad(++inv, 4)}`;
      const amount = 1950000;
      const paid = dd < today;
      put('invoices', { id: iid, number, studentId: s.id, academicYearId: ay, installmentName: `Term ${i + 1}`, issueDate: issue, dueDate: dd,
        lines: [{ id: id('iln'), headId: 'fh-tuition', description: 'Tuition fee (sample)', amountPaise: amount }], concessions: [], status: paid ? 'paid' : 'unpaid', cancelReason: null,
        createdAt: isoAt(issue, 11) });
      if (paid) put('payments', { id: id('pay'), receiptNumber: `RCP/${ay.slice(4, 6)}-${ay.slice(7)}/${pad(++rcp, 4)}`, academicYearId: ay, studentId: s.id, guardianId: guardianOf[s.id],
        amountPaise: amount, mode: 'upi', reference: `UPI-PERF-${n}`, paidOn: addDays(dd, -2), allocations: [{ invoiceId: iid, amountPaise: amount, invoiceNumber: number,
          installmentName: `Term ${i + 1}`, headNames: 'Tuition fee (sample)' }], creditPaise: 0, status: 'valid', cancelReason: null, recordedBy: 'stf-accountant', recordedAt: isoAt(addDays(dd, -2), 11) });
    });
    counters.invoice[ay] = inv; counters.receipt[ay] = rcp;
  }

  return { today, programs, staff: staffNew, guardians, students, appUsers, consents, parentUsers, rows, counters };
}

// ---------------------------------------------------------------- load
const authUserSql = u => `insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, phone_change, phone_change_token, reauthentication_token)
values ('00000000-0000-0000-0000-000000000000', '${u.id}', 'authenticated', 'authenticated', '${u.email}', '', now(), '{"provider":"email","providers":["email"]}', '{}',
  now(), now(), '', '', '', '', '', '', '', '');
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values (gen_random_uuid(), '${u.id}', '${u.id}', 'email', jsonb_build_object('sub', '${u.id}', 'email', '${u.email}', 'email_verified', true), now(), now(), now());`;

function persist(changes) {
  const rev = Number(psql(`select coalesce((select rev from app.revs where slice = 'perf'), 0)`));
  psql(`select public.persist('perf', ${rev}, ${dollar(changes)});`);
}

function load(year) {
  const t0 = Date.now();
  const audit = (summary) => [{ id: `aud-perf-${randomUUID()}`, ts: new Date().toISOString(), actorRole: 'system', actorId: 'perf', entity: 'seed', entityId: '-', action: 'perfLoad', summary }];
  persist({ upserts: { programs: year.programs, staff: year.staff, guardians: year.guardians, students: year.students }, audit: audit('perf people (fake data)') });
  psql(year.parentUsers.map(authUserSql).join('\n'));
  persist({ upserts: { appUsers: year.appUsers, consents: year.consents }, counters: year.counters, audit: audit('perf links and consents (fake data)') });
  const BATCH = 8000;
  let total = 0;
  for (const [c, list] of Object.entries(year.rows)) {
    for (let i = 0; i < list.length; i += BATCH) {
      persist({ upserts: { [c]: list.slice(i, i + BATCH) } });
    }
    total += list.length;
    process.stdout.write(`  ${c} ${list.length}\n`);
  }
  psql('set client_min_messages = error; analyze;');
  console.log(`loaded ${total} rows (+ ${year.students.length} children, ${year.guardians.length} guardians, ${year.staff.length} staff, ${year.appUsers.length} parent sign-ins) in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

// ---------------------------------------------------------------- time
// what 0019 leaves out of the principal's and the accountant's snapshot (fetched on first use), and what it windows
const DEFERRED = ['progressEvents', 'observations', 'photos', 'lessonPlans', 'noticeReceipts', 'diaryEntries', 'attendance', 'pickups', 'staffAttendance'];
const ROLES = [
  { role: 'parent (2 children)', userId: '00000000-0000-4000-8000-000000000005', email: 'parent-siblings@example.com' },
  { role: 'parent (1 child)', email: 'perf-parent-040@example.com' },
  { role: 'teacher', userId: '00000000-0000-4000-8000-000000000002', email: 'teacher-pa@example.com' },
  { role: 'principal', userId: '00000000-0000-4000-8000-000000000001', email: 'principal@example.com' },
  { role: 'accountant', userId: '00000000-0000-4000-8000-000000000003', email: 'accountant@example.com' },
  { role: 'driver', userId: '00000000-0000-4000-8000-000000000004', email: 'driver1@example.com' },
];

function timeSnapshotSql(userId) {
  const claims = JSON.stringify({ sub: userId, role: 'authenticated', aal: 'aal1', iat: Math.floor(Date.now() / 1000) });
  const out = psql(`begin;
set local role authenticated;
select set_config('request.jwt.claims', '${claims}', true);
do $t$ declare t0 timestamptz; s jsonb; ms text[] := '{}'; begin
  for i in 1..${RUNS} loop t0 := clock_timestamp(); s := public.my_snapshot(); ms := ms || round(extract(epoch from clock_timestamp() - t0) * 1000, 1)::text; end loop;
  perform set_config('perf.out', jsonb_build_object('ms', ms, 'status', s->>'status', 'bytes', length(s::text),
    'counts', (select jsonb_object_agg(k, jsonb_array_length(v)) from jsonb_each(s) e(k, v) where jsonb_typeof(v) = 'array'),
    'sizes', (select jsonb_object_agg(k, length(v::text)) from jsonb_each(s) e(k, v)))::text, true);
end $t$;
select current_setting('perf.out');
rollback;`);
  const r = JSON.parse(out.split('\n').filter(Boolean).at(-1));
  return { ...r, ms: r.ms.map(Number) };
}

function local() {
  const out = execFileSync('supabase', ['status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const s = JSON.parse(out.slice(out.indexOf('{')));
  return { url: s.API_URL, anon: s.ANON_KEY, service: s.SERVICE_ROLE_KEY };
}
async function signIn(L, email) {
  const svc = { apikey: L.service, Authorization: `Bearer ${L.service}`, 'Content-Type': 'application/json' };
  const link = await (await fetch(`${L.url}/auth/v1/admin/generate_link`, { method: 'POST', headers: svc, body: JSON.stringify({ type: 'magiclink', email }) })).json();
  const otp = link.email_otp ?? link.properties?.email_otp;
  const v = await (await fetch(`${L.url}/auth/v1/verify`, { method: 'POST', headers: { apikey: L.anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'email', email, token: otp }) })).json();
  if (!v.access_token) throw new Error(`sign-in failed for a test user (${v.error_code || v.msg || 'no token'})`);
  return { token: v.access_token, userId: v.user.id };
}
async function timeSnapshotHttp(L, token) {
  const ms = [];
  let gzip = null;
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const res = await fetch(`${L.url}/rest/v1/rpc/my_snapshot`, { method: 'POST', headers: { apikey: L.anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' });
    const text = await res.text();
    ms.push(Math.round(performance.now() - t0));
    gzip = gzipSync(text).length;
  }
  return { ms, gzip };
}
// 0019: the principal's and the accountant's deferred collections, each fetched once as the app does on
// first use (rpc my_collection) — the first call's time over HTTP, its bytes raw and gzipped, and its time in the database
async function timeCollectionsHttp(L, token, userId, names) {
  const out = [];
  for (const name of names) {
    const t0 = performance.now();
    const res = await fetch(`${L.url}/rest/v1/rpc/my_collection`, { method: 'POST', headers: { apikey: L.anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_name: name }) });
    const text = await res.text();
    const ms = Math.round(performance.now() - t0);
    if (res.status !== 200) { out.push({ name, error: `${res.status} ${text.slice(0, 120)}` }); continue; }
    const claims = JSON.stringify({ sub: userId, role: 'authenticated', aal: 'aal1', iat: Math.floor(Date.now() / 1000) });
    const dbMs = Number(psql(`begin;
set local role authenticated;
select set_config('request.jwt.claims', '${claims}', true);
do $t$ declare t0 timestamptz := clock_timestamp(); r jsonb; begin r := public.my_collection('${name}');
  perform set_config('perf.out', round(extract(epoch from clock_timestamp() - t0) * 1000, 1)::text, true); end $t$;
select current_setting('perf.out');
rollback;`).split('\n').filter(Boolean).at(-1));
    out.push({ name, httpMs: ms, dbMs, bytes: Buffer.byteLength(text), gzip: gzipSync(text).length, rows: JSON.parse(text).length });
  }
  return out;
}

function timeLoadSlice(collections, hints) {
  const out = psql(`begin;
set local role service_role;
do $t$ declare t0 timestamptz; r jsonb; ms text[] := '{}'; begin
  for i in 1..${RUNS} loop t0 := clock_timestamp(); r := public.load_slice(array[${collections.map(c => `'${c}'`).join(', ')}]::text[], ${dollar(hints)}); ms := ms || round(extract(epoch from clock_timestamp() - t0) * 1000, 1)::text; end loop;
  perform set_config('perf.out', jsonb_build_object('ms', ms, 'bytes', length(r::text))::text, true);
end $t$;
select current_setting('perf.out');
rollback;`);
  const r = JSON.parse(out.split('\n').filter(Boolean).at(-1));
  return { ...r, ms: r.ms.map(Number) };
}

// one command per heavy slice (load_slice + run + persist through the function): the teacher (stu-01 is in their
// programme) and the parent-siblings family reading its newest notice
const COMMANDS_TIMED = () => {
  const today = todayISO();
  const notice = psql(`select notice_id from public.notice_receipts where guardian_id = 'grd-01' order by notice_id desc limit 1`);
  return [
    ['teacher-pa@example.com', 'classroom', 'diary.add', [{ studentId: 'stu-01', date: today, type: 'meal', data: { meal: 'lunch', ate: 'all', note: '' } }]],
    ['teacher-pa@example.com', 'care', 'pickup.record', [{ studentId: 'stu-01', date: today, collectedBy: { kind: 'guardian', id: 'grd-01' }, time: '15:30', note: '' }]],
    ['teacher-pa@example.com', 'learning', 'observations.add', [{ studentId: 'stu-01', date: today, area: 'math', text: 'Performance test observation (sample).' }]],
    ['parent-siblings@example.com', 'messaging', 'notices.markRead', [notice]],
  ];
};
async function commandRoundTrip(L, token, name, cmdArgs) {
  const ms = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const res = await fetch(`${L.url}/functions/v1/command`, { method: 'POST', headers: { apikey: L.anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, args: cmdArgs, requestId: `perf-${randomUUID()}` }) });
    const body = await res.json().catch(() => null);
    if (res.status !== 200) return { error: `${res.status} ${body?.error?.code || body?.code || ''}`.trim() };
    ms.push(Math.round(performance.now() - t0));
  }
  return { ms };
}

async function main() {
  const loaded = psql(`select count(*) from public.students where id like 'stu-p%'`) !== '0';
  if (!args.has('--no-load')) {
    if (loaded) console.log('the perf year is already loaded: timing only');
    else load(buildYear());
  } else if (!loaded) throw new Error('the perf year is not loaded: run without --no-load');

  const users = Object.fromEntries(psql(`select email || '=' || id from auth.users where email like '%@example.com'`).split('\n').map(l => l.split('=')));
  const L = local();
  console.log('\nmy_snapshot() — median of 5 (ms); in-database and over HTTP (PostgREST rpc with a sign-in token)');
  console.log('role                  | db ms  | http ms | bytes      | gzip bytes | rows (largest collections)');
  const results = [];
  const hasCollection = psql(`select to_regprocedure('public.my_collection(text,text,text)') is not null`) === 't';
  for (const r of ROLES) {
    const uid = r.userId || users[r.email];
    const db = timeSnapshotSql(uid);
    let http = null, gzip = null, token = null;
    try { token = (await signIn(L, r.email)).token; const h = await timeSnapshotHttp(L, token); http = median(h.ms); gzip = h.gzip; } catch (e) { http = `n/a (${e.message})`; }
    const total = Object.values(db.counts || {}).reduce((a, b) => a + b, 0);
    const top = Object.entries(db.counts || {}).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${v}`).join(', ');
    const res = { role: r.role, status: db.status, dbMs: median(db.ms), runs: db.ms, httpMs: http, bytes: db.bytes, gzip, rows: total, counts: db.counts, sizes: db.sizes };
    results.push(res);
    console.log(`${r.role.padEnd(21)} | ${String(median(db.ms)).padStart(6)} | ${String(http).padStart(7)} | ${String(db.bytes).padStart(10)} | ${String(gzip).padStart(10)} | ${total} rows: ${top}${db.status !== 'active' ? ` [status ${db.status}]` : ''}`);
    if (args.has('--breakdown')) {
      for (const [k, v] of Object.entries(db.sizes || {}).sort((a, b) => b[1] - a[1]).filter(([, v]) => v >= 1000)) {
        console.log(`    ${k.padEnd(22)} ${String(v).padStart(10)} bytes${db.counts && k in db.counts ? `  ${db.counts[k]} rows` : ''}`);
      }
    }
    if (hasCollection && token && ['principal', 'accountant'].includes(r.role)) {
      res.collections = await timeCollectionsHttp(L, token, uid, DEFERRED);
      for (const c of res.collections) {
        console.log(c.error ? `    my_collection ${c.name}: ${c.error}`
          : `    first my_collection('${c.name}')`.padEnd(46) + `${String(c.httpMs).padStart(6)} ms http  ${String(c.dbMs).padStart(7)} ms db  ${String(c.bytes).padStart(9)} bytes  ${String(c.gzip).padStart(8)} gzip  ${c.rows} rows`);
      }
    }
  }

  console.log('\nload_slice() as the service role — median of 5 (ms)');
  const sliceHints = {
    classroom: [{}, { attendanceDate: todayISO() }], learning: [{}, { learningStudentId: 'stu-01' }], care: [{}], ledger: [{}], messaging: [{}],
    staffAttendance: [{}], slips: [{}], medication: [{}], incidents: [{}], hr: [{}], menu: [{}], contacts: [{}],
  };
  const sliceResults = [];
  for (const [name, hintsList] of Object.entries(sliceHints)) for (const hints of hintsList) {
    const r = timeLoadSlice(SLICES[name].reads, hints);
    sliceResults.push({ slice: name, hints, ms: median(r.ms), bytes: r.bytes });
    console.log(`  ${(name + ' ' + JSON.stringify(hints)).padEnd(52)} ${String(median(r.ms)).padStart(7)} ms  ${r.bytes} bytes`);
  }

  console.log('\ncommand round trip through the command function — median of 5 (ms)');
  const cmds = [];
  for (const [email, slice, name, cmdArgs] of COMMANDS_TIMED()) {
    let token;
    try { token = (await signIn(L, email)).token; } catch (e) { console.log(`  ${name} not measured: ${e.message}`); continue; }
    const r = await commandRoundTrip(L, token, name, cmdArgs);
    cmds.push({ slice, name, ...r, median: r.ms ? median(r.ms) : null });
    console.log(r.ms ? `  ${(slice + ' ' + name).padEnd(30)} ${String(median(r.ms)).padStart(6)} ms  (runs ${r.ms.join(', ')})`
      : `  ${(slice + ' ' + name).padEnd(30)} not measured: ${r.error} (is \`npm run functions\` serving?)`);
  }
  if (args.has('--json')) console.log(JSON.stringify({ results, sliceResults, cmds }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch(e => { console.error(e.message); process.exit(1); });
