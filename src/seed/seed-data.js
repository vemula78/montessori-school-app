// Demo database. Everything here is fake: surnames come from FAKE_SURNAMES, phones are +91-90000-00NNN,
// emails end in @example.com, the school and locality are fictional.
//
// Money, notices, messages, attendance, diary and the demo bus trip are built by calling the real domain
// functions (not hand-typed rows), so invoice statuses, receipt/invoice numbers, audit rows and trip events
// are derived exactly as they would be in use. Fixed dates anchor the academic year (AY 2026-27); attendance,
// diary and the demo trip are computed from "today" so the demo looks live whenever it is opened.

import { createEmptyDb } from '../store/schema.js';
import { todayISO, addDays, isWeekend, dateRange } from '../domain/dates.js';
import { appendAudit } from '../domain/audit.js';
import { createEvent, isWorkingDay } from '../domain/calendar.js';
import { saveStructure, generateInvoices, recordPayment, cancelPayment, refund, cancelInvoice, mockOnlinePayment, invoiceBalance } from '../domain/fees.js';
import { sendNotice, markNoticeRead, acknowledgeNotice, openThread, replyThread, markThreadRead, closeThread, markNoticeCalled, markStaffNoticeRead, acknowledgeStaffNotice } from '../domain/messaging.js';
import { markAttendance } from '../domain/attendance.js';
import { addDiaryEntry, acknowledgeNeed, markNeedReceived } from '../domain/diary.js';
import { requestLeave, markLeaveSeen, addPickupContact, recordPickup, requestPickupChange } from '../domain/care.js';
import { addObservation, shareObservation } from '../domain/observations.js';
import { recordProgress, deriveState } from '../domain/progress.js';
import { addPlanItems, markGiven, mondayOf, weekDays as planWeekDays } from '../domain/planner.js';
import { nextLessonsForChild } from '../domain/next-lessons.js';
import { generateReport, saveNarratives, submitReport, publishReport } from '../domain/reports.js';
import { startEvaluation, saveEvaluation, submitEvaluation, publishEvaluation, rubricItems } from '../domain/evaluations.js';
import { claimUpiPayment } from '../domain/upi.js';
import { publishSlots, bookSlot } from '../domain/ptm.js';
import { saveLeaveType, adjustBalance, applyLeave, decideLeave } from '../domain/hr.js';
import { authorise as authoriseMedicine, stopAuthorisation, recordDose } from '../domain/medication.js';
import { saveStaffDoc } from '../domain/staff-docs.js';
import { saveEnquiry, addActivity as addEnquiryActivity, setEnquiryStatus } from '../domain/admissions.js';
import { saveItem, recordMovement } from '../domain/inventory.js';
import { recordIncident, reviewIncident, acknowledgeIncident } from '../domain/incidents.js';
import { createSlip, replySlip } from '../domain/slips.js';
import { saveWeek, weekStart as menuWeekStart, weekDays as menuWeekDays } from '../domain/menu.js';
import { markStaff, checkIn, assignCover, approvedLeaveOn } from '../domain/staff-attendance.js';
import { fileContactRequest } from '../domain/contact-requests.js';
import { starterPresentations } from '../domain/curriculum-starter.js';
import { CONSENT_VERSION } from '../domain/commands.js';
import { startTrip, recordPosition, markChild, endTrip } from '../domain/transport.js';
import { simulationPlan } from '../domain/sim.js';
import { SCHOOL, fakePhone, fakeEmail } from './names.js';

const AY = 'AY2026-27';
const AY_PREV = 'AY2025-26';
const P = { td: 'prog-toddler', pa: 'prog-primary-a', pb: 'prog-primary-b' };
const ID = { principal: 'stf-principal', accountant: 'stf-accountant', tPA: 'stf-teacher-pa', tTD: 'stf-teacher-toddler', tPB: 'stf-teacher-pb', tFloat: 'stf-teacher-float', d1: 'stf-driver-1', d2: 'stf-driver-2' };
const ADMIN = { role: 'admin', id: ID.principal };
const ACCT = { role: 'accountant', id: ID.accountant };

const pad = (n) => String(n).padStart(2, '0');
const isoAt = (date, hh = 11, mm = 0) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0).toISOString();
};
const ctxAt = (date, actor, hh = 11, mm = 0) => ({ actor, now: isoAt(date, hh, mm), today: date });

// tiny deterministic generator so the seed is stable between builds
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 0x19660d) + 0x3c6ef35f) >>> 0; return s / 0x100000000; };
}

// ---------------------------------------------------------------- people
const STAFF = [
  [ID.principal, 'Kavita', 'Exampleton', 'admin', []],
  [ID.accountant, 'Mohan', 'Samplekar', 'accountant', []],
  [ID.tPA, 'Anita', 'Demoson', 'teacher', [P.pa]],
  [ID.tTD, 'Rekha', 'Mockrishnan', 'teacher', [P.td]],
  [ID.tPB, 'Sameer', 'Testwala', 'teacher', [P.pb]],
  [ID.tFloat, 'Joseph', 'Pretendkar', 'teacher', [P.pa, P.pb]],
  [ID.d1, 'Sunil', 'Samplekar', 'driver', []],
  [ID.d2, 'Imran', 'Fakeswaran', 'driver', []],
];

// kids: [first, dob, programKey, routeNo|null, stopSeq|null, feeCategory]
const FAMILIES = [
  { g: [['Meena', 'Notrealsen', 'Mother']], kids: [['Neel', '2023-04-30', 'pa', 1, 3, 'sibling'], ['Vivaan', '2021-01-22', 'pb', null, null, 'regular']] },
  { g: [['Priyanka', 'Demoson', 'Mother']], kids: [['Aarav', '2024-02-11', 'td', 1, 2, 'sibling'], ['Ira', '2022-06-18', 'pa', null, null, 'regular']] },
  { g: [['Kavya', 'Sampleraj', 'Mother']], kids: [['Anaya', '2024-03-27', 'td', null, null, 'sibling'], ['Dev', '2023-02-14', 'pa', null, null, 'regular']] },
  { g: [['Farhan', 'Testwala', 'Father']], kids: [['Vihaan', '2024-05-14', 'td', null, null, 'sibling'], ['Zoya', '2022-12-20', 'pa', null, null, 'regular']] },
  { g: [['Sunita', 'Exampleton', 'Mother']], kids: [['Arjun', '2022-02-03', 'pa', 2, 2, 'regular']] },
  { g: [['Ananya', 'Mockherjee', 'Mother'], ['Subir', 'Mockherjee', 'Father']], kids: [['Diya', '2024-07-02', 'td', null, null, 'regular']] },
  { g: [['Rekha', 'Placeholdar', 'Mother']], kids: [['Kabir', '2024-08-19', 'td', null, null, 'regular']] },
  { g: [['Nadia', 'Specimenova', 'Mother']], kids: [['Meera', '2024-09-30', 'td', 2, 1, 'regular']] },
  { g: [['Vikram', 'Dummyan', 'Father']], kids: [['Reyansh', '2024-10-09', 'td', 1, 1, 'regular']] },
  { g: [['Lakshmi', 'Fakeswaran', 'Mother']], kids: [['Saanvi', '2024-04-21', 'td', null, null, 'regular']] },
  { g: [['Pooja', 'Samplekar', 'Mother']], kids: [['Navya', '2022-09-15', 'pa', 1, 2, 'regular']] },
  { g: [['Deepak', 'Trialsen', 'Father'], ['Shweta', 'Trialsen', 'Mother']], kids: [['Rohan', '2022-11-26', 'pa', 1, 4, 'regular']] },
  { g: [['Geeta', 'Mockrishnan', 'Mother']], kids: [['Tara', '2023-01-08', 'pa', 1, 5, 'regular']] },
  { g: [['Imtiyaz', 'Fictionwala', 'Father']], kids: [['Aditi', '2020-11-05', 'pb', null, null, 'regular']] },
  { g: [['Nisha', 'Pretendkar', 'Mother']], kids: [['Kiara', '2021-04-17', 'pb', 2, 3, 'regular']] },
  { g: [['Oliver', 'Stubbington', 'Father']], kids: [['Rudra', '2021-07-09', 'pb', 2, 4, 'regular']] },
  { g: [['Hema', 'Fakeswaran', 'Mother']], kids: [['Myra', '2021-09-30', 'pb', null, null, 'regular']] },
  { g: [['Tanmay', 'Mockherjee', 'Father']], kids: [['Yash', '2021-11-14', 'pb', 2, 5, 'regular']] },
  { g: [['Alka', 'Specimenova', 'Mother']], kids: [['Sana', '2020-05-23', 'pb', null, null, 'staffWard']] },
  { g: [['Rohit', 'Placeholdar', 'Father']], kids: [['Anika', '2020-02-29', 'pb', 2, 6, 'regular']] },
];

// ---------------------------------------------------------------- transport (fictional locality, plausible Bengaluru coordinates)
const ROUTE_DEFS = [
  {
    id: 'route-1', name: 'Route 1 - Maple Grove East', busNo: 'KA-00-DEMO-01', driverId: ID.d1, feePaise: 450000,
    stops: [['Banyan Circle', 12.8935, 77.6040], ['Lotus Park Gate', 12.8975, 77.5985], ['Cedar Road Junction', 12.9010, 77.5935], ['Mango Lane Corner', 12.9030, 77.5905], ['Peacock Apartments', 12.9060, 77.5862]],
    pickup: ['07:10', '07:18', '07:26', '07:34', '07:42'], drop: ['15:20', '15:28', '15:36', '15:44', '15:52'],
    // Phase 10: this bus's GPS device is read from the tracking server (login: function secrets GPS_BUS1_*)
    gps: { key: 'BUS1', deviceRef: null },
  },
  {
    id: 'route-2', name: 'Route 2 - Lakeview North', busNo: 'KA-00-DEMO-02', driverId: ID.d2, feePaise: 520000,
    stops: [['Willow Heights', 12.9300, 77.5760], ['Heron Lake Gate', 12.9250, 77.5790], ['Jasmine Court', 12.9200, 77.5815], ['Teak Avenue', 12.9150, 77.5835], ['Orchid Residency', 12.9105, 77.5850], ['Acorn Lane End', 12.9075, 77.5858]],
    pickup: ['07:05', '07:12', '07:19', '07:26', '07:33', '07:40'], drop: ['15:15', '15:22', '15:29', '15:36', '15:43', '15:50'],
  },
];

