// Role-specific landing page. A failed read is shown as "unavailable" (a dash), never as an empty or healthy result.
import { todayISO, addDays } from '../../domain/dates.js';
import { esc, icon, money, fdate, fdatetime, badge, empty, fullName, indexBy, errMessage, isDueNow, ratioText, DASH } from '../components.js';
import { mountInstall } from '../install.js';
import { openRequestCount } from './admin.js';

const tile = (href, ic, label, sub = '') => `<a class="card link" href="${esc(href)}"><div class="row">${icon(ic)}<div class="grow"><div class="item-title">${esc(label)}</div>${sub ? `<small>${esc(sub)}</small>` : ''}</div></div></a>`;
const TYPE_LABEL = { holiday: 'Holiday', event: 'Event', ptm: 'PTM', halfDay: 'Half day', workingSaturday: 'Working Saturday', birthday: 'Birthday' };
const kpi = (label, value, cls = '') => `<div class="kpi ${cls}"><div class="v">${value}</div><div class="l">${esc(label)}</div></div>`;
const unavailable = (what) => `<div class="banner warn">${esc(what)} could not be loaded.</div>`;

// Returns {evs} or {error}. Teachers and parents only ever fetch their own programmes' events.
async function upcomingEvents(ctx, limit = 6) {
  const today = todayISO();
  const ayId = ctx.db.school.currentAcademicYearId;
  if (!ayId) return { evs: [] };
  const { persona, api } = ctx;
  const scoped = persona.role === 'teacher' || persona.role === 'parent';
  try {
    let evs;
    if (!scoped) evs = await api.calendar.events({ academicYearId: ayId });
    else {
      const seen = new Map();
      for (const pid of persona.programIds || []) for (const e of await api.calendar.events({ academicYearId: ayId, programId: pid })) seen.set(e.id, e);
      evs = [...seen.values()];
    }
    const mine = new Set(persona.studentIds || []);
    return {
      evs: evs
        .filter((e) => e.endDate >= today)
        .filter((e) => e.type !== 'birthday' || persona.role !== 'parent' || mine.has(e.studentId))
        .sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0))
        .slice(0, limit),
    };
  } catch (e) { return { error: e }; }
}

function eventList(res) {
  if (res.error) return empty('Calendar unavailable', errMessage(res.error));
  const evs = res.evs;
  if (!evs.length) return empty('Nothing coming up', 'No events or holidays on the calendar yet.');
  return `<ul class="list card-list">${evs.map((e) => `<li><div class="row"><span class="dot ${esc(e.type)}"></span><div class="grow"><div class="item-title">${e.type === 'ptm' ? `<a href="#/ptm/${esc(e.id)}">${esc(e.title)}</a>` : esc(e.title)}</div><small>${fdate(e.startDate)}${e.endDate !== e.startDate ? ' to ' + fdate(e.endDate) : ''}</small></div>${badge(TYPE_LABEL[e.type] || e.type, 'mute')}</div></li>`).join('')}</ul>`;
}

