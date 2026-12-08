// Daily attendance for one programme. Non-working days are refused by the api (single source of truth).
import { todayISO, addDays, isISODate } from '../../domain/dates.js';
import { esc, empty, pageHead, fdate, ftime, fullName, options, attempt, indexBy, toast, notifyQuota, confirmDialog, badge, DASH } from '../components.js';
import { loadAlerts, alertsUnavailable, healthBadge, wireHealthBadges } from '../health-alerts.js';

// the buttons show the whole word (letters alone were cryptic during roll call on a phone); on a phone they sit under the name
const OPTS = [['present', 'p', 'Present'], ['absent', 'a', 'Absent'], ['late', 'l', 'Late'], ['leave', 'v', 'Leave']];
const SNAPSHOT_DAYS = 60; // the real app loads attendance of the last 60 days (my_snapshot, migration 0003)

// Marks not saved yet, per device (a back gesture or a discarded tab must not lose a half-taken register): student ids and
// status codes only, keyed by programme and date. A per-device convenience: any storage failure just means no draft.
const DRAFT_KEY = 'montessori.register-draft.v1';
const readDrafts = () => { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}') || {}; } catch { return {}; } };
function saveDraft(key, marks, today) {
  const all = readDrafts();
  const old = addDays(today, -7);
  for (const k of Object.keys(all)) if (k.split('|')[1] < old) delete all[k];
  if (Object.keys(marks).length) all[key] = marks; else delete all[key];
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify(all)); } catch { /* not kept: worst case the marks are tapped again */ }
}

// a trip's boarding marks still standing: an "Undo" (corrected) cancels that child's latest mark
function standingMarks(t) {
  const out = [];
  for (const e of t.childEvents || []) {
    if (e.type !== 'corrected') { out.push(e); continue; }
    const i = out.map((x) => x.studentId).lastIndexOf(e.studentId);
    if (i >= 0) out.splice(i, 1);
  }
  return out;
}

// a short badge: "Late pick-up 16:15", "Early pick-up 12:30", "Collected by Sarla (Grandmother)"
const changeBadge = (r) => {
  if (!r) return '';
  const first = String(r.contactName || '').split(' ')[0];
  const text = r.kind === 'collector' ? `Collected by ${first || 'a person on the list'}${r.contactRelation ? ` (${r.contactRelation})` : ''}` : `${r.kind === 'late' ? 'Late' : 'Early'} pick-up ${r.time || ''}`.trim();
  return ` <span class="badge warn" data-pickup-change>${esc(text)}</span>`;
};
const unsavedText = (n) =>(n ? `${n} unsaved mark${n === 1 ? '' : 's'}` : '');
// the real app keeps a register it could not send on this phone (api.sync) and sends it when the connection is back
const WAITING = 'Saved on this phone — waiting to send';
const STATUS_LABEL = Object.fromEntries(OPTS.map(([v, , l]) => [v, l]));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const syncKey = (pending, failed) => `${pending.map((x) => x.id).join('|')}/${failed.map((x) => x.id).join('|')}`;