function buildRoute(def) {
  const stops = def.stops.map(([name, lat, lng], i) => ({ id: `${def.id}-stop-${i + 1}`, name, lat, lng, seq: i + 1, scheduledPickup: def.pickup[i], scheduledDrop: def.drop[i] }));
  // path passes exactly through every stop, with a gentle bend between them
  const path = [];
  stops.forEach((s, i) => {
    path.push({ lat: s.lat, lng: s.lng });
    const n = stops[i + 1];
    if (n) path.push({ lat: +((s.lat + n.lat) / 2 + 0.0004).toFixed(5), lng: +((s.lng + n.lng) / 2 - 0.0004).toFixed(5) });
  });
  return { id: def.id, name: def.name, busNo: def.busNo, driverId: def.driverId, attendantId: null, transportFeePaise: def.feePaise, stops, path, ...(def.gps ? { gps: def.gps } : {}) };
}

// ---------------------------------------------------------------- fee data
const HEADS = [
  { id: 'fh-tuition', name: 'Tuition fee (sample)', kind: 'tuition' },
  { id: 'fh-materials', name: 'Montessori materials fee (sample)', kind: 'materials' },
  { id: 'fh-transport', name: 'Transport fee (sample)', kind: 'transport' },
  { id: 'fh-admission', name: 'Admission fee (sample)', kind: 'admission' },
  { id: 'fh-latefee', name: 'Late fee (sample)', kind: 'lateFee' },
];

const tuitionByProgram = { [AY]: { td: 1650000, pa: 1950000, pb: 2100000 }, [AY_PREV]: { td: 1500000, pa: 1800000, pb: 1950000 } };
const materials = { [AY]: 250000, [AY_PREV]: 200000 };
const dueDates = { [AY]: ['2026-06-12', '2026-10-15', '2027-01-15'], [AY_PREV]: ['2025-06-12', '2025-10-15', '2026-01-15'] };

function structureFor(ayId, key) {
  const t = tuitionByProgram[ayId][key];
  const lines = (i) => [{ headId: 'fh-tuition', amountPaise: t }].concat(i === 0 ? [{ headId: 'fh-materials', amountPaise: materials[ayId] }] : []);
  return {
    id: `fst-${ayId}-${key}`, academicYearId: ayId, programId: P[key], siblingDiscountBp: 1000, staffWardDiscountBp: 5000,
    installments: ['Term 1', 'Term 2', 'Term 3'].map((name, i) => ({ name, dueDate: dueDates[ayId][i], lines: lines(i) })),
  };
}