async function parentHome(ctx) {
  const { api, db, persona } = ctx;
  const today = todayISO();
  const g = db.guardians.find((x) => x.id === persona.guardianId);
  const kids = await api.people.childrenOf(persona.guardianId);
  const progs = indexBy(db.programs);
  const receipts = db.noticeReceipts.filter((r) => r.guardianId === persona.guardianId);
  const notices = indexBy(db.notices);
  const pending = receipts.filter((r) => notices.get(r.noticeId)?.requiresAck && !r.ackAt);
  const evs = await upcomingEvents(ctx);
  // parent-teacher meetings: each child's booking, or a nudge when times are open and the child has none
  const meetings = [];
  try {
    const slots = (await api.ptm.slots({})).filter((s) => s.status === 'open' && s.date >= today);
    for (const k of kids.filter((x) => x.status === 'active')) {
      const booked = slots.filter((s) => s.booking?.studentId === k.id);
      for (const s of booked) meetings.push(`<div class="banner"><div class="row between"><span><strong>Meeting for ${esc(k.firstName)}:</strong> ${fdate(s.date)}, ${esc(s.start)}-${esc(s.end)}${s.teacherName ? ` with ${esc(s.teacherName)}` : ''}</span><a class="btn sm" href="#/ptm/${esc(s.eventId)}">Details</a></div></div>`);
      for (const eventId of new Set(slots.filter((s) => s.programId === k.programId && !s.taken).map((s) => s.eventId))) {
        if (!booked.some((s) => s.eventId === eventId)) meetings.push(`<div class="banner warn"><div class="row between"><span><strong>Parent-teacher meeting:</strong> book a time for ${esc(k.firstName)}.</span><a class="btn sm" href="#/ptm/${esc(eventId)}">Book a time</a></div></div>`);
      }
    }
  } catch { /* the calendar still lists the meeting */ }
  // urgent notices not yet read: above everything else until the notice is opened (opening marks it read)
  let urgent = [];
  try { urgent = await api.notices.urgentUnread(); } catch { /* the notice list still shows them */ }
  // "please send" requests from the diary (#83) of the last week that the family has not answered; answered in the diary
  // Phase 5: incident reports to read and acknowledge, requests to answer, today's lunch
  let incidentsToRead = [], slipsToAnswer = [], lunches = [];
  try { incidentsToRead = await api.incidents.awaitingMe(); } catch { /* the Incidents page lists them */ }
  try { slipsToAnswer = await api.slips.awaitingMe(); } catch { /* the Permission slips page lists them */ }
  try { lunches = (await api.menu.todayLunch()).filter((l) => l.lunch); } catch { /* the Menu page shows it */ }
  const send = (db.diaryEntries || []).filter((e) => e.type === 'needs' && !e.ackAt && !e.receivedAt && e.date >= addDays(today, -7) && kids.some((k) => k.id === e.studentId && k.status === 'active'));

  const cards = [];
  for (const k of kids) {
    if (k.status !== 'active') {
      cards.push(`<div class="card"><div class="row"><span class="avatar">${esc((k.firstName[0] || '') + (k.lastName[0] || ''))}</span><div class="grow"><div class="item-title">${esc(fullName(k))}</div><small>${esc(progs.get(k.programId)?.name || DASH)}</small></div>${badge('Left', 'mute')}</div></div>`);
      continue;
    }
    const att = db.attendance.find((a) => a.date === today && a.studentId === k.id);
    const diaryToday = db.diaryEntries.filter((d) => d.studentId === k.id && d.date === today).length;
    let balance = null; // due now (overdue or within 14 days); a later instalment issued early counts as upcoming
    let upcoming = 0;
    try {
      const open = (await api.fees.invoices({ studentId: k.id })).filter((i) => i.status !== 'cancelled' && (i.balancePaise || 0) > 0);
      balance = open.filter((i) => isDueNow(i.dueDate, today)).reduce((s, i) => s + i.balancePaise, 0);
      upcoming = open.reduce((s, i) => s + i.balancePaise, 0) - balance;
    } catch { /* unavailable: shown as a dash */ }
    let working = null; // null = unknown
    try { working = await api.calendar.isWorkingDay(today, k.programId); } catch { /* unknown: fall back to "Not marked yet" */ }
    let leave = null; // an absence the parent reported for today, before the register is taken
    if (!att) { try { leave = (await api.care.leave({ studentId: k.id, from: today })).find((r) => r.status === 'active' && r.fromDate <= today && today <= r.toDate) || null; } catch { /* the register badge stays */ } }
    const attBadge = att ? badge(att.status, att.status === 'present' ? 'ok' : att.status === 'absent' ? 'bad' : 'warn')
      : leave ? badge(leave.seenAt ? 'Absence seen by teacher' : 'Absence reported', 'warn') : badge(working === false ? 'No school today' : 'Not marked yet', 'mute');
    let month = ''; // this month so far: the register's own counts over school days
    try {
      const from = `${today.slice(0, 8)}01`;
      const s = await api.attendance.summary(k.id, from, today);
      const dates = (st) => db.attendance.filter((a) => a.studentId === k.id && a.status === st && a.date >= from && a.date <= today).map((a) => a.date).sort().map(fdate);
      const parts = [['Absent', 'absent'], ['Late', 'late'], ['Leave', 'leave']].map(([l, st]) => [l, dates(st)]).filter(([, d]) => d.length).map(([l, d]) => `${l} ${d.join(', ')}`);
      const present = s.present + s.late; // a late child was at school
      month = `<div><small><strong>This month: present ${esc(present)} of ${esc(s.workingDays)} school day${s.workingDays === 1 ? '' : 's'}</strong>${s.unmarked ? ` (${esc(s.unmarked)} not marked)` : ''}${parts.length ? `<br>${esc(parts.join(' · '))}` : ''}</small></div>`;
    } catch { /* not shown */ }
    cards.push(`<div class="card stack">
      <div class="row"><span class="avatar">${esc((k.firstName[0] || '') + (k.lastName[0] || ''))}</span><div class="grow"><div class="item-title">${esc(fullName(k))}</div><small>${esc(progs.get(k.programId)?.name || DASH)}</small></div>${attBadge}</div>
      <div class="grid cols-3">
        <a class="kpi" href="#/diary?student=${esc(k.id)}" style="text-decoration:none;color:inherit"><div class="v">${esc(diaryToday)}</div><div class="l">${diaryToday === 1 ? 'diary entry today' : 'diary entries today'}</div></a>
        <a class="kpi" href="#/fees/student/${esc(k.id)}" style="text-decoration:none;color:inherit"><div class="v">${money(balance)}</div><div class="l">${api.mode === 'demo' ? 'sample fees due now' : 'fees due now'}${upcoming ? ` &middot; ${money(upcoming)} upcoming` : ''}</div></a>
        ${k.routeId ? '<a class="kpi" href="#/bus" style="text-decoration:none;color:inherit"><div class="v">Bus</div><div class="l">tracking</div></a>' : `<div class="kpi"><div class="v">${DASH}</div><div class="l">no bus</div></div>`}
      </div>
      ${month}
      <div class="row"><a class="btn sm primary" href="#/today?student=${esc(k.id)}">Today at school</a><a class="btn sm" href="#/care?student=${esc(k.id)}">Absences &amp; pick-up</a><a class="btn sm" href="#/medication">Medicines at school</a></div></div>`);
  }
  return `
    ${urgent.map((n) => `<a class="urgent-note" href="#/notices/${esc(n.id)}"><strong>Urgent:</strong> ${esc(n.title)} <span class="open">Read now &rarr;</span></a>`).join('')}
    <div class="page-head"><div><h1>Hello${g ? ', ' + esc(g.firstName) : ''}</h1><div class="sub">${fdate(today)}</div></div></div>
    ${pending.length ? `<div class="banner warn"><div class="row between"><span><strong>${esc(pending.length)} notice${pending.length === 1 ? ' needs' : 's need'} your acknowledgement.</strong></span><a class="btn sm" href="#/notices">Open notices</a></div></div>` : ''}
    ${meetings.join('')}
    ${incidentsToRead.map((r) => `<div class="banner warn"><div class="row between"><span><strong>${esc(r.kindLabel)} report about ${esc(r.studentFirstName)}</strong> (${esc(fdate(r.date))}): please read it.</span><a class="btn sm" href="#/incidents?id=${esc(r.id)}">Read</a></div></div>`).join('')}
    ${slipsToAnswer.map((s) => `<div class="banner"><div class="row between"><span><strong>${esc(s.title)}</strong>: answer by ${esc(fdate(s.replyBy))}.</span><a class="btn sm" href="#/slips">Answer</a></div></div>`).join('')}
    ${lunches.length ? `<div class="banner"><div class="row between"><span><strong>Today's lunch:</strong> ${esc(lunches.map((l) => (lunches.length > 1 ? `${l.programName}: ${l.lunch.name}` : l.lunch.name)).join('; '))}</span><a class="btn sm" href="#/menu">Menu</a></div></div>` : ''}
    ${send.map((e) => `<div class="banner warn"><div class="row between"><span><strong>Please send to school for ${esc(kids.find((k) => k.id === e.studentId).firstName)}:</strong> ${esc([...e.data.items.filter((i) => i !== 'other').map((i) => ({ spareClothes: 'spare clothes', nappies: 'nappies', wipes: 'wipes' })[i] || i), ...(e.data.note ? [e.data.note] : [])].join(', '))}</span><a class="btn sm" href="#/diary?student=${esc(e.studentId)}&amp;date=${esc(e.date)}">Answer</a></div></div>`).join('')}
    <div id="home-install"></div>
    <div class="stack">${cards.join('') || empty('No children linked to this account')}</div>
    <h2 style="margin-top:20px">Coming up</h2>${eventList(evs)}
    <h2 style="margin-top:20px">Quick links</h2>
    <div class="grid cols-2">${tile('#/notices', 'bell', 'Notices')}${tile('#/messages', 'chat', 'Messages')}${tile('#/calendar', 'calendar', 'Calendar')}${tile('#/diary', 'book', 'Daily diary')}${tile('#/learning', 'learn', 'Learning', 'Shared observations and termly reports')}${tile('#/care', 'door', 'Absences & pick-up', 'Report an absence; who may collect your child')}</div>`;
}

async function teacherHome(ctx) {
  const { api, db, persona } = ctx;
  const today = todayISO();
  const progs = indexBy(db.programs);
  const rows = [];
  let leave = [];
  try { leave = await api.care.leave({ from: today }); } catch { /* the attendance page shows them */ }
  const onLeave = new Set(leave.filter((r) => r.status === 'active' && r.fromDate <= today).map((r) => r.studentId));
  for (const pid of persona.programIds || []) {
    let list = null;
    let working = null; // null = unknown
    try { list = await api.attendance.forDate(today, pid); } catch { /* unavailable */ }
    try { working = await api.calendar.isWorkingDay(today, pid); } catch { /* unknown */ }
    const marked = list ? list.filter((r) => r.status).length : null;
    const absent = list ? list.filter((r) => r.status === 'absent' || r.status === 'leave' || (!r.status && onLeave.has(r.studentId))).length : null; // a reported absence counts before the register is taken
    const head = working === false ? badge('Not a working day', 'mute') : list ? badge(`${marked}/${list.length} marked`, marked === list.length && list.length ? 'ok' : 'warn') : badge('Register unavailable', 'bad');
    // the end-of-day check: children still to go home (the Going home rule) and children in class with no lunch entry
    let toGo = null, noLunch = null;
    if (list && working !== false) {
      try {
        const picked = new Set((await api.care.pickups({ programId: pid, date: today })).map((p) => p.studentId));
        toGo = list.filter((r) => !(r.status === 'absent' || r.status === 'leave' || (!r.status && onLeave.has(r.studentId))) && !picked.has(r.studentId)).length;
      } catch { /* unavailable: a dash */ }
      try {
        const lunch = new Set((await api.diary.forProgramDate(pid, today)).filter((e) => e.type === 'meal' && e.data?.meal === 'lunch').map((e) => e.studentId));
        noLunch = list.filter((r) => (r.status === 'present' || r.status === 'late') && !lunch.has(r.studentId)).length;
      } catch { /* unavailable: a dash */ }
    }
    const link = (label, value, hash) => `<a class="kpi" href="${esc(hash)}" style="text-decoration:none;color:inherit"><div class="v">${esc(value ?? DASH)}</div><div class="l">${esc(label)}</div></a>`;
    rows.push(`<div class="card stack"><div class="row between"><h3>${esc(progs.get(pid)?.name || pid)}</h3>${head}</div>
      <div class="grid cols-3">${kpi('children', list ? list.length : DASH)}${kpi('absent today', absent ?? DASH, absent ? 'bad' : '')}${kpi('unmarked', list ? list.length - marked : DASH)}${link('to go home', toGo, `#/pickup?program=${pid}`)}${link('no lunch entry', noLunch, `#/diary?program=${pid}&missing=lunch`)}</div>
      <div class="row"><a class="btn primary sm" href="#/attendance?program=${esc(pid)}">Attendance</a><a class="btn sm" href="#/diary?program=${esc(pid)}">Daily diary</a><a class="btn sm" href="#/learning?program=${esc(pid)}">Observations</a><a class="btn sm" href="#/pickup?program=${esc(pid)}">Going home</a></div></div>`);
  }
  const myThreads = db.threads.filter((t) => !t.to && (persona.programIds || []).includes(t.programId)); // the office's conversations are not the teacher's
  const unread = db.messages.filter((m) => myThreads.some((t) => t.id === m.threadId) && m.senderRole === 'parent' && !m.readAt).length;
  const evs = await upcomingEvents(ctx);
  const me = db.staff.find((x) => x.id === persona.staffId);
  const unseen = leave.filter((r) => r.status === 'active' && !r.seenAt).length;
  let medDue = 0;
  try { medDue = (await api.medication.today()).due; } catch { /* the Medicines page shows them */ }
  let covering = []; // Phase 5: programmes this teacher covers today (a record: the register stays the programme's own teachers')
  try { covering = (await api.cover.list({})).filter((c) => c.date === today && c.coverStaffId === persona.staffId); } catch { /* the My attendance page lists them */ }
  let pickupChanges = 0; // Phase 7A: families' pick-up changes for today in this teacher's programmes (Going home shows each)
  try { pickupChanges = (await api.care.changes({ date: today })).filter((r) => r.status === 'active').length; } catch { /* Going home shows them */ }
  return `
    <div class="page-head"><div><h1>Good day, ${esc(me?.firstName || 'teacher')}</h1><div class="sub">${fdate(today)}</div></div></div>
    ${unread ? `<div class="banner"><div class="row between"><span><strong>${esc(unread)} unread parent message${unread === 1 ? '' : 's'}.</strong></span><a class="btn sm" href="#/messages">Open messages</a></div></div>` : ''}
    ${unseen ? `<div class="banner"><div class="row between"><span><strong>${esc(unseen)} absence${unseen === 1 ? '' : 's'} reported by parents, not yet seen.</strong></span><a class="btn sm" href="#/attendance">Open the register</a></div></div>` : ''}
    ${covering.map((c) => `<div class="banner"><div class="row between"><span><strong>You cover ${esc(c.programName)} today</strong>${c.absentName ? ` for ${esc(c.absentName)}` : ''}.</span><a class="btn sm" href="#/staff-attendance">Details</a></div></div>`).join('')}
    ${medDue ? `<div class="banner warn"><div class="row between"><span><strong>${esc(medDue)} medicine dose${medDue === 1 ? '' : 's'} due today.</strong></span><a class="btn sm" href="#/medication">Open medicines</a></div></div>` : ''}
    ${pickupChanges ? `<div class="banner"><div class="row between"><span><strong>${esc(pickupChanges)} pick-up change${pickupChanges === 1 ? '' : 's'} today.</strong></span><a class="btn sm" href="#/pickup">Going home</a></div></div>` : ''}
    <div class="stack">${rows.join('') || empty('No programme assigned')}</div>
    <div class="row between" style="margin-top:20px"><h2 style="margin:0">Coming up</h2><a class="btn sm" href="#/calendar">Calendar</a></div>${eventList(evs)}`;
}

const ROLE_LABEL = { admin: 'Principal', teacher: 'Teacher', accountant: 'Accountant', driver: 'Driver' };
async function adminHome(ctx) {
  const { api, db } = ctx;
  const today = todayISO();
  const ayId = db.school.currentAcademicYearId;
  const students = await api.people.students();
  let present = 0, marked = 0, attFail = 0;
  const unmarkedProgs = [];
  for (const p of db.programs) {
    try {
      const l = await api.attendance.forDate(today, p.id);
      marked += l.filter((r) => r.status).length; present += l.filter((r) => r.status === 'present' || r.status === 'late').length;
      if (l.some((r) => !r.status) && await api.calendar.isWorkingDay(today, p.id)) unmarkedProgs.push(p.name);
    } catch { attFail += 1; }
  }
  let outstanding = null, overdueKids = null;
  try {
    const r = await api.fees.outstandingReport({ academicYearId: ayId, asOfDate: today });
    outstanding = r.totals?.balancePaise ?? r.rows.reduce((s, x) => s + (x.balancePaise || 0), 0);
    overdueKids = r.rows.filter((x) => (x.overdueDays || 0) > 0 && x.balancePaise > 0).length;
  } catch { /* unavailable: shown as a dash */ }
  let openRequests = null;
  try { openRequests = await openRequestCount(api); } catch { /* unavailable */ }
  // retention: nothing is ever deleted for a kind of record with no period, nor for a child who left without a date
  let undecided = 0, leftNoDate = 0;
  try {
    const rp = await api.admin.retentionPreview();
    undecided = api.mode === 'demo' ? 0 : Object.values(rp.categories || {}).filter((c) => !c.months).length; // the demo has no retention settings
    leftNoDate = (rp.leftWithoutDate || []).length;
  } catch { /* unavailable */ }
  let active = 0, busFail = 0;
  const stillRunning = []; // a trip from an earlier day, or 30 minutes past its last stop's scheduled time
  try {
    for (const r of await api.transport.routes()) {
      try {
        const t = await api.transport.activeTrip(r.id);
        if (!t) continue;
        active += 1;
        const mins = (hhmm) => { const [h, m] = String(hhmm || '23:59').split(':').map(Number); return h * 60 + m; };
        const lastAt = r.stops.map((s) => (t.direction === 'drop' ? s.scheduledDrop : s.scheduledPickup)).sort().pop();
        const now = new Date();
        if (t.date < today || now.getHours() * 60 + now.getMinutes() > mins(lastAt) + 30) stillRunning.push(['#/bus', 'bus', `Trip still running: ${r.name} (${t.direction === 'drop' ? 'afternoon drop' : 'morning pickup'} since ${fdatetime(t.startedAt)})`]);
        // Phase 10: a running trip whose bus GPS reports an error or no position for 5 minutes
        const gps = await api.transport.gpsLine(t);
        if (gps && gps.attention) stillRunning.push(['#/bus', 'bus', `${gps.text}: ${r.name}`]);
      } catch { busFail += 1; }
    }
  } catch { busFail += 1; }
  let leavePending = 0, away = [];
  try { leavePending = await api.hr.pendingCount(); away = await api.hr.awayToday(); } catch { /* the Staff leave page shows them */ }
  let docs = null;
  try { docs = await api.staffDocs.attention(); } catch { /* the Staff documents page shows them */ }
  let enq = null, inv = null; // Phase 4: admissions enquiries and the inventory (their own pages show them)
  try { enq = await api.admissions.attention(); } catch { /* the Admissions page shows them */ }
  try { inv = await api.inventory.attention(); } catch { /* the Inventory page shows them */ }
  let inc = null, cov = []; // Phase 5: incident reports to review or unacknowledged; programmes without cover today
  try { inc = await api.incidents.attention(); } catch { /* the Incidents page shows them */ }
  try { cov = (await api.cover.needed({})).filter((n) => !n.cover); } catch { /* the Staff attendance page shows them */ }
  let ratioRows = null; // Phase 7B: the ratio card (its own page has the detail)
  try { ratioRows = (await api.ratios.today({})).rows.filter((r) => r.working); } catch { /* the Ratios page shows it */ }
  const evs = await upcomingEvents(ctx);
  let ack = { notices: 0, receipts: 0 }; // notices awaiting acknowledgement, and how many families
  try { ack = await api.notices.awaitingAck(); } catch { /* the Notices page shows them */ }
  const awaitingNotices = ack.notices;
  const unreadMsgs = db.messages.filter((m) => m.senderRole === 'parent' && !m.readAt).length;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // the nightly job (real app): its last result is an audit row; a failure, or silence for 26 hours, needs a person
  let nightly = null;
  if (api.mode !== 'demo') { try { nightly = await api.oversight.nightlyJob(); } catch { nightly = { state: 'unavailable' }; } }
  const NIGHTLY = {
    failed: (n) => `${n.summary} (${fdatetime(n.at)}). Tell the developer: fee reminders or privacy clean-up may not have run.`,
    stale: (n) => `The nightly job has not reported since ${fdatetime(n.at)}. Tell the developer.`,
    none: () => 'No nightly job result recorded yet. If the app has been live for more than a day, tell the developer.',
    unavailable: () => 'The nightly job status could not be loaded.',
  };
  const todo = [
    nightly && NIGHTLY[nightly.state] && ['#/audit', 'shield', NIGHTLY[nightly.state](nightly)],
    ...stillRunning,
    unmarkedProgs.length && ['#/attendance', 'check', `Attendance not complete today: ${unmarkedProgs.join(', ')}`],
    unreadMsgs && ['#/messages', 'chat', `${plural(unreadMsgs, 'parent message', 'parent messages')} not yet read by staff`],
    awaitingNotices && ['#/notices', 'bell', `${plural(awaitingNotices, 'notice', 'notices')} awaiting acknowledgement (${plural(ack.receipts, 'parent', 'parents')})`],
    overdueKids && ['#/reports', 'rupee', `${plural(overdueKids, 'child', 'children')} with overdue fees`],
    leavePending && ['#/staff-leave', 'calendar', `${plural(leavePending, 'staff leave request', 'staff leave requests')} waiting`],
    docs && docs.total > 0 && (docs.expired + docs.expiring
      ? [ctx.href('/staff-documents', { filter: 'expiring' }), 'shield', `${plural(docs.expired + docs.expiring, 'staff document', 'staff documents')} expired or expiring within 30 days${docs.missing ? `, ${docs.missing} missing` : ''}`]
      : [ctx.href('/staff-documents', { filter: 'missing' }), 'shield', `${plural(docs.missing, 'driver', 'drivers')} with no valid driving licence on record`]),
    enq && enq.visitsToday && [ctx.href('/admissions', { status: 'visitBooked' }), 'users', `${plural(enq.visitsToday, 'admissions visit', 'admissions visits')} booked for today`],
    enq && enq.notContacted && [ctx.href('/admissions', { status: 'new' }), 'users', `${plural(enq.notContacted, 'enquiry', 'enquiries')} not contacted within 2 days`],
    inv && inv.total > 0 && [ctx.href('/inventory', { filter: inv.low ? 'low' : 'repair' }), 'check', `Inventory: ${plural(inv.low, 'item', 'items')} low on stock, ${plural(inv.repair, 'material', 'materials')} needing repair`],
    inc && inc.unreviewed && [ctx.href('/incidents', { state: 'unreviewed' }), 'shield', `${plural(inc.unreviewed, 'incident report', 'incident reports')} to review`],
    inc && inc.unacknowledged && [ctx.href('/incidents', { state: 'shared' }), 'shield', `${plural(inc.unacknowledged, 'incident report', 'incident reports')} not acknowledged by the parents after 24 hours`],
    cov.length && [ctx.href('/staff-attendance'), 'users', `${plural(cov.length, 'programme', 'programmes')} without cover today (teacher away)`],
    openRequests && [ctx.href('/admin', { tab: 'requests' }), 'shield', `${plural(openRequests, 'open data request', 'open data requests')} (privacy law: answer promptly)`],
    undecided && ['#/settings', 'shield', `${plural(undecided, 'kind of record has', 'kinds of record have')} no retention period yet, so nothing of that kind is ever deleted`],
    leftNoDate && [ctx.href('/people', { status: 'nodate' }), 'users', `${plural(leftNoDate, 'child', 'children')} left without a leaving date (needed for deleting their records on time)`],
  ].filter(Boolean);
  const attention = `<h2 style="margin-top:20px">Needs attention</h2>${todo.length
    ? `<ul class="list card-list">${todo.map(([h, ic, t]) => `<li><a class="row" href="${esc(h)}" style="text-decoration:none;color:inherit">${icon(ic)}<span class="grow">${esc(t)}</span><span aria-hidden="true">&rarr;</span></a></li>`).join('')}</ul>`
    : empty('All clear', 'Nothing is waiting for you right now.')}
    ${away.length ? `<h2 style="margin-top:20px">Away today</h2><ul class="list card-list">${away.map((a) => `<li><div class="row between"><span><strong>${esc(a.staffName)}</strong> <small>${esc(ROLE_LABEL[a.role] || a.role || '')}</small></span><span>${esc(a.typeName)}${a.halfDay ? ' (half day)' : ''}</span></div></li>`).join('')}</ul>` : ''}`;
  return `
    <div class="page-head"><div><h1>School overview</h1><div class="sub">${fdate(today)} &middot; ${esc(db.academicYears.find((a) => a.id === ayId)?.label || DASH)}</div></div></div>
    ${await yearBanner(ctx)}
    ${attFail || busFail ? unavailable(`${attFail ? 'Some attendance registers' : ''}${attFail && busFail ? ' and ' : ''}${busFail ? 'Some bus data' : ''}`) : ''}
    <div class="grid cols-4">
      ${kpi('active children', esc(students.filter((s) => s.status === 'active').length))}
      ${kpi('present today', attFail ? DASH : marked ? `${present}/${marked}` : DASH)}
      ${kpi('fees outstanding', money(outstanding), outstanding ? 'bad' : '')}
      ${kpi('buses on the road', busFail ? DASH : esc(active))}
    </div>
    ${attention}
    ${ratioRows && ratioRows.length ? `<h2 style="margin-top:20px">Adults and children today</h2><a class="card link" href="#/ratios" style="display:block"><ul class="list">${ratioRows.map((r) => `<li><div class="row between"><span>${esc(r.name)}</span><strong>${esc(ratioText(r))}</strong></div></li>`).join('')}</ul></a>` : ''}
    <h2 style="margin-top:20px">Coming up</h2>${eventList(evs)}
    <h2 style="margin-top:20px">Go to</h2>
    <div class="grid cols-3">${tile('#/notices', 'bell', 'Notices', 'Send and track acknowledgements')}${tile('#/calendar', 'calendar', 'Calendar', 'Holidays, events, CSV import')}${tile('#/attendance', 'check', 'Attendance')}${tile('#/learning', 'learn', 'Learning', 'Observations, progress, reports, curriculum')}${tile('#/bus', 'bus', 'Bus fleet')}${tile('#/fees', 'rupee', 'Fees')}${tile('#/reports', 'chart', 'Reports')}</div>`;
}

// The year change (fees): from 60 days before the current year ends; payments dated after it fail until the next year exists.
async function yearBanner(ctx) {
  let n = null;
  try { n = await ctx.api.fees.yearNotice(); } catch { return ''; }
  if (!n) return '';
  const admin = ctx.persona.role === 'admin';
  if (n.kind === 'switch') {
    return `<div class="banner warn" role="status"><strong>${esc(n.nextLabel)} has begun.</strong> ${admin ? `<a href="${esc(ctx.href('/fees/structures', { ay: n.nextId }))}">Make it the current year</a>` : 'Ask the principal to make it the current year'} so the fee lists and reports show it.</div>`;
  }
  const when = n.daysLeft >= 0 ? `ends on ${fdate(n.endDate)} (${n.daysLeft === 0 ? 'today' : `in ${n.daysLeft} day${n.daysLeft === 1 ? '' : 's'}`})` : `ended on ${fdate(n.endDate)}`;
  return `<div class="banner ${n.daysLeft >= 0 ? 'warn' : 'bad'}" role="status"><strong>The academic year ${esc(when)}.</strong> No payment dated after that can be recorded until the next year is started. ${admin ? '<a href="#/fees/structures">Start the next academic year</a>' : 'Ask the principal to start the next academic year (Fee structures).'}</div>`;
}

async function accountantHome(ctx) {
  const { api, db } = ctx;
  const today = todayISO();
  const ayId = db.school.currentAcademicYearId;
  let rows = null, totals = {};
  try { const r = await api.fees.outstandingReport({ academicYearId: ayId, asOfDate: today }); rows = r.rows; totals = r.totals || {}; } catch { /* unavailable */ }
  const outstanding = rows ? (totals.balancePaise ?? rows.reduce((s, x) => s + (x.balancePaise || 0), 0)) : null;
  const overdue = rows ? rows.filter((r) => (r.overdueDays || 0) > 0 && r.balancePaise > 0).length : null;
  // collected = money actually received today; applying existing credit is an internal transfer, not new money
  let collected = null;
  try { collected = (await api.fees.payments({ from: today, to: today })).filter((p) => p.status === 'valid' && p.mode !== 'credit').reduce((s, p) => s + p.amountPaise, 0); } catch { /* unavailable */ }
  // what needs doing, from figures the app already works out; a check that cannot be made is listed as such
  const real = api.mode !== 'demo';
  const todo = [], failed = [];
  try {
    const lf = await api.fees.lateFeesDueList();
    if (lf.length) todo.push([real ? '#/fees/late-fees' : ctx.href('/fees', { status: 'overdue' }), 'rupee', `${lf.length} invoice${lf.length === 1 ? '' : 's'} with a late fee to apply (${money(lf.reduce((s, x) => s + x.lateFeePaise, 0))})`]);
  } catch { failed.push('late fees'); }
  try {
    const bad = (await api.fees.reconcile()).checks.filter((c) => !c.ok).length;
    if (bad) todo.push([ctx.href('/reports', { tab: 'reconcile' }), 'shield', `${bad} reconciliation check${bad === 1 ? '' : 's'} failing`]);
  } catch { failed.push('reconciliation'); }
  try {
    const upi = await api.fees.claims({ status: 'pending' });
    if (upi.length) todo.push(['#/fees/upi', 'rupee', `${upi.length} UPI payment${upi.length === 1 ? '' : 's'} reported by parents to check against the bank (${money(upi.reduce((s, c) => s + c.amountPaise, 0))})`]);
  } catch { failed.push('UPI reports'); }
  if (real && api.fees.settlementReport) {
    try {
      const n = (await api.fees.settlementReport({ from: addDays(today, -60), to: today })).unmatchedLedger.length;
      if (n) todo.push(['#/reports/settlements', 'chart', `${n} online payment${n === 1 ? '' : 's'} or refund${n === 1 ? '' : 's'} of the last 60 days not in an imported settlement`]);
    } catch { failed.push('online settlements'); }
  }
  const attention = `<h2 style="margin-top:20px">Needs attention</h2>${failed.length ? unavailable(`The ${failed.join(', ')} check`) : ''}${todo.length
    ? `<ul class="list card-list">${todo.map(([h, ic, t]) => `<li><a class="row" href="${esc(h)}" style="text-decoration:none;color:inherit">${icon(ic)}<span class="grow">${esc(t)}</span><span aria-hidden="true">&rarr;</span></a></li>`).join('')}</ul>`
    : failed.length ? '' : empty('All clear', 'No late fees to apply, no UPI payment to check and every reconciliation check passes.')}`;
  return `
    <div class="page-head"><div><h1>Accounts</h1><div class="sub">${fdate(today)}</div></div></div>
    ${await yearBanner(ctx)}
    ${rows === null || collected === null ? unavailable('Some fee figures') : ''}
    <div class="grid cols-3">${kpi('outstanding', money(outstanding), outstanding ? 'bad' : '')}${kpi('children with overdue fees', overdue ?? DASH, overdue ? 'bad' : '')}<a class="kpi good" href="${esc(ctx.href('/reports', { tab: 'collection', from: today, to: today }))}" style="text-decoration:none;color:inherit"><div class="v">${money(collected)}</div><div class="l">collected today</div></a></div>
    ${attention}
    <h2 style="margin-top:20px">Go to</h2>
    <div class="grid cols-2">${tile('#/fees', 'rupee', 'Invoices & payments', 'Record payments, print receipts')}${tile('#/fees/structures', 'receipt', 'Fee structures', 'Generate invoices by term')}${tile('#/reports', 'chart', 'Reports', 'Outstanding, day book, summary, reconciliation')}${tile('#/audit', 'shield', 'Audit log')}${real ? `${tile('#/fees/late-fees', 'rupee', 'Late fees due')}${tile('#/reminders', 'bell', 'Reminders sent')}${tile('#/reports/settlements', 'chart', 'Online settlements')}` : ''}</div>`;
}

async function driverHome(ctx) {
  const { api, persona } = ctx;
  const routes = await api.transport.routes();
  const mine = routes.filter((r) => r.driverId === persona.staffId);
  const cards = [];
  for (const r of mine) {
    let t = null;
    let failed = false;
    try { t = await api.transport.activeTrip(r.id); } catch { failed = true; }
    cards.push(`<div class="card stack"><div class="row between"><h3>${esc(r.name)}</h3>${failed ? badge('Status unavailable', 'bad') : t ? badge(t.simulated ? 'Trip active (simulated)' : 'Trip active', 'ok') : badge('No active trip', 'mute')}</div>
      <div class="muted">Bus ${esc(r.busNo)} &middot; ${esc(r.stops.length)} stops</div><a class="btn primary" href="#/bus">${t ? 'Open trip' : 'Start a trip'}</a></div>`);
  }
  const me = ctx.db.staff.find((x) => x.id === persona.staffId);
  return `<div class="page-head"><div><h1>Hello, ${esc(me?.firstName || 'driver')}</h1><div class="sub">${fdate(todayISO())}</div></div></div>
    <div class="stack">${cards.join('') || empty('No route assigned to this driver')}</div>`;
}

export async function render(ctx) {
  const by = { parent: parentHome, teacher: teacherHome, admin: adminHome, accountant: accountantHome, driver: driverHome };
  const fn = by[ctx.persona.role];
  ctx.el.innerHTML = fn ? await fn(ctx) : empty('Nothing here yet');
  if (ctx.persona.role === 'parent') mountInstall(ctx.el.querySelector('#home-install'), { dismissible: true, cleanup: ctx.cleanup });
}