export async function render(ctx) {
  const { api, db, persona, query } = ctx;
  const progs = persona.role === 'teacher' ? db.programs.filter((p) => (persona.programIds || []).includes(p.id)) : db.programs;
  if (!progs.length) { ctx.el.innerHTML = `${pageHead('Attendance')}${empty('No programme assigned to you')}`; return; }
  const programId = progs.find((p) => p.id === query.program)?.id || progs[0].id;
  const today = todayISO();
  const date = isISODate(query.date) ? query.date : today;
  // the real app has only the last SNAPSHOT_DAYS days loaded: an older day would look unmarked, and saving would overwrite it
  const earliest = api.mode === 'supabase' ? addDays(today, -SNAPSHOT_DAYS) : null;
  const tooOld = earliest !== null && date < earliest;

  const [rows, working, leave, trips, alerts, pending, failed, changes] = await Promise.all([
    api.attendance.forDate(date, programId),
    api.calendar.isWorkingDay(date, programId),
    api.care.leave({ programId, from: date }).catch(() => []),
    api.transport.trips({ date }).catch(() => []), // the children's morning bus boarding, where this user may see it
    loadAlerts(api, programId),
    api.sync.pending().catch(() => []),
    api.sync.failed().catch(() => []),
    api.care.changes({ programId, date }).catch(() => []), // the families' pick-up changes for this day (read beside the child)
  ]);
  const changeFor = new Map(changes.filter((r) => r.status === 'active').map((r) => [r.studentId, r]));
  // marks of this day waiting on this phone, in queue order (a later one for the same child wins)
  const queued = new Map();
  for (const item of pending) if (item.date === date) for (const m of item.marks) queued.set(m.studentId, m.status);
  const waitingMarks = pending.reduce((n, x) => n + x.marks.length, 0);
  // absences parents reported: shown above the register; an unmarked child on one is pre-ticked "On leave" (not saved)
  const reported = leave.filter((r) => r.status === 'active');
  const leaveToday = new Map(reported.filter((r) => r.fromDate <= date && date <= r.toDate).map((r) => [r.studentId, r]));
  const stu = indexBy(db.students);
  const boarded = new Map();
  for (const t of trips) if (t.direction === 'pickup') for (const e of standingMarks(t)) if (e.type === 'boarded' && !boarded.has(e.studentId)) boarded.set(e.studentId, e.ts);
  const draftKey = `${programId}|${date}`;
  const draft = readDrafts()[draftKey] || {};

  let reason = '';
  if (!working) {
    try {
      const evs = await api.calendar.events({ academicYearId: db.school.currentAcademicYearId, programId });
      const h = evs.find((e) => e.type === 'holiday' && e.startDate <= date && date <= e.endDate);
      reason = h ? `Holiday: ${h.title}` : 'Weekly off';
    } catch { reason = 'Weekly off or holiday'; }
  }

  const prevWorking = async () => {
    let d = addDays(date, -1);
    for (let i = 0; i < 30; i++, d = addDays(d, -1)) if (await api.calendar.isWorkingDay(d, programId)) return d;
    return null;
  };

  // summary for the last 14 days (counts per student)
  const from = addDays(date, -13);
  const summaries = new Map();
  for (const r of rows) { try { summaries.set(r.studentId, await api.attendance.summary(r.studentId, from, date)); } catch { /* shown as dash */ } }
  const sc = (s, k) => { const o = s?.counts ?? s; return o && o[k] != null ? o[k] : DASH; };

  ctx.el.innerHTML = `${pageHead('Attendance', progs.find((p) => p.id === programId).name)}
    <div class="row" style="margin-bottom:12px">
      ${progs.length > 1 ? `<select id="a-prog" aria-label="Programme" style="width:auto">${options(progs.map((p) => ({ value: p.id, label: p.name })), programId)}</select>` : ''}
      <button class="btn sm" id="a-prev" aria-label="Previous day"${earliest && date <= earliest ? ' disabled' : ''}>&larr;</button>
      <input type="date" id="a-date" value="${esc(date)}" max="${esc(today)}"${earliest ? ` min="${esc(earliest)}"` : ''} style="width:auto" aria-label="Date">
      <button class="btn sm" id="a-next" aria-label="Next day"${date >= today ? ' disabled' : ''}>&rarr;</button>
      ${date !== today ? '<button class="btn sm" id="a-today">Today</button>' : ''}
      <span class="muted">${fdate(date)}</span>
      <a class="btn sm" href="${esc(ctx.href(`/print/emergency-class/${programId}`))}">Emergency cards</a>
      <a class="btn sm" href="${esc(ctx.href(`/print/register/${programId}`, { kind: 'month', month: date.slice(0, 7) }))}" title="A paper register for when the network is down">Print blank register</a>
      <a class="btn sm" href="${esc(ctx.href(`/print/register/${programId}`, { kind: 'today' }))}">Print today&rsquo;s list</a>
    </div>
    ${reported.length ? `<div class="card stack" style="margin-bottom:12px"><h2 style="margin:0">Absences reported by parents</h2><ul class="list">${reported.map((r) => `<li><div class="row between"><div><div class="item-title">${esc(fullName(stu.get(r.studentId)))}</div>
      <small>${fdate(r.fromDate)}${r.toDate !== r.fromDate ? ` to ${fdate(r.toDate)}` : ''}${r.reason ? ` &middot; ${esc(r.reason)}` : ''}</small></div>
      ${r.seenAt ? '<span class="badge ok">Seen</span>' : `<button class="btn sm" data-seen="${esc(r.id)}">Mark seen</button>`}</div></li>`).join('')}</ul></div>` : ''}
    ${waitingMarks ? `<div class="banner warn" role="status"><strong>${esc(plural(waitingMarks, 'mark'))} saved on this phone</strong>, waiting to send to the school. They go by themselves when the connection is back.
      <div class="row" style="margin-top:6px"><button class="btn sm" id="a-sendnow">Send now</button></div></div>` : ''}
    ${failed.length ? `<div class="card stack" style="margin-bottom:12px"><h2 style="margin:0">Could not send</h2><p class="muted" style="margin:0">The school did not accept these marks, so they are not recorded. Mark the children again, then discard.</p>
      <ul class="list">${failed.map((f) => `<li><div class="row between"><div><div class="item-title">${esc(fdate(f.date))}</div>
      <small>${f.marks.map((m) => `${esc(stu.get(m.studentId) ? fullName(stu.get(m.studentId)) : 'A child')}: ${esc(STATUS_LABEL[m.status] || m.status)}`).join(', ')}</small><br><small class="err">${esc(f.reason)}</small></div>
      <button class="btn sm" data-discard="${esc(f.id)}">Discard</button></div></li>`).join('')}</ul></div>` : ''}
    ${alertsUnavailable(alerts)}${tooOld ? `<div class="banner warn"><strong>Older days are not loaded in the app.</strong> The register for ${fdate(date)} is in the attendance report and the data export; it cannot be changed here.</div>` : ''}
    ${working ? '' : `<div class="banner warn"><strong>${esc(reason)}.</strong> This is not a working day, so attendance cannot be saved.
      <div class="row" style="margin-top:6px"><button class="btn sm" id="a-lastwork">Go to previous working day</button></div></div>`}
    ${rows.length ? `
    <form id="a-form"><fieldset${working && !tooOld ? '' : ' disabled'} style="border:0;margin:0;padding:0;min-width:0"><div class="card flat" style="padding:0;overflow:hidden">
      ${rows.map((r) => {
        const s = stu.get(r.studentId);
        const sm = summaries.get(r.studentId);
        const lv = leaveToday.get(r.studentId);
        const bus = boarded.get(r.studentId);
        // a mark waiting on this phone first, then the saved status, then this device's unsaved mark, then the morning
        // bus, then a parent-reported absence
        const q = queued.get(r.studentId);
        const pick = q || r.status || (OPTS.some(([v]) => v === draft[r.studentId]) ? draft[r.studentId] : null) || (bus ? 'present' : null) || (lv ? 'leave' : null);
        const busNote = bus ? `<br><small${r.status === 'absent' || r.status === 'leave' ? ' class="badge bad"' : ''}><strong>Came by bus</strong> ${ftime(bus)}${r.status === 'absent' || r.status === 'leave' ? ' but marked away: check where the child is' : ''}</small>` : '';
        return `<div class="att-row"><div><div class="item-title">${esc(fullName(s))} ${healthBadge(alerts.map.get(r.studentId))}${changeBadge(changeFor.get(r.studentId))}</div><small>last 14 days: ${sc(sm, 'present')} present, ${sc(sm, 'absent')} absent</small>${busNote}${lv ? `<br><small><strong>Absence reported</strong>${lv.reason ? `: ${esc(lv.reason)}` : ''}${r.status ? '' : ' (pre-ticked; save to record)'}</small>` : ''}${q ? `<br>${badge(WAITING, 'warn')}` : ''}</div>
          <div class="att-opts" role="radiogroup" aria-label="Attendance for ${esc(fullName(s))}">${OPTS.map(([val, cls, label]) => `<label><input type="radio" name="st-${esc(r.studentId)}" value="${esc(val)}"${pick === val ? ' checked' : ''}><span class="${esc(cls)}">${esc(label)}</span></label>`).join('')}</div></div>`;
      }).join('')}
    </div>
    <div class="sticky-actions row"><button type="button" class="btn" id="a-allp">Mark the rest present</button><button type="submit" class="btn primary">Save attendance</button>
      <small id="a-unsaved" role="status">${unsavedText(rows.filter((r) => { const v = draft[r.studentId]; return v && v !== (queued.get(r.studentId) || r.status); }).length)}</small></div></fieldset></form>` : empty('No children in this programme')}`;

  const go = (patch) => ctx.setQuery({ program: programId, date, ...patch });
  ctx.el.querySelector('#a-prog')?.addEventListener('change', (e) => go({ program: e.target.value }));
  ctx.el.querySelector('#a-date').addEventListener('change', (e) => e.target.value && go({ date: e.target.value }));
  ctx.el.querySelector('#a-prev').addEventListener('click', () => go({ date: addDays(date, -1) }));
  ctx.el.querySelector('#a-next').addEventListener('click', () => { if (date < today) go({ date: addDays(date, 1) }); });
  ctx.el.querySelector('#a-today')?.addEventListener('click', () => go({ date: today }));
  wireHealthBadges(ctx.el, alerts.map);
  ctx.el.querySelector('#a-lastwork')?.addEventListener('click', async () => { const d = await prevWorking(); d ? go({ date: d }) : toast('No working day found in the last 30 days', 'bad'); });
  const checkedOf = (id) => ctx.el.querySelector(`input[name="st-${CSS.escape(id)}"]:checked`)?.value;
  // what is ticked now and differs from the saved register: kept as this device's draft until saved
  const syncDraft = () => {
    const marks = {};
    for (const r of rows) { const v = checkedOf(r.studentId); if (v && v !== (queued.get(r.studentId) || r.status)) marks[r.studentId] = v; }
    saveDraft(draftKey, marks, today);
    ctx.el.querySelector('#a-unsaved').textContent = unsavedText(Object.keys(marks).length);
  };
  ctx.el.querySelector('#a-allp')?.addEventListener('click', () => {
    // only rows with nothing ticked: an absence, a late mark or a pre-ticked reported absence is never overwritten
    for (const r of rows) {
      if (checkedOf(r.studentId)) continue;
      const i = ctx.el.querySelector(`input[name="st-${CSS.escape(r.studentId)}"][value="present"]`);
      if (i) i.checked = true;
    }
    syncDraft();
  });
  ctx.el.querySelector('#a-form')?.addEventListener('change', syncDraft);
  ctx.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-seen]');
    if (b && (await attempt(() => api.care.markLeaveSeen(b.dataset.seen), 'Marked seen')).ok) ctx.rerender();
    const d = e.target.closest('[data-discard]');
    if (d && await confirmDialog('Discard these marks?', 'They were not recorded by the school and will be deleted from this phone.', { okLabel: 'Discard', kind: 'danger' })
      && (await attempt(() => api.sync.discard(d.dataset.discard), 'Discarded')).ok) ctx.rerender();
  });
  ctx.el.querySelector('#a-sendnow')?.addEventListener('click', async () => {
    const r = await attempt(() => api.sync.sendNow());
    if (!r.ok) return;
    const { sent, refused, waiting } = r.value;
    toast(waiting ? `Still no connection: ${plural(waiting, 'register')} waiting` : `Sent ${plural(sent, 'register')}${refused ? `; ${refused} could not be sent` : ''}`, waiting || refused ? 'bad' : undefined);
    ctx.rerender();
  });
  // the queue was sent (connection back, tab visible again) or changed in another tab: draw the register again
  const shownSync = syncKey(pending, failed);
  ctx.onChange(async () => {
    try { if (syncKey(await api.sync.pending(), await api.sync.failed()) !== shownSync) ctx.rerender(); } catch { /* the next change tries again */ }
  });
  ctx.el.querySelector('#a-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const marks = rows.map((r) => ({ studentId: r.studentId, status: e.target.querySelector(`input[name="st-${CSS.escape(r.studentId)}"]:checked`)?.value })).filter((x) => x.status);
    if (!marks.length) { toast('Choose a status for at least one child', 'bad'); return; }
    const ok = await attempt(() => api.attendance.mark(date, marks));
    if (!ok.ok) return;
    saveDraft(draftKey, {}, today);
    if (ok.value && ok.value.queued) { toast(`${WAITING}: the school gets ${plural(marks.length, 'mark')} when the connection is back`); ctx.rerender(); return; }
    toast(`Saved ${marks.length} record${marks.length === 1 ? '' : 's'}`);
    // the saved register shows the teacher has seen these reported absences
    const saved = new Set(marks.map((m) => m.studentId));
    for (const lv of leaveToday.values()) {
      if (lv.seenAt || !saved.has(lv.studentId)) continue;
      try { await api.care.markLeaveSeen(lv.id); } catch (err) { notifyQuota(err); /* the Mark seen button stays */ }
    }
    ctx.rerender();
  });
}