// ---------------------------------------------------------------- build
/** @param {Date} [now] injectable for tests */
export function buildSeed(now = new Date()) {
  const today = todayISO(now);
  const db = createEmptyDb();

  db.school = {
    ...db.school, ...SCHOOL, weeklyOffs: [0, 6], currentAcademicYearId: AY,
    invoicePrefix: 'INV', receiptPrefix: 'RCP', refundPrefix: 'RFD',
    lateFeeRule: { graceDays: 7, mode: 'perDay', amountPaise: 1000, capPaise: 50000, shiftDueToWorkingDay: true },
    // school settings the principal enters (schema v5): fake values only; the privacy contact is left unset on purpose
    reportFooter: { address: SCHOOL.address, phones: [fakePhone(1), fakePhone(2)], email: 'office@example.com', website: 'www.example.com' },
    directorName: 'Asha Exampleton',
    privacyContact: null,
    officeHours: { start: '08:30', end: '16:00', days: [1, 2, 3, 4, 5] },
    upi: { vpa: 'kinfolk.demo@examplebank', payeeName: 'Kinfolk Montessori School (Demo)' },
  };
  db.academicYears = [
    { id: AY_PREV, label: 'AY 2025-26', startDate: '2025-06-01', endDate: '2026-05-31' },
    { id: AY, label: 'AY 2026-27', startDate: '2026-06-01', endDate: '2027-05-31' }, // contiguous with the previous year: no unusable April/May gap
  ];
  db.programs = [
    { id: P.td, name: 'Toddler Community', ageRange: '1.5 to 3 years', teacherIds: [ID.tTD], capacity: 10 },
    { id: P.pa, name: 'Primary A', ageRange: '3 to 4.5 years', teacherIds: [ID.tPA, ID.tFloat], capacity: 12 },
    { id: P.pb, name: 'Primary B', ageRange: '4.5 to 6 years', teacherIds: [ID.tPB, ID.tFloat] },
  ];
  // staff sign in with the email on their staff record (the real app links a new login to staff by exact email)
  const STAFF_EMAIL = { [ID.principal]: 'principal', [ID.accountant]: 'accountant', [ID.tPA]: 'teacher-pa', [ID.tTD]: 'teacher-toddler', [ID.tPB]: 'teacher-pb', [ID.tFloat]: 'teacher-float', [ID.d1]: 'driver1', [ID.d2]: 'driver2' };
  db.staff = STAFF.map(([id, firstName, lastName, role, programIds], i) => ({ id, firstName, lastName, role, programIds, phone: fakePhone(101 + i), email: `${STAFF_EMAIL[id]}@example.com` }));
  db.routes = ROUTE_DEFS.map(buildRoute);

  // guardians + students (bidirectional links built together)
  let gn = 0, sn = 0;
  const stu = {}; // first name -> student id
  const grd = {}; // first name of first child -> first guardian id
  for (const fam of FAMILIES) {
    const gids = fam.g.map(([first, last, relation]) => {
      gn += 1;
      const g = { id: `grd-${pad(gn)}`, firstName: first, lastName: last, relation, phone: fakePhone(200 + gn), email: fakeEmail(first, last, gn), studentIds: [] };
      db.guardians.push(g);
      return g.id;
    });
    for (const [first, dob, pk, routeNo, seq, feeCategory, status] of fam.kids) {
      sn += 1;
      const lastName = fam.g[0][1];
      const route = routeNo ? db.routes[routeNo - 1] : null;
      const s = {
        id: `stu-${pad(sn)}`, firstName: first, lastName, dob, programId: P[pk], admissionNo: `ADM-26-${String(sn).padStart(3, '0')}`,
        status: status || 'active', guardianIds: [...gids], routeId: route ? route.id : null, stopId: route ? route.stops[seq - 1].id : null,
        feeCategory, healthNotes: null, leftOn: null,
      };
      db.students.push(s);
      stu[first] = s.id;
      grd[first] = gids[0];
      for (const gid of gids) db.guardians.find((g) => g.id === gid).studentIds.push(s.id);
    }
  }
  // Progress Report levels (rooms are mixed-age): Toddlers in the Toddler Community; Mont 1-3 by age in Primary A/B.
  // Zoya has no level yet, so "set the level first" can be seen.
  for (const s of db.students) {
    if (s.id === stu.Zoya) continue;
    s.level = s.programId === P.td ? 'toddlers' : s.dob >= '2022-12-01' ? 'mont1' : s.dob >= '2021-01-01' ? 'mont2' : 'mont3';
    s.levelAy = AY;
  }
  db.students.find((s) => s.id === stu.Kabir).healthNotes = 'Mild dust allergy (demo data)';
  // allergies and medical alerts (wave 2), as the school or a parent would record them
  db.students.find((s) => s.id === stu.Diya).healthAlerts = { allergies: 'Peanuts and tree nuts (demo data)', medical: 'Carries an antihistamine syrup in her bag (demo data)', updatedAt: isoAt('2026-06-02', 18, 0), updatedBy: grd.Diya, updatedByRole: 'parent' };
  db.students.find((s) => s.id === stu.Tara).healthAlerts = { allergies: '', medical: 'Mild asthma: inhaler with the class teacher (demo data)', updatedAt: isoAt('2026-06-03', 10, 0), updatedBy: ID.principal, updatedByRole: 'admin' };
  db.students.find((s) => s.id === stu.Anika).healthNotes = 'Uses a spectacle prescription (demo data)';

  // consents the families gave in the demo: the app account and photos for every child, except one deliberate gap
  // (Zoya) so the "no photo consent" state can be seen. Fake ids and evidence only.
  const at0 = isoAt('2026-06-01', 10, 0);
  for (const s of db.students) {
    for (const gid of s.guardianIds) {
      for (const purpose of ['app_account', 'photos']) {
        if (purpose === 'photos' && s.id === stu.Zoya) continue;
        db.consents.push({ id: `cns-demo-${gid}-${s.id}-${purpose}`, guardianId: gid, studentId: s.id, purpose, version: CONSENT_VERSION, textHash: null, givenAt: at0, withdrawnAt: null, evidence: { method: 'demo seed (fake data)', inviteId: null } });
      }
    }
  }

  db.feeHeads = HEADS.map((h) => ({ ...h }));

  appendAudit(db, { actor: { role: 'system', id: 'seed' }, now: isoAt(today, 6, 0), today }, { entity: 'seed', entityId: 'seed', action: 'build', summary: 'Demo database built from seed data (fake data only)' });

  // ---------------------------------------------------------------- curriculum (the starter list, loaded as the command would)
  db.presentations = starterPresentations().map((p, i) => ({ id: `pres-${String(i + 1).padStart(3, '0')}`, ...p }));
  appendAudit(db, { actor: { role: 'admin', id: ID.principal }, now: isoAt('2026-06-01', 9, 0), today: '2026-06-01' }, { entity: 'curriculum', entityId: '-', action: 'loadStarter', summary: `starter list loaded: ${db.presentations.length} presentations` });

  // ---------------------------------------------------------------- calendar (manual entries; the CSV adds the rest)
  const calCtx = ctxAt('2026-06-01', ADMIN);
  const ev = (type, title, startDate, endDate, programIds = [], description = '') =>
    createEvent(db, { academicYearId: AY, type, title: `${title} (sample)`, startDate, endDate, programIds, description }, calCtx);
  createEvent(db, { academicYearId: AY, type: 'holiday', title: 'Independence Day (sample — verify with school)', startDate: '2026-08-15', endDate: '2026-08-15', programIds: [], description: '' }, calCtx);
  ev('event', "Teachers' Day celebration", '2026-09-05', '2026-09-05');
  ev('holiday', 'Toddler Community: staff training day', '2026-10-13', '2026-10-13', [P.td], 'Toddler programme closed; other programmes run as usual.');
  ev('ptm', 'Parent-teacher meeting - Primary A and B', '2026-10-17', '2026-10-17', [P.pa, P.pb], 'Primary programmes only.');
  ev('workingSaturday', 'Working Saturday', '2026-11-07', '2026-11-07');
  ev('event', "Children's Day celebration", '2026-11-14', '2026-11-14');
  ev('event', 'Annual Day', '2026-12-18', '2026-12-18');
  ev('halfDay', 'Half day before winter break', '2026-12-23', '2026-12-23');

  // ---------------------------------------------------------------- fees
  for (const key of ['td', 'pa', 'pb']) {
    saveStructure(db, structureFor(AY_PREV, key), ctxAt('2025-05-20', ADMIN));
    saveStructure(db, structureFor(AY, key), ctxAt('2026-05-20', ADMIN));
  }

  const invoiceOf = (first, installment) => db.invoices.find((i) => i.studentId === stu[first] && i.academicYearId === AY && i.installmentName === installment && i.status !== 'cancelled');
  const events = [];
  let order = 0;
  const at = (date, fn) => events.push({ date, order: order++, fn });
  const payFull = (first, date, mode, reference, inst = 'Term 1', extraPaise = 0) => at(date, () => {
    const inv = invoiceOf(first, inst);
    recordPayment(db, { studentId: stu[first], amountPaise: invoiceBalance(db, inv) + extraPaise, mode, reference, paidOn: date, guardianId: grd[first] }, ctxAt(date, ACCT));
  });
  const payPart = (first, date, mode, reference, pct, inst = 'Term 1') => at(date, () => {
    const inv = invoiceOf(first, inst);
    const amt = Math.floor((invoiceBalance(db, inv) * pct) / 100 / 10000) * 10000; // whole hundreds of rupees
    recordPayment(db, { studentId: stu[first], amountPaise: amt, mode, reference, paidOn: date, guardianId: grd[first] }, ctxAt(date, ACCT));
  });

  at('2026-06-01', () => { for (const key of ['td', 'pa', 'pb']) generateInvoices(db, { academicYearId: AY, programId: P[key], installmentName: 'Term 1' }, ctxAt('2026-06-01', ADMIN)); });
  payFull('Saanvi', '2026-06-03', 'cash', null);
  payFull('Aarav', '2026-06-04', 'upi', 'UPI-DEMO-1041');
  payFull('Ira', '2026-06-04', 'upi', 'UPI-DEMO-1042');
  payFull('Anaya', '2026-06-05', 'cash', null);
  payFull('Dev', '2026-06-05', 'bank', 'NEFT-DEMO-2210');
  payFull('Neel', '2026-06-06', 'upi', 'UPI-DEMO-1050');
  payFull('Vivaan', '2026-06-06', 'upi', 'UPI-DEMO-1051');
  payFull('Vihaan', '2026-06-08', 'bank', 'NEFT-DEMO-2214');
  payFull('Zoya', '2026-06-08', 'cash', null);
  payFull('Navya', '2026-06-08', 'cash', null);
  payFull('Arjun', '2026-06-09', 'cheque', 'CHQ-DEMO-000417');
  payFull('Kabir', '2026-06-09', 'upi', 'UPI-DEMO-1060');
  payPart('Diya', '2026-06-10', 'cash', null, 50);
  payFull('Tara', '2026-06-10', 'upi', 'UPI-DEMO-1063');
  payFull('Aditi', '2026-06-10', 'cash', null);
  payFull('Kiara', '2026-06-11', 'bank', 'NEFT-DEMO-2219');
  payFull('Reyansh', '2026-06-11', 'cash', null);
  payFull('Myra', '2026-06-11', 'upi', 'UPI-DEMO-1071');
  payFull('Sana', '2026-06-11', 'cash', null);
  at('2026-06-12', () => {
    const cheque = db.payments.find((p) => p.reference === 'CHQ-DEMO-000417');
    cancelPayment(db, cheque.id, 'Cheque dishonoured by the bank', ctxAt('2026-06-12', ACCT, 10, 30));
  });
  payFull('Arjun', '2026-06-12', 'cash', null);
  payFull('Anika', '2026-06-12', 'upi', 'UPI-DEMO-1075');
  payPart('Rohan', '2026-06-12', 'upi', 'UPI-DEMO-1076', 60);
  payPart('Yash', '2026-06-12', 'cash', null, 30);
  at('2026-07-02', () => {
    const inv = invoiceOf('Saanvi', 'Term 1');
    const pay = db.payments.find((p) => p.studentId === stu.Saanvi && p.status === 'valid');
    refund(db, { paymentId: pay.id, invoiceId: inv.id, amountPaise: pay.amountPaise, mode: 'cash', reference: null, date: '2026-07-02', reason: 'Child withdrew before the term began; full fee refunded' }, ctxAt('2026-07-02', ACCT));
    cancelInvoice(db, inv.id, 'Child withdrew; fee refunded in full', ctxAt('2026-07-02', ACCT));
    const left = db.students.find((s) => s.id === stu.Saanvi);
    left.status = 'left';
    left.leftOn = '2026-07-02';
  });
  at('2026-09-14', () => { for (const key of ['td', 'pb']) generateInvoices(db, { academicYearId: AY, programId: P[key], installmentName: 'Term 2' }, ctxAt('2026-09-14', ADMIN)); });
  payFull('Aarav', '2026-09-20', 'cash', null, 'Term 2');
  payPart('Anaya', '2026-09-21', 'upi', 'UPI-DEMO-1103', 50, 'Term 2');
  payFull('Aditi', '2026-09-22', 'upi', 'UPI-DEMO-1104', 'Term 2', 50000); // pays ₹500 extra -> credit on account
  at('2026-09-24', () => {
    const inv = invoiceOf('Kabir', 'Term 2');
    mockOnlinePayment(db, { studentId: stu.Kabir, invoiceIds: [inv.id], guardianId: grd.Kabir }, ctxAt('2026-09-24', { role: 'parent', id: grd.Kabir }, 19, 15));
  });
  payPart('Diya', '2026-09-28', 'cash', null, 40, 'Term 2');
  payFull('Myra', '2026-09-30', 'upi', 'UPI-DEMO-1112', 'Term 2');
  payFull('Sana', '2026-10-01', 'cash', null, 'Term 2');

  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order));
  for (const e of events) e.fn();

  // ---------------------------------------------------------------- notices
  const noticeDate = new Map();
  const sendOn = (date, actor, notice) => { const n = sendNotice(db, notice, ctxAt(date, actor, 9, 30)); noticeDate.set(n.id, date); return n; };
  const engage = (notice, { skipRead = [], skipAck = [], salt = 0 }) => {
    const recs = db.noticeReceipts.filter((r) => r.noticeId === notice.id);
    recs.forEach((r, i) => {
      const day = noticeDate.get(notice.id);
      if (skipRead.includes(r.guardianId) || (i + salt) % 5 === 0) return;
      markNoticeRead(db, notice.id, r.guardianId, ctxAt(addDays(day, 1), ADMIN, 8 + (i % 6), 10 + i));
      if (notice.requiresAck && !skipAck.includes(r.guardianId) && (i + salt) % 3 !== 1) acknowledgeNotice(db, notice.id, r.guardianId, ctxAt(addDays(day, 1), ADMIN, 9 + (i % 6), 5 + i));
    });
  };
  const n1 = sendOn('2026-09-10', ADMIN, { title: 'Term 2 begins - fee reminder', body: 'Term 2 invoices are being issued from 14 September and are due on 15 October. You can view invoices and pay from the Fees tab. Sample text for the demo.', audience: { scope: 'school' }, requiresAck: false, important: true });
  const n2 = sendOn('2026-09-18', ADMIN, { title: 'Field trip to the city farm: permission slip', body: 'Primary A and B visit the city farm next month. Please acknowledge to give permission for your child to travel with the class. Sample text for the demo.', audience: { scope: 'program', programIds: [P.pa, P.pb] }, requiresAck: true, important: false });
  const n3 = sendOn('2026-09-22', { role: 'teacher', id: ID.tTD }, { title: 'Please send a spare set of clothes', body: 'Toddlers sometimes need a change of clothes. Please keep a labelled spare set in the bag. Sample text for the demo.', audience: { scope: 'program', programIds: [P.td] }, requiresAck: false, important: false });
  const n4 = sendOn('2026-09-25', ADMIN, { title: 'Seasonal flu advisory', body: 'Please keep your child at home if they have a fever, and let us know. Acknowledge that you have read this advisory. Sample text for the demo.', audience: { scope: 'school' }, requiresAck: true, important: true });
  const route2Kids = db.students.filter((s) => s.routeId === 'route-2' && s.status === 'active').map((s) => s.id);
  const n5 = sendOn('2026-09-28', ADMIN, { title: 'Route 2 morning pickup timings revised', body: 'From Monday the Route 2 morning pickup starts five minutes earlier. See the Bus tab for the new stop times. Sample text for the demo.', audience: { scope: 'students', studentIds: route2Kids }, requiresAck: false, important: false });
  const n6 = sendOn('2026-10-01', ADMIN, { title: 'Parent-teacher meeting - Primary A and B', body: 'The parent-teacher meeting for Primary A and B is on Saturday 17 October. Slots will be shared by the class teacher. Sample text for the demo.', audience: { scope: 'program', programIds: [P.pa, P.pb] }, requiresAck: false, important: false });
  // a demo attachment on the PTM notice: a drawing (no stored object; the real app takes PDF/JPEG/PNG files)
  db.noticeFiles.push({ id: 'nfl-demo-1', noticeId: n6.id, name: 'Meeting plan (sample).svg', mime: 'image/svg+xml', bytes: null, sha256: null, width: 200, height: 150,
    path: 'demo/nfl-demo-1', status: 'attached', uploadedBy: ID.principal, uploadedAt: isoAt('2026-10-01', 9, 25), attachedAt: isoAt('2026-10-01', 9, 30),
    removedAt: null, objectDeletedAt: null, demo: { illustration: 'numberRods' } });
  const g1 = grd.Neel; // the "parent with siblings" persona keeps to-dos open: no ack on the field-trip slip or the flu advisory
  engage(n1, { salt: 1 });
  engage(n2, { skipAck: [g1], salt: 0 });
  engage(n3, { salt: 2 });
  engage(n4, { skipAck: [g1], salt: 0 });
  engage(n5, { salt: 3 });
  engage(n6, { skipRead: [g1], salt: 1 });

  // ---------------------------------------------------------------- threads
  const par = (first) => ({ role: 'parent', id: grd[first] });
  const tea = (id) => ({ role: 'teacher', id });
  const t1 = openThread(db, { guardianId: grd.Neel, studentId: stu.Neel, subject: 'Afternoon nap and pickup', body: 'Neel seems tired after lunch. Could he have a short rest before pickup? Sample text for the demo.' }, ctxAt(addDays(today, -3), par('Neel'), 12, 5)).thread;
  markThreadRead(db, t1.id, ctxAt(addDays(today, -3), tea(ID.tPA), 14, 10));
  replyThread(db, t1.id, 'Of course. We will give him a quiet rest corner after lunch and tell you how it goes.', ctxAt(addDays(today, -3), tea(ID.tPA), 14, 20));
  markThreadRead(db, t1.id, ctxAt(addDays(today, -3), par('Neel'), 18, 0));
  replyThread(db, t1.id, 'Thank you. He slept well last night, so let us see how today goes.', ctxAt(addDays(today, -2), par('Neel'), 8, 45));
  const t2 = openThread(db, { guardianId: grd.Ira, studentId: stu.Ira, subject: 'Water bottle missing', body: 'Ira came home without her blue water bottle. Could you check the classroom shelf? Sample text for the demo.' }, ctxAt(addDays(today, -1), par('Ira'), 16, 40)).thread;
  const t3 = openThread(db, { guardianId: grd.Anaya, studentId: stu.Anaya, subject: 'Feeding schedule', body: 'Anaya usually has a snack at 10. Is that fine at school? Sample text for the demo.' }, ctxAt(addDays(today, -5), par('Anaya'), 9, 10)).thread;
  markThreadRead(db, t3.id, ctxAt(addDays(today, -5), tea(ID.tTD), 11, 20));
  replyThread(db, t3.id, 'Yes, snack is at 10:00 and lunch at 12:00. She is eating well.', ctxAt(addDays(today, -5), tea(ID.tTD), 11, 30));
  markThreadRead(db, t3.id, ctxAt(addDays(today, -4), par('Anaya'), 8, 30));
  const t4 = openThread(db, { guardianId: grd.Aditi, studentId: stu.Aditi, subject: 'Early pickup on Friday', body: 'My brother will collect Aditi at 12:30 this Friday. Sample text for the demo.' }, ctxAt(addDays(today, -6), par('Aditi'), 10, 0)).thread;
  markThreadRead(db, t4.id, ctxAt(addDays(today, -6), tea(ID.tPB), 11, 5));
  replyThread(db, t4.id, 'Noted. Please ask him to carry an ID and sign at the gate.', ctxAt(addDays(today, -6), tea(ID.tPB), 11, 15));
  markThreadRead(db, t4.id, ctxAt(addDays(today, -6), par('Aditi'), 12, 0));
  closeThread(db, t4.id, ctxAt(addDays(today, -5), tea(ID.tPB), 9, 0));
  // t2 and the last reply on t1 stay unread by the teacher
  void t2;

  // ---------------------------------------------------------------- attendance (last 14 days) and diary (last 3 school days)
  const programOf = (s) => s.programId;
  const active = db.students.filter((s) => s.status === 'active');
  const days = dateRange(addDays(today, -13), today);
  const rnd = lcg(2026);
  const workingDays = [];
  for (const d of days) {
    if (isWeekend(d, db.school.weeklyOffs) && !isWorkingDay(db, d, P.pa)) continue;
    for (const pid of Object.values(P)) {
      if (!isWorkingDay(db, d, pid)) continue;
      if (d === today && pid === P.pa) continue; // leave today's Primary A register open for the demo
      const entries = active.filter((s) => programOf(s) === pid).map((s) => {
        const r = rnd() * 100;
        return { studentId: s.id, status: r < 84 ? 'present' : r < 90 ? 'late' : r < 97 ? 'absent' : 'leave' };
      });
      const marker = tea(pid === P.td ? ID.tTD : pid === P.pa ? ID.tPA : ID.tPB);
      markAttendance(db, d, entries, d === today ? { actor: marker, now: now.toISOString(), today } : ctxAt(d, marker, 9, 45));
    }
    if (!workingDays.includes(d)) workingDays.push(d);
  }

  const recent = workingDays.filter((d) => d < today || now.getHours() >= 15).slice(-3); // entries are stamped 15:00, so none 'from the future' for today
  const AREAS = ['practicalLife', 'sensorial', 'language', 'math', 'culture'];
  // [observation text, presentation name in the starter list (same area), illustration drawn for the demo photo | null]
  const OBS = {
    practicalLife: [['Poured water between two jugs without spilling.', 'Pouring water between jugs', 'pouringJugs'], ['Buttoned and unbuttoned the dressing frame on her own.', 'Dressing frame: large buttons', null], ['Wiped the table carefully after snack.', 'Table washing', null]],
    sensorial: [['Matched the pink tower cubes in order, then rebuilt it from memory.', 'Pink tower', 'pinkTower'], ['Sorted the colour tablets into three shades.', 'Colour tablets: box 3', 'colourTablets'], ['Explored the sound cylinders with focus.', 'Sound cylinders', null]],
    language: [['Traced sandpaper letters and said the sounds aloud.', 'Sandpaper letters: group 1', null], ['Built three-letter words with the moveable alphabet.', 'Moveable alphabet: three-letter words', 'movableAlphabet'], ['Listened to a story and retold the middle part.', 'Storytelling and retelling', null]],
    math: [['Counted the number rods up to ten with one-to-one touch.', 'Number rods', 'numberRods'], ['Worked with the spindle boxes, counting to nine.', 'Spindle boxes', null], ['Matched numerals to quantities with the cards and counters.', 'Cards and counters', null]],
    culture: [['Placed the continent puzzle pieces with the correct names.', 'Puzzle map of the world', 'continentPuzzle'], ['Watered the classroom plants and described the leaves.', 'Parts of a leaf', null], ['Sorted living and non-living objects.', 'Living and non-living', null]],
  };
  const presId = (area, name) => db.presentations.find((p) => p.area === area && p.name === name).id;
  const photoConsent = (studentId) => studentId !== stu.Zoya; // the one demo child without photo consent
  /** One observation (domain function), optionally shared and with a demo photo (an SVG illustration of the material; never people). */
  const observe = (s, date, areaIdx, textIdx, c, shared) => {
    const area = AREAS[areaIdx];
    const [text, presName, illustration] = OBS[area][textIdx];
    const o = addObservation(db, { studentId: s.id, date, area, presentationId: presId(area, presName), text }, c);
    if (shared) shareObservation(db, o.id, c);
    if (illustration && photoConsent(s.id)) {
      db.photos.push({ id: `pho-${o.id.slice(4)}`, observationId: o.id, studentId: s.id, path: null, status: 'ready', bytes: null, width: 200, height: 150, sha256: null, takenBy: c.actor.id,
        createdAt: c.now, readyAt: c.now, soloConfirmedBy: c.actor.id, deleteReason: null, rejectReason: null, objectDeletedAt: null, demo: { illustration } });
    }
    return o;
  };
  const ACT = ['Group songs and finger play in the circle.', 'Painting with sponges on large paper.', 'Outdoor play in the garden with sand and water.', 'Story time with picture cards.'];
  const dr = lcg(77);
  recent.forEach((d, di) => {
    active.forEach((s, si) => {
      if (!isWorkingDay(db, d, s.programId)) return; // programme closed that day (e.g. the Toddler-only closure)
      const c = ctxAt(d, tea(s.programId === P.td ? ID.tTD : s.programId === P.pa ? ID.tPA : ID.tPB), 15, 0); // end of day, after the nap
      const present = db.attendance.find((a) => a.date === d && a.studentId === s.id);
      if (present && (present.status === 'absent' || present.status === 'leave')) return; // no diary for absent children
      addDiaryEntry(db, { studentId: s.id, date: d, type: 'meal', data: { meal: 'lunch', ate: dr() < 0.7 ? 'all' : 'some', note: '' } }, c);
      if (s.programId === P.td) addDiaryEntry(db, { studentId: s.id, date: d, type: 'sleep', data: { from: '12:40', to: dr() < 0.5 ? '14:10' : '14:25' } }, c);
      else observe(s, d, (si + di) % AREAS.length, (si + di) % 3, c, (si + di) % 2 === 0);
      if ((si + di) % 4 === 0) addDiaryEntry(db, { studentId: s.id, date: d, type: 'activity', data: { text: ACT[(si + di) % ACT.length] } }, c);
      if ((si + di) % 11 === 0) addDiaryEntry(db, { studentId: s.id, date: d, type: 'health', data: { temperatureC: Number((36.6 + (si % 3) * 0.1).toFixed(1)), note: 'Routine check, no concerns.' } }, c);
    });
  });

  // ---------------------------------------------------------------- absences reported in advance, pick-up people, recent pick-ups
  {
    const par = (gid) => ({ role: 'parent', id: gid });
    const nextWorking = (from, pid) => { let d = addDays(from, 1); for (let i = 0; i < 14 && !isWorkingDay(db, d, pid); i++) d = addDays(d, 1); return d; };
    const day1 = nextWorking(today, P.pa), day2 = nextWorking(day1, P.pa);
    const gOf = (first) => db.students.find((s) => s.id === stu[first]).guardianIds[0];
    // Neel: reported yesterday evening, not yet seen; Ira: seen by the teacher; Dev: today, if today is a school day
    requestLeave(db, { studentId: stu.Neel, fromDate: day1, toDate: day1, reason: 'Family function out of town' }, ctxAt(addDays(today, -1), par(gOf('Neel')), 19, 30), gOf('Neel'));
    const ira = requestLeave(db, { studentId: stu.Ira, fromDate: day2, toDate: day2, reason: '' }, ctxAt(addDays(today, -2), par(gOf('Ira')), 20, 5), gOf('Ira'));
    markLeaveSeen(db, ira.id, ctxAt(addDays(today, -1), tea(ID.tPA), 9, 5));
    if (isWorkingDay(db, today, P.pa)) requestLeave(db, { studentId: stu.Dev, fromDate: today, toDate: today, reason: 'Dentist appointment' }, { actor: par(gOf('Dev')), now: isoAt(today, 7, 30), today }, gOf('Dev'));
    const contact = (first, name, relation, n) => addPickupContact(db, { studentId: stu[first], name, relation, phone: fakePhone(n) }, ctxAt('2026-06-03', par(gOf(first)), 18, 0));
    const grandma = contact('Neel', 'Sarla Notrealsen', 'Grandmother', 301);
    contact('Ira', 'Ramesh Demoson', 'Uncle', 302);
    contact('Aarav', 'Lata Demoson', 'Grandmother', 303);
    // the last two school days of Primary A: who collected each child who was there (Neel by his grandmother once)
    for (const d of workingDays.filter((x) => x < today && isWorkingDay(db, x, P.pa)).slice(-2)) {
      active.filter((s) => s.programId === P.pa).forEach((s, i) => {
        const a = db.attendance.find((x) => x.date === d && x.studentId === s.id);
        if (!a || a.status === 'absent' || a.status === 'leave') return;
        const by = s.id === stu.Neel && d === workingDays.filter((x) => x < today).at(-1) ? { kind: 'contact', id: grandma.id } : { kind: 'guardian', id: s.guardianIds[0] };
        recordPickup(db, { studentId: s.id, date: d, collectedBy: by, time: `15:${pad(30 + i)}` }, ctxAt(d, tea(ID.tPA), 15, 30 + i));
      });
    }
    // schema v11 (Phase 7A): pick-up changes for one day. Neel's grandmother (on the family's list) collects him today, sent
    // last evening and not yet seen (on the next school day when today is not one); Ira will be collected late on the next
    // school day.
    const neelDay = isWorkingDay(db, today, P.pa) ? today : day2;
    requestPickupChange(db, { studentId: stu.Neel, date: neelDay, kind: 'collector', contactId: grandma.id, time: '15:30', note: 'Grandmother collects today (sample)' },
      ctxAt(addDays(today, -1), par(gOf('Neel')), 20, 15), gOf('Neel'));
    requestPickupChange(db, { studentId: stu.Ira, date: day1, kind: 'late', time: '16:15', note: 'Stuck at work until four (sample)' },
      ctxAt(addDays(today, -1), par(gOf('Ira')), 21, 0), gOf('Ira'));
  }

  // ---------------------------------------------------------------- learning history for a few children (June to September)
  // Observations over four weeks (alternate ones shared with the family) and the progress that goes with them, so the
  // progress view and the termly report have something to show. Every row goes through the domain functions.
  const LEARNERS = ['Neel', 'Ira', 'Dev', 'Zoya', 'Navya', 'Vivaan', 'Aditi', 'Kiara'];
  const HISTORY_DATES = ['2026-06-24', '2026-07-15', '2026-08-12', '2026-09-09'];
  LEARNERS.forEach((first, ki) => {
    const s = db.students.find((x) => x.id === stu[first]);
    const teacher = tea(s.programId === P.pb ? ID.tPB : ID.tPA);
    const seen = [];
    HISTORY_DATES.forEach((d, j) => {
      const areaIdx = (ki + j) % AREAS.length;
      const textIdx = (ki + j) % 3;
      const o = observe(s, d, areaIdx, textIdx, ctxAt(d, teacher, 15, 0), j % 2 === 0);
      seen.push({ pid: o.presentationId, d });
    });
    const rec = (pid, status, date, note = '') => recordProgress(db, { studentId: s.id, presentationId: pid, status, date, note }, ctxAt(date, teacher, 15, 10));
    rec(seen[0].pid, 'introduced', seen[0].d);
    rec(seen[0].pid, 'practising', seen[1].d, 'Repeats it independently');
    rec(seen[0].pid, 'mastered', seen[3].d);
    rec(seen[1].pid, 'introduced', seen[1].d);
    rec(seen[1].pid, 'practising', seen[3].d);
    rec(seen[2].pid, 'practising', seen[2].d, 'Arrived already working with this material');
    rec(seen[3].pid, 'introduced', seen[3].d);
  });

  // Term 1 reports: Neel's is published (what the family reads and prints); Ira's waits for the principal; Vivaan's is a draft.
  const NARR = {
    overall: 'A settled, curious child who chooses work with care. Sample text for the demo.',
    practicalLife: 'Works independently on pouring and dressing work and tidies up afterwards.',
    sensorial: 'Enjoys grading and matching work and returns to the same material to repeat it.',
    language: 'Is building confidence with the sounds of letters and early word building.',
    math: 'Counts with one-to-one touch and is ready for the next quantity work.',
    culture: 'Shows interest in plants, animals and maps and asks many questions.',
  };
  const T1 = { academicYearId: AY, termName: 'Term 1', fromDate: '2026-06-01', toDate: '2026-09-30' };
  const reportFor = (first, stage) => {
    const s = db.students.find((x) => x.id === stu[first]);
    const teacher = tea(s.programId === P.pb ? ID.tPB : ID.tPA);
    const r = generateReport(db, { studentId: s.id, ...T1 }, ctxAt('2026-10-01', teacher, 10, 0));
    saveNarratives(db, r.id, { narratives: NARR, revision: r.revision }, ctxAt('2026-10-01', teacher, 10, 30));
    if (stage === 'draft') return;
    submitReport(db, r.id, ctxAt('2026-10-01', teacher, 11, 0));
    if (stage === 'published') publishReport(db, r.id, ctxAt('2026-10-01', ADMIN, 14, 0));
  };
  reportFor('Neel', 'published');
  reportFor('Ira', 'submitted');
  reportFor('Vivaan', 'draft');

  // ---------------------------------------------------------------- the weekly lesson planner (schema v11, Primary A)
  // This week: the next lesson in two areas for four children (from the next-lessons suggestions), three given on their planned days (those that have come)
  // through the same progress record as the Progress tab; last week: two lessons, one given, one offered as "not yet given".
  {
    const teacher = tea(ID.tPA);
    const week = mondayOf(today), last = addDays(week, -7);
    const at = (date, hh, mm) => (date === today ? { actor: teacher, now: now.toISOString(), today } : ctxAt(date, teacher, hh, mm));
    const kids = db.students.filter((x) => x.programId === P.pa && x.status === 'active').slice(0, 5);
    const nextFor = (kid) => nextLessonsForChild({ presentations: db.presentations, state: deriveState(db.progressEvents.filter((e) => e.studentId === kid.id)), student: kid, today })
      .areas.filter((a) => a.next.length).map((a) => a.next[0].id);
    const give = (item, date) => markGiven(db, item.id, recordProgress(db, { studentId: item.studentId, presentationId: item.presentationId, status: 'introduced', date, note: '' }, at(date, 11, 0)), at(date, 11, 1));
    const prev = addPlanItems(db, { programId: P.pa, week: last, items: [{ studentId: kids[4].id, presentationId: nextFor(kids[4])[0], day: last },
      { studentId: kids[4].id, presentationId: nextFor(kids[4])[1], day: addDays(last, 2) }] }, ctxAt(addDays(last, -2), teacher, 17, 0));
    give(prev.items[0], last);
    const items = kids.slice(0, 4).flatMap((k, i) => nextFor(k).slice(0, 2).map((pid, j) => ({ studentId: k.id, presentationId: pid, day: planWeekDays(week)[(i + j) % 5] })));
    const plan = addPlanItems(db, { programId: P.pa, week, items }, ctxAt(addDays(week, -2), teacher, 17, 30));
    // a lesson is given on its planned day, and only when that day has come (the seed is relative to today)
    for (const it of plan.items.slice(0, 3)) if (it.day && it.day <= today) give(it, it.day);
  }

  // ---------------------------------------------------------------- signatures (drawn scribbles, src/seed/signatures.js) and Progress Reports
  // Signatures on file for the Primary A teachers, the principal and the director; the Toddler and Primary B teachers
  // have none yet. Demo rows have no stored object: the app draws the SVG.
  const sig = (ownerKind, staffId, svg) => db.signatures.push({ id: `sig-demo-${staffId || 'director'}`, ownerKind, staffId, path: `demo/${staffId || 'director'}.svg`, mime: 'image/svg+xml',
    bytes: null, sha256: null, width: 300, height: 90, status: 'ready', uploadedBy: ID.principal, uploadedAt: isoAt('2026-06-01', 9, 30), removedBy: null, removedAt: null,
    objectDeletedAt: null, demo: { svg } });
  sig('staff', ID.tPA, 'sig1');
  sig('staff', ID.tFloat, 'sig2');
  sig('staff', ID.principal, 'sig3');
  sig('director', null, 'sig4');
  {
    // Neel's 2025-26 report (he was in the Toddlers' form then) is published; Navya's 2026-27 one waits for the principal;
    // Ira's is a draft half rated. Ratings are spread deterministically over each scale.
    const rate = (level, k) => Object.fromEntries(rubricItems(level).map((it, i) => [it.key, it.values[(i * 7 + k) % 3 === 0 ? 0 : 1]]));
    const tc = ctxAt('2026-05-20', tea(ID.tPA), 11, 0);
    const neel = db.students.find((s) => s.id === stu.Neel);
    neel.level = 'toddlers';
    let e = startEvaluation(db, { studentId: neel.id, academicYearId: AY_PREV }, tc);
    e = saveEvaluation(db, e.id, { ratings: rate('toddlers', 1), remarks: 'A cheerful, curious child who settled well and enjoys practical life work. Sample text for the demo.',
      attendance: { workingDays: 196, present: 181, reason: 'Register kept on paper in 2025-26 (demo)' }, revision: e.revision }, tc);
    submitEvaluation(db, e.id, {}, tc);
    publishEvaluation(db, e.id, {}, ctxAt('2026-05-25', ADMIN, 10, 0));
    neel.level = 'mont1';
    const navya = db.students.find((s) => s.id === stu.Navya);
    let n = startEvaluation(db, { studentId: navya.id, academicYearId: AY }, { actor: tea(ID.tPA), now: isoAt(today, 8, 0), today });
    n = saveEvaluation(db, n.id, { ratings: rate(navya.level, 2), remarks: 'Works with concentration and helps younger children. Sample text for the demo.', revision: n.revision }, { actor: tea(ID.tPA), now: isoAt(today, 8, 10), today });
    submitEvaluation(db, n.id, {}, { actor: tea(ID.tPA), now: isoAt(today, 8, 20), today });
    const ira = db.students.find((s) => s.id === stu.Ira);
    const i0 = startEvaluation(db, { studentId: ira.id, academicYearId: AY }, { actor: tea(ID.tPA), now: isoAt(today, 8, 30), today });
    const half = Object.fromEntries(Object.entries(rate(ira.level, 0)).slice(0, 20));
    saveEvaluation(db, i0.id, { ratings: half, revision: i0.revision }, { actor: tea(ID.tPA), now: isoAt(today, 8, 40), today });
  }

  // ---------------------------------------------------------------- wave 2: an office conversation, a "please send", a UPI claim, PTM slots
  {
    const nowCtx = (actor, hh, mm) => ({ actor, now: isoAt(today, hh, mm), today });
    const t = openThread(db, { guardianId: grd.Neel, studentId: stu.Neel, subject: 'Receipt for the Term 2 fee', body: 'Could you send the receipt for the Term 2 fee again? Sample text for the demo.', to: 'accountant' },
      ctxAt(addDays(today, -2), par('Neel'), 18, 10)).thread;
    replyThread(db, t.id, 'Of course: it is under Fees > Receipts in the app; we have marked it for you. Sample text for the demo.', ctxAt(addDays(today, -1), ACCT, 10, 5));
    const diya = db.students.find((s) => s.id === stu.Diya);
    if (diya.status === 'active') addDiaryEntry(db, { studentId: diya.id, date: today, type: 'needs', data: { items: ['spareClothes', 'wipes'], note: '' } }, nowCtx(tea(ID.tTD), 11, 0));
    const rohanInv = invoiceOf('Rohan', 'Term 1');
    claimUpiPayment(db, { studentId: stu.Rohan, invoiceIds: [rohanInv.id], amountPaise: Math.min(500000, invoiceBalance(db, rohanInv)), reference: 'UPIDEMO3001', paidOn: today },
      nowCtx(par('Rohan'), 8, 15), grd.Rohan);
    let d = addDays(today, 10);
    for (let i = 0; i < 14 && !isWorkingDay(db, d, P.pa); i++) d = addDays(d, 1);
    const ptm = createEvent(db, { academicYearId: AY, type: 'ptm', title: 'Parent-teacher meeting - Primary A (sample)', startDate: d, endDate: d, programIds: [P.pa], description: 'Book a slot in the app.' }, nowCtx(ADMIN, 9, 0));
    const { slots } = publishSlots(db, { eventId: ptm.id, programId: P.pa, from: '15:00', to: '16:00', minutes: 15, teacherId: ID.tPA }, nowCtx(tea(ID.tPA), 9, 30));
    bookSlot(db, slots[1].id, stu.Neel, nowCtx(par('Neel'), 19, 0), grd.Neel);
  }

  // ---------------------------------------------------------------- staff leave (schema v6): sample leave types and
  // allowances (the school sets its own), one opening balance, and requests waiting, approved and rejected
  {
    const hctx = (actor, date, hh = 9) => ({ actor, now: isoAt(date, hh, 0), today: date });
    const workDay = (from, step) => { let d = from; for (let i = 0; i < 14 && !isWorkingDay(db, d); i++) d = addDays(d, step); return d; };
    const cl = saveLeaveType(db, { name: 'Casual leave (sample)', code: 'CL', daysPerYear: 12, halfDayAllowed: true }, ctxAt('2026-06-01', ADMIN));
    const sl = saveLeaveType(db, { name: 'Sick leave (sample)', code: 'SL', daysPerYear: 6, halfDayAllowed: true }, ctxAt('2026-06-01', ADMIN));
    const lwp = saveLeaveType(db, { name: 'Leave without pay (sample)', code: 'LWP', daysPerYear: null, halfDayAllowed: false }, ctxAt('2026-06-01', ADMIN));
    adjustBalance(db, { staffId: ID.tPB, typeId: cl.id, academicYearId: AY, days: -2, reason: 'Joined in August: allowance for the part year' }, ctxAt('2026-08-03', ADMIN));
    const inYear = (d) => d >= '2026-06-01' && d <= '2027-05-31';
    const asked = addDays(today, -6);
    // the floating teacher is away today (approved last week), so "Away today" has a row on a school day
    const awayFrom = workDay(today, 1);
    if (inYear(asked) && inYear(addDays(awayFrom, 21))) {
      const away = applyLeave(db, { typeId: cl.id, fromDate: awayFrom, toDate: awayFrom, reason: 'Family function out of town' }, hctx(tea(ID.tFloat), asked), ID.tFloat);
      decideLeave(db, away.id, { decision: 'approve', note: '' }, hctx(ADMIN, addDays(asked, 1)), ID.principal);
      const next = workDay(addDays(today, 8), 1);
      applyLeave(db, { typeId: cl.id, fromDate: next, toDate: workDay(addDays(next, 1), 1), reason: 'Travelling to my home town' }, hctx(tea(ID.tPA), addDays(today, -1), 17), ID.tPA);
      const half = workDay(addDays(today, 4), 1);
      applyLeave(db, { typeId: sl.id, fromDate: half, toDate: half, halfDay: true, reason: 'Dental appointment in the afternoon' }, hctx(ACCT, addDays(today, -1), 12), ID.accountant);
      const no = workDay(addDays(today, 15), 1);
      const refused = applyLeave(db, { typeId: lwp.id, fromDate: no, toDate: workDay(addDays(no, 4), 1), reason: 'Personal work' }, hctx({ role: 'driver', id: ID.d1 }, addDays(today, -3)), ID.d1);
      decideLeave(db, refused.id, { decision: 'reject', note: 'No stand-in driver that week; please pick other dates' }, hctx(ADMIN, addDays(today, -2)), ID.principal);
    }
  }

  // ---------------------------------------------------------------- medicines at school (schema v7): Primary A families
  // authorised a syrup twice a day and an inhaler when needed; a stopped one; doses on earlier school days and this morning
  {
    const mctx = (actor, date, hh = 9, mm = 0) => ({ actor, now: isoAt(date, hh, mm), today: date });
    const gOf = (first) => db.students.find((x) => x.id === stu[first]).guardianIds[0];
    const start = addDays(today, -3);
    const syrup = authoriseMedicine(db, { studentId: stu.Dev, medicine: 'Cough syrup (sample)', dose: '5 ml', route: 'mouth', times: ['09:30', '13:00'],
      fromDate: start, toDate: addDays(today, 4), storage: 'Cupboard in the classroom, top shelf', declared: true }, mctx({ role: 'parent', id: gOf('Dev') }, start, 8, 0), gOf('Dev'));
    authoriseMedicine(db, { studentId: stu.Tara, medicine: 'Reliever inhaler (sample)', dose: '2 puffs', route: 'inhaler', asNeeded: true, asNeededReason: 'Wheezing or a tight chest after running',
      fromDate: addDays(today, -20), toDate: addDays(today, 60), storage: 'In the class teacher\'s bag', declared: true }, mctx({ role: 'parent', id: gOf('Tara') }, addDays(today, -20), 19, 0), gOf('Tara'));
    const drops = authoriseMedicine(db, { studentId: stu.Arjun, medicine: 'Eye drops (sample)', dose: '1 drop in each eye', route: 'eye', times: ['11:00'],
      fromDate: addDays(today, -10), toDate: addDays(today, 10), storage: '', declared: true }, mctx({ role: 'parent', id: gOf('Arjun') }, addDays(today, -10), 7, 45), gOf('Arjun'));
    stopAuthorisation(db, drops.id, mctx({ role: 'parent', id: gOf('Arjun') }, addDays(today, -6), 18, 30), gOf('Arjun'));
    const teacher = { role: 'teacher', id: ID.tPA };
    for (const d of [addDays(today, -3), addDays(today, -2), addDays(today, -1)].filter((x) => isWorkingDay(db, x, P.pa))) {
      recordDose(db, { authId: syrup.id, outcome: 'given', slot: '09:30', time: '09:35', witnessId: ID.tFloat }, mctx(teacher, d, 9, 36), ID.tPA);
      recordDose(db, d === addDays(today, -2) ? { authId: syrup.id, outcome: 'notGiven', slot: '13:00', time: '13:05', reason: 'refused', note: 'Would not take it after lunch' }
        : { authId: syrup.id, outcome: 'given', slot: '13:00', time: '13:05' }, mctx(teacher, d, 13, 6), ID.tPA);
    }
    if (isWorkingDay(db, today, P.pa) && now.getHours() >= 10) recordDose(db, { authId: syrup.id, outcome: 'given', slot: '09:30', time: '09:40', witnessId: ID.principal }, mctx(teacher, today, 9, 41), ID.tPA);
  }

  // ---------------------------------------------------------------- staff documents (schema v7): only the last 4 characters
  // of a reference are kept. One expiring within 30 days, one expired, and the second driver has no driving licence on record.
  {
    const sd = (input, date) => saveStaffDoc(db, input, { actor: ADMIN, now: isoAt(date, 10, 0), today: date });
    const on = addDays(today, -30);
    sd({ staffId: ID.principal, type: 'firstAid', refLast4: '7731', issuedOn: addDays(today, -500), expiresOn: addDays(today, 230), note: '' }, on);
    sd({ staffId: ID.tPA, type: 'firstAid', refLast4: '0412', issuedOn: addDays(today, -712), expiresOn: addDays(today, 18), note: 'Refresher course to be booked' }, on);
    sd({ staffId: ID.tPA, type: 'policeVerification', refLast4: '5520', issuedOn: addDays(today, -400), expiresOn: null, note: '' }, on);
    sd({ staffId: ID.tTD, type: 'medicalFitness', refLast4: '', issuedOn: addDays(today, -377), expiresOn: addDays(today, -12), note: 'Annual check-up due' }, on);
    sd({ staffId: ID.tPB, type: 'training', refLast4: 'MT26', issuedOn: addDays(today, -90), expiresOn: null, note: 'Montessori refresher workshop (sample)' }, on);
    sd({ staffId: ID.accountant, type: 'policeVerification', refLast4: '8803', issuedOn: addDays(today, -300), expiresOn: null, note: '' }, on);
    sd({ staffId: ID.d1, type: 'drivingLicence', refLast4: '6190', issuedOn: addDays(today, -900), expiresOn: addDays(today, 820), note: '' }, on);
    sd({ staffId: ID.d1, type: 'policeVerification', refLast4: '2047', issuedOn: addDays(today, -380), expiresOn: addDays(today, 350), note: '' }, on);
  }

  // ---------------------------------------------------------------- an urgent notice (batch 2), sent two hours before the
  // seed's moment to Primary A: most families read it, the "parent with siblings" persona has not, one family was called
  {
    const sentMs = now.getTime() - 2 * 3600 * 1000;
    const at = (ms) => ({ actor: ADMIN, now: new Date(ms).toISOString(), today: todayISO(new Date(ms)) });
    const n = sendNotice(db, { title: 'Water supply off today: please send a full water bottle', body: 'The water supply to the school is off until the evening. Please send a full water bottle with your child. Sample text for the demo.',
      audience: { scope: 'program', programIds: [P.pa] }, requiresAck: false, important: true, urgent: true }, at(sentMs));
    const recs = db.noticeReceipts.filter((r) => r.noticeId === n.id);
    let called = false;
    recs.forEach((r, i) => {
      if (r.guardianId === grd.Neel) return;
      if (i % 3 === 2 && !called) { markNoticeCalled(db, n.id, r.guardianId, true, at(sentMs + 45 * 60000)); called = true; return; }
      if (i % 3 !== 2) markNoticeRead(db, n.id, r.guardianId, at(sentMs + (5 + i) * 60000));
    });
  }

  // ---------------------------------------------------------------- Phase 4 (schema v8): admissions enquiries recorded by the
  // office (fake enquirers, phones +91-90000-00 5NN), at every stage; one visit booked for today, one new enquiry not yet
  // contacted after three days, two waitlisted for Primary A in the same month, one declined
  {
    const at = (actor, date, hh = 10, mm = 0) => ({ actor, now: isoAt(date, hh, mm), today: date });
    const nextJune = `${Number(today.slice(0, 4)) + (Number(today.slice(5, 7)) >= 6 ? 1 : 0)}-06`;
    const dob = (years) => addDays(today, -Math.round(years * 365));
    const enq = (n, first, last, child, years, prog, source, daysAgo, actor = ADMIN) => {
      const d = addDays(today, -daysAgo);
      return saveEnquiry(db, { enquirerName: `${first} ${last}`, relationship: n % 2 ? 'Mother' : 'Father', phone: fakePhone(500 + n), email: n % 3 ? fakeEmail(first, last) : '',
        childFirstName: child, childDob: dob(years), programId: prog, startMonth: nextJune, source, notes: '', enquiredOn: d }, at(actor, d, 10, n));
    };
    enq(1, 'Asha', 'Notrealsen', 'Kabir', 2.5, P.pa, 'phone', 3); // new, not contacted after three days
    enq(2, 'Vikram', 'Pretendkar', 'Meera', 2.2, P.pa, 'walkIn', 0, ACCT); // new today
    const e3 = enq(3, 'Lata', 'Stubbington', 'Rehan', 1.8, P.td, 'referral', 9);
    addEnquiryActivity(db, e3.id, { kind: 'call', text: 'Called back; the family will visit (sample).', on: addDays(today, -8) }, at(ADMIN, addDays(today, -8), 11, 0));
    setEnquiryStatus(db, e3.id, { status: 'visitBooked', visitDate: today, visitTime: '11:30' }, at(ADMIN, addDays(today, -8), 11, 5));
    const e4 = enq(4, 'Gopal', 'Fictionwala', 'Anya', 3.1, P.pa, 'website', 30);
    addEnquiryActivity(db, e4.id, { kind: 'call', text: 'Explained the fee structure (sample).', on: addDays(today, -29) }, at(ACCT, addDays(today, -29), 12, 0));
    setEnquiryStatus(db, e4.id, { status: 'visitBooked', visitDate: addDays(today, -20), visitTime: '10:00' }, at(ADMIN, addDays(today, -29), 12, 5));
    setEnquiryStatus(db, e4.id, { status: 'visited' }, at(ADMIN, addDays(today, -20), 11, 0));
    setEnquiryStatus(db, e4.id, { status: 'waitlisted', note: 'Primary A is full for June (sample).' }, at(ADMIN, addDays(today, -19), 9, 0));
    const e5 = enq(5, 'Priya', 'Mockrishnan', 'Ishaan', 3.0, P.pa, 'referral', 21);
    setEnquiryStatus(db, e5.id, { status: 'waitlisted' }, at(ADMIN, addDays(today, -15), 9, 0));
    const e6 = enq(6, 'Ravi', 'Trialsen', 'Zoya', 3.6, P.pb, 'walkIn', 14);
    addEnquiryActivity(db, e6.id, { kind: 'visit', text: 'Visited with both parents (sample).', on: addDays(today, -10) }, at(ADMIN, addDays(today, -10), 15, 0));
    setEnquiryStatus(db, e6.id, { status: 'offered' }, at(ADMIN, addDays(today, -9), 9, 0));
    const e7 = enq(7, 'Neha', 'Samplekar', 'Arush', 2.4, P.td, 'other', 12);
    setEnquiryStatus(db, e7.id, { status: 'declined', note: 'Moving to another city (sample).' }, at(ADMIN, addDays(today, -5), 9, 0));
  }

  // ---------------------------------------------------------------- Phase 4 (schema v8): the inventory of materials and supplies.
  // Two low-stock consumables, one material with missing pieces, one damaged; a few movements by the principal and teachers
  {
    const at = (actor, date, hh = 10, mm = 0) => ({ actor, now: isoAt(date, hh, mm), today: date });
    const d0 = addDays(today, -40);
    const item = (input) => saveItem(db, input, at(ADMIN, d0, 9, 0));
    const tower = item({ name: 'Pink tower', kind: 'material', programId: P.pa, quantity: 1, unit: 'set', condition: 'good', location: 'Sensorial shelf', note: '' });
    const beads = item({ name: 'Golden bead material', kind: 'material', programId: P.pb, quantity: 1, unit: 'set', condition: 'good', location: 'Maths shelf', note: '' });
    const cyl = item({ name: 'Knobbed cylinders', kind: 'material', programId: P.pa, quantity: 4, unit: 'blocks', condition: 'good', location: 'Sensorial shelf', note: '' });
    const pour = item({ name: 'Pouring jugs', kind: 'material', programId: P.td, quantity: 6, unit: 'jugs', condition: 'good', location: 'Practical life shelf', note: '' });
    const paper = item({ name: 'Drawing paper (A4)', kind: 'consumable', programId: null, quantity: 500, unit: 'sheets', reorderLevel: 200, location: 'Store room', note: '' });
    const soap = item({ name: 'Hand soap', kind: 'consumable', programId: null, quantity: 10, unit: 'bottles', reorderLevel: 4, location: 'Store room', note: '' });
    const crayons = item({ name: 'Beeswax crayons', kind: 'consumable', programId: P.td, quantity: 12, unit: 'boxes', reorderLevel: 3, location: 'Toddler cupboard', note: '' });
    item({ name: 'Child-sized chairs', kind: 'furniture', programId: P.pa, quantity: 14, unit: 'chairs', location: 'Primary A room', note: '' });
    recordMovement(db, { itemId: paper.id, kind: 'out', reason: 'used', quantity: 220, note: 'Art week (sample)', date: addDays(today, -12) }, at(tea(ID.tPA), addDays(today, -12), 14, 0));
    recordMovement(db, { itemId: paper.id, kind: 'out', reason: 'used', quantity: 100, date: addDays(today, -3) }, at(tea(ID.tPB), addDays(today, -3), 14, 0));
    recordMovement(db, { itemId: soap.id, kind: 'in', reason: 'donation', quantity: 6, note: 'From a parent (sample)', date: addDays(today, -20) }, at(ADMIN, addDays(today, -20), 10, 0));
    recordMovement(db, { itemId: soap.id, kind: 'out', reason: 'used', quantity: 13, date: addDays(today, -2) }, at(tea(ID.tTD), addDays(today, -2), 15, 0));
    recordMovement(db, { itemId: crayons.id, kind: 'out', reason: 'used', quantity: 4, date: addDays(today, -6) }, at(tea(ID.tTD), addDays(today, -6), 15, 0));
    recordMovement(db, { itemId: cyl.id, kind: 'check', condition: 'missingPieces', note: 'One cylinder of block 3 is missing (sample)', date: addDays(today, -4) }, at(tea(ID.tPA), addDays(today, -4), 13, 0));
    recordMovement(db, { itemId: pour.id, kind: 'out', reason: 'damaged', quantity: 1, note: 'Cracked (sample)', date: addDays(today, -7) }, at(tea(ID.tTD), addDays(today, -7), 12, 0));
    recordMovement(db, { itemId: beads.id, kind: 'check', condition: 'damaged', note: 'Wire of two bars bent (sample)', date: addDays(today, -1) }, at(tea(ID.tPB), addDays(today, -1), 12, 0));
    recordMovement(db, { itemId: tower.id, kind: 'check', condition: 'worn', note: 'Paint chipped (sample)', date: addDays(today, -15) }, at(ADMIN, addDays(today, -15), 12, 0));
  }

  // ---------------------------------------------------------------- Phase 4 (schema v8): a "please send" request in Primary A that
  // the family answered and the teacher marked received
  {
    const kid = db.students.find((s) => s.id === stu.Dev);
    const d = addDays(today, -1);
    if (kid.status === 'active') {
      const e = addDiaryEntry(db, { studentId: kid.id, date: d, type: 'needs', data: { items: ['spareClothes'], note: '' } }, ctxAt(d, tea(ID.tPA), 10, 0));
      acknowledgeNeed(db, e.id, ctxAt(d, par('Dev'), 18, 0));
      markNeedReceived(db, e.id, ctxAt(today, tea(ID.tPA), 8, 50));
    }
  }

  // ---------------------------------------------------------------- Phase 5 (schema v9): incident reports, permission
  // slips and RSVP, the weekly menu, staff attendance and cover (fake text, "(sample)")
  {
    const back = (n) => { let d = today, k = 0; for (let i = 0; i < 30 && k < n; i++) { d = addDays(d, -1); if (isWorkingDay(db, d)) k++; } return d; };
    const at = (actor, date, hh = 11, mm = 0) => ({ actor, now: isoAt(date, hh, mm), today: date });
    const g2 = { role: 'parent', id: 'grd-02' };
    // a bump in Primary A, reviewed and acknowledged (grd-02, the bus family persona); a bite shared at once (an injury),
    // not yet acknowledged; a toddler incident without injury still waiting for the principal's review
    const d3 = back(3), d2 = back(2), d1 = back(1);
    const bump = recordIncident(db, { studentId: 'stu-04', kind: 'accident', date: d3, time: '10:20', where: 'Garden, near the slide', what: 'Slipped on the steps of the slide and bumped her knee (sample).',
      injury: 'bump', firstAid: 'Cold compress for ten minutes (sample)', firstAidBy: ID.tPA, witnessIds: [ID.tFloat], parentPhoned: false, followUp: '' }, at(tea(ID.tPA), d3, 10, 40), ID.tPA);
    reviewIncident(db, bump.id, { followUp: 'Steps checked; nothing loose (sample).' }, at(ADMIN, d3, 13, 0), ID.principal);
    acknowledgeIncident(db, bump.id, { comment: 'Thank you, she is fine (sample).' }, at(g2, d3, 18, 30), 'grd-02');
    recordIncident(db, { studentId: 'stu-01', kind: 'incident', date: d2, time: '11:45', where: 'Classroom, practical life shelf', what: 'Was bitten on the arm by another child while both reached for the same tray (sample). Skin not broken.',
      injury: 'bite', firstAid: 'Washed and a cold compress (sample)', firstAidBy: ID.tPA, witnessIds: [], parentPhoned: true, phonedAt: '12:05', followUp: '' }, at(tea(ID.tPA), d2, 12, 10), ID.tPA);
    recordIncident(db, { studentId: 'stu-05', kind: 'incident', date: d1, time: '09:50', where: 'Toddler room', what: 'Upset at drop-off and threw a cup; calmed after a story (sample).',
      injury: 'none', firstAid: '', firstAidBy: null, witnessIds: [], parentPhoned: false, followUp: '' }, at(tea(ID.tTD), d1, 15, 0), ID.tTD);

    // a whole-school permission slip from the principal (two families answered) and a Primary A RSVP from its teacher
    const asked = back(2);
    const visit = createSlip(db, { title: 'Visit to the community garden (sample)', details: 'We will walk to the garden at the end of the road with the teachers (sample).',
      eventDate: addDays(today, 12), programIds: [], kind: 'permission', replyBy: addDays(today, 8) }, at(ADMIN, asked, 9, 0));
    replySlip(db, { slipId: visit.id, studentId: 'stu-03', answer: 'yes' }, at(g2, asked, 19, 0), 'grd-02');
    replySlip(db, { slipId: visit.id, studentId: 'stu-04', answer: 'yes' }, at(g2, asked, 19, 1), 'grd-02');
    replySlip(db, { slipId: visit.id, studentId: 'stu-01', answer: 'no', note: 'He has a cold this week (sample).' }, at({ role: 'parent', id: 'grd-01' }, asked, 20, 0), 'grd-01');
    const play = createSlip(db, { title: 'Class play: parents invited (sample)', details: 'Primary A will act out a story (sample). Tell us how many will come.',
      eventDate: addDays(today, 6), programIds: [P.pa], kind: 'rsvp', replyBy: addDays(today, 4) }, at(tea(ID.tPA), d1, 10, 0));
    replySlip(db, { slipId: play.id, studentId: 'stu-04', attending: 2, note: '' }, at(g2, d1, 18, 0), 'grd-02');

    // the menu: this week and next for the whole school, the toddlers' own this week (a nut snack every day)
    const monday = menuWeekStart(today);
    const item = (name, allergens = []) => ({ name, allergens });
    const schoolDays = (m) => Object.fromEntries(menuWeekDays(m).map((d, i) => [d, {
      morning: [item('Banana and milk (sample)', ['milk']), item('Poha (sample)'), item('Idli (sample)'), item('Fruit bowl (sample)'), item('Upma (sample)', ['gluten']), item('Dosa (sample)')][i],
      lunch: [item('Dal, rice and beans (sample)'), item('Curd rice (sample)', ['milk']), item('Vegetable pulao (sample)'), item('Chapati and paneer (sample)', ['gluten', 'milk']), item('Sambar rice (sample)'), item('Khichdi (sample)')][i],
      afternoon: [item('Ragi biscuit (sample)', ['gluten']), item('Sprouts (sample)'), item('Egg-free cake (sample)', ['gluten', 'milk']), item('Peanut chikki (sample)', ['nuts']), item('Fruit (sample)'), item('Buttermilk (sample)', ['milk'])][i] }]));
    saveWeek(db, { weekStart: monday, programId: null, days: schoolDays(monday) }, at(ADMIN, addDays(monday, -2), 12, 0));
    saveWeek(db, { weekStart: addDays(monday, 7), programId: null, days: schoolDays(addDays(monday, 7)) }, at(ADMIN, addDays(monday, -2), 12, 5));
    const tdDays = schoolDays(monday);
    for (const d of Object.keys(tdDays)) tdDays[d].afternoon = item('Peanut and jaggery ladoo (sample)', ['nuts']);
    saveWeek(db, { weekStart: monday, programId: P.td, days: tdDays }, at(ADMIN, addDays(monday, -2), 12, 10));

    // staff attendance: the last three working days marked by the principal (one late, one absent); today the Primary A
    // teacher checked in; cover for the floating teacher's approved leave
    const staffIds = [ID.principal, ID.accountant, ID.tPA, ID.tTD, ID.tPB, ID.tFloat, ID.d1, ID.d2];
    for (const d of [d3, d2, d1]) {
      for (const sid of staffIds) {
        if (approvedLeaveOn(db, sid, d)) continue;
        const status = sid === ID.d2 && d === d2 ? 'absent' : sid === ID.tTD && d === d1 ? 'late' : 'present';
        markStaff(db, { staffId: sid, date: d, status, time: status === 'late' ? '09:25' : null, note: '' }, at(ADMIN, d, 17, 30));
      }
    }
    if (isWorkingDay(db, today) && now.getHours() >= 9) checkIn(db, {}, at(tea(ID.tPA), today, 8, 40), ID.tPA, '08:40');
    const away = (db.staffLeaveRequests || []).find((r) => r.staffId === ID.tFloat && r.status === 'approved' && r.fromDate >= today);
    if (away) assignCover(db, { date: away.fromDate, programId: P.pb, coverStaffId: ID.tPB, absentStaffId: ID.tFloat, note: 'Primary B teacher takes the whole day (sample)' }, at(ADMIN, today, 8, 0));

    // schema v10 (Phase 6B): a staff circular the Primary A teacher has read and acknowledged; a notice the principal
    // scheduled for the day after tomorrow at 08:00 (it goes out on its own when the demo is opened after that); one family's
    // open request to change their alternate phone
    const circular = sendNotice(db, { title: 'Staff meeting on Friday (sample)', body: 'All staff meet in the library at 16:00 on Friday to plan the term. Sample text for the demo.',
      audience: { scope: 'staff' }, requiresAck: true, important: false }, at(ADMIN, d1, 16, 0));
    markStaffNoticeRead(db, circular.id, ID.tPA, at(tea(ID.tPA), d1, 16, 20));
    acknowledgeStaffNotice(db, circular.id, ID.tPA, at(tea(ID.tPA), d1, 16, 21));
    sendNotice(db, { title: 'Library books go home on Monday (sample)', body: 'Each child brings home one library book on Monday. Please return it by Friday. Sample text for the demo.',
      audience: { scope: 'school' }, requiresAck: false, important: false, sendAt: `${addDays(today, 2)}T08:00` }, at(ADMIN, d1, 17, 0));
    const asker = db.guardians[4];
    fileContactRequest(db, asker.id, { altPhone: fakePhone(478) }, at({ role: 'parent', id: asker.id }, d1, 19, 0));
  }

  // ---------------------------------------------------------------- one ended simulated trip (previous school day)
  const prevDay = (() => { let d = addDays(today, -1); for (let i = 0; i < 10 && !isWorkingDay(db, d, P.td); i++) d = addDays(d, -1); return d; })();
  {
    const route = db.routes[0];
    const dctx = (ms) => ({ actor: { role: 'driver', id: ID.d1 }, now: new Date(ms).toISOString(), today: prevDay });
    const [y, m, d] = prevDay.split('-').map(Number);
    let ms = new Date(y, m - 1, d, 7, 5, 0).getTime();
    const trip = startTrip(db, { routeId: route.id, direction: 'pickup', simulated: true }, dctx(ms));
    const plan = simulationPlan(route, { speedKmph: 20, tickMs: 1000 });
    const kidsAt = (stopId) => db.students.filter((s) => s.stopId === stopId && s.status === 'active');
    for (const p of plan) {
      ms += p.dtMs;
      const { newEvents } = recordPosition(db, trip.id, { lat: p.lat, lng: p.lng, accuracy: p.accuracy, ts: new Date(ms).toISOString() });
      for (const e of newEvents) {
        if (e.type !== 'arrived') continue;
        for (const k of kidsAt(e.stopId)) markChild(db, trip.id, { studentId: k.id, stopId: e.stopId, type: k.id === stu.Reyansh ? 'absent' : 'boarded' }, dctx(ms + 20000));
      }
    }
    endTrip(db, trip.id, dctx(ms + 60000));
  }

  return db;
}
