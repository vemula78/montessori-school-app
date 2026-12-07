// Medicines at school. A parent authorises a medicine for their own child (what, how much, when, from and to which
// day) and reads every dose the school recorded; the teacher and the principal see today's medicines and record each
// dose as given or not given. The rules (dates, times, who may record, the witness) live in src/domain/medication.js;
// this screen only shows them. No photos or files: the medicine comes to school in its own labelled container.
import { todayISO, nowHHMM } from '../../domain/dates.js';
import { esc, empty, pageHead, fdate, badge, options, formModal, confirmDialog, notFoundOrThrow, errMessage } from '../components.js';

const STATE = { upcoming: ['Starts later', 'info'], current: ['Current', 'ok'], ended: ['Ended', 'mute'], stopped: ['Stopped', 'mute'] };
const stateChip = (s) => badge((STATE[s] || [s, 'mute'])[0], (STATE[s] || [s, 'mute'])[1]);
const range = (a) => `${fdate(a.fromDate)}${a.toDate !== a.fromDate ? ` to ${fdate(a.toDate)}` : ''}`;
const list = (v) => (v == null || v === '' ? [] : [].concat(v));
export const DECLARATION = 'I ask the school to give this medicine to my child as written above. I have given it in its original container with my child\'s name on it.';

/** The api's error in a toast; true when the call went through. */
async function act(ctx, fn, okMsg) {
  try { await fn(); } catch (e) { console.error(e); ctx.toast(errMessage(e), 'bad'); return false; }
  if (okMsg) ctx.toast(okMsg);
  return true;
}

// ---- what the forms send (pure, so the tests can check them) ---------------------------------------------------
/** The authorise form's values as the api's arguments. `declared` is true only when the box was ticked. */
export function authoriseArgs(v, studentId) {
  const asNeeded = v.schedule === 'asNeeded';
  const args = { studentId, medicine: String(v.medicine || '').trim(), dose: String(v.dose || '').trim(), route: v.route, fromDate: v.fromDate, toDate: v.toDate,
    storage: String(v.storage || '').trim(), declared: v.declared === '1' };
  if (asNeeded) { args.asNeeded = true; args.asNeededReason = String(v.asNeededReason || '').trim(); } else args.times = list(v.times).filter(Boolean);
  return args;
}

/** The record-a-dose form's values as the api's arguments (a scheduled slot, or a when-needed dose with its time). */
export function doseArgs(v, authId, slot) {
  const given = v.outcome !== 'notGiven';
  const args = { authId, outcome: given ? 'given' : 'notGiven', note: String(v.note || '').trim() };
  if (slot) args.slot = slot;
  if (v.time) args.time = v.time;
  if (given) { args.dose = String(v.dose || '').trim(); if (v.witnessId) args.witnessId = v.witnessId; } else args.reason = v.reason;
  return args;
}

// ---- shared pieces ---------------------------------------------------------------------------------------------
const outcomeText = (d, reasons) => (d.outcome === 'given' ? 'Given' : `Not given${d.reason ? ` (${d.reasonLabel || reasons?.get(d.reason) || d.reason})` : ''}`);
const outcomeChip = (d, reasons) => badge(outcomeText(d, reasons), d.outcome === 'given' ? 'ok' : 'warn');

/** The child's full dose log, newest first. */
export function doseLogHtml(doses) {
  if (!doses.length) return '<p class="muted" style="margin:0">No doses recorded yet.</p>';
  return `<div class="tablewrap"><table><thead><tr><th>Date</th><th>Time</th><th>Medicine</th><th>Given?</th><th>Given by</th><th>Witness</th><th>Note</th></tr></thead><tbody>${doses.map((d) => `<tr>
    <td>${esc(fdate(d.date))}</td><td>${esc(d.time)}</td><td>${esc(d.medicine)}${d.outcome === 'given' && d.dose ? `<br><small>${esc(d.dose)}</small>` : ''}</td>
    <td>${outcomeChip(d)}</td><td>${esc(d.givenByName || '—')}</td><td>${esc(d.witnessName || '—')}</td><td>${esc(d.note || '')}</td></tr>`).join('')}</tbody></table></div>`;
}

export function authorisationsHtml(rows, { canStop = false } = {}) {
  if (!rows.length) return '<p class="muted" style="margin:0">No medicine has been authorised.</p>';
  return `<ul class="list">${rows.map((a) => {
    const live = a.state === 'current' || a.state === 'upcoming';
    return `<li><div class="row between"><div><div class="item-title">${esc(a.medicine)} &middot; ${esc(a.dose)}</div>
      <small>${esc(a.routeLabel)} &middot; ${esc(a.scheduleText)}</small>
      <div><small>${esc(range(a))}${a.guardianName ? ` &middot; authorised by ${esc(a.guardianName)}` : ''}</small></div>
      ${a.storage ? `<div><small>Storage: ${esc(a.storage)}</small></div>` : ''}</div>
      <div class="row">${stateChip(a.state)}${canStop && live ? `<button class="btn sm" data-stop="${esc(a.id)}">Stop</button>` : ''}</div></div></li>`;
  }).join('')}</ul>`;
}

// ---- parent ----------------------------------------------------------------------------------------------------
export function authoriseFieldsHtml(kidName, routes, limits, today) {
  const n = Math.max(1, Number(limits.maxTimes) || 6);
  return `<label class="field"><span class="lbl">Name of the medicine</span><input name="medicine" required minlength="2" maxlength="80" autocomplete="off"></label>
    <div class="grid cols-2"><label class="field"><span class="lbl">Dose</span><input name="dose" required maxlength="80" autocomplete="off" placeholder="For example: 5 ml"></label>
    <label class="field"><span class="lbl">How it is given</span><select name="route" required>${options(routes.map((r) => ({ value: r.key, label: r.label })), routes[0]?.key)}</select></label></div>
    <fieldset class="field" style="border:0;padding:0;margin:0 0 12px"><legend class="lbl">When</legend>
      <label class="check"><input type="radio" name="schedule" value="times" checked> At set times of the day</label>
      <label class="check"><input type="radio" name="schedule" value="asNeeded"> Only when needed</label></fieldset>
    <div id="md-times"><span class="lbl">Times of day (up to ${esc(n)})</span>
      <div class="grid cols-3">${Array.from({ length: n }, (_, i) => `<input type="time" name="times" aria-label="Time ${esc(i + 1)}">`).join('')}</div></div>
    <label class="field" id="md-needed" hidden><span class="lbl">When is it needed?</span><input name="asNeededReason" maxlength="120" placeholder="For example: wheezing after running"></label>
    <div class="grid cols-2"><label class="field"><span class="lbl">First day</span><input type="date" name="fromDate" required min="${esc(today)}" value="${esc(today)}"></label>
    <label class="field"><span class="lbl">Last day</span><input type="date" name="toDate" required min="${esc(today)}" value="${esc(today)}"></label></div>
    <small>At most ${esc(limits.maxDays)} days at a time; authorise again after that.</small>
    <label class="field"><span class="lbl">How to store it (optional)</span><input name="storage" maxlength="120" placeholder="For example: in the fridge"></label>
    <label class="check" style="align-items:flex-start"><input type="checkbox" name="declared" value="1"> <span>${esc(DECLARATION)}</span></label>
    <small>For ${esc(kidName)}. You can stop it at any time.</small>`;
}

async function authorise(ctx, kid, routes, limits) {
  return formModal({
    title: `Authorise a medicine - ${kid.studentName}`, submitLabel: 'Send to the school',
    fieldsHtml: authoriseFieldsHtml(kid.studentName, routes, limits, todayISO()),
    onOpen: (d) => d.querySelectorAll('input[name="schedule"]').forEach((r) => r.addEventListener('change', () => {
      const needed = d.querySelector('input[value="asNeeded"]').checked;
      d.querySelector('#md-times').hidden = needed;
      d.querySelector('#md-needed').hidden = !needed;
    })),
    onSubmit: async (v) => {
      const args = authoriseArgs(v, kid.studentId);
      if (!args.declared) throw new Error('Tick the declaration before sending.');
      await ctx.api.medication.authorise(args);
    },
  });
}

async function renderParent(ctx) {
  const { api, query } = ctx;
  const kids = await api.medication.myChildren();
  if (!kids.length) { ctx.el.innerHTML = `${pageHead('Medicines at school')}${empty('No children linked to this account')}`; return; }
  const kid = kids.find((k) => k.studentId === query.student) || kids[0];
  ctx.el.innerHTML = `${pageHead('Medicines at school', kid.studentName)}
    ${kids.length > 1 ? `<div class="seg" role="tablist" style="margin-bottom:12px">${kids.map((k) => `<button role="tab" aria-pressed="${k.studentId === kid.studentId}" data-kid="${esc(k.studentId)}">${esc(k.studentName)}</button>`).join('')}</div>` : ''}
    <div class="stack">
      <div class="card stack"><div class="row between"><h2 style="margin:0">Authorised medicines</h2>${kid.canAuthorise ? '<button class="btn sm primary" id="md-add">Authorise a medicine</button>' : ''}</div>
        <p class="muted" style="margin:0;font-size:.85rem">The school gives a medicine only as you write it here, and records every dose below.</p>
        ${authorisationsHtml(kid.authorisations, { canStop: true })}</div>
      <div class="card stack"><h2 style="margin:0">Doses recorded by the school</h2>${doseLogHtml(kid.doses)}</div>
    </div>`;
  ctx.el.querySelectorAll('[data-kid]').forEach((b) => b.addEventListener('click', () => ctx.setQuery({ student: b.dataset.kid })));
  ctx.el.querySelector('#md-add')?.addEventListener('click', async () => {
    const [routes, limits] = await Promise.all([api.medication.routes(), api.medication.limits()]);
    if (await authorise(ctx, kid, routes, limits)) { ctx.toast('Sent to the school'); ctx.rerender(); }
  });
  ctx.el.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-stop]');
    if (s && await confirmDialog('Stop this medicine', 'The school will not give it from now on. The doses already recorded stay in the log.', { okLabel: 'Stop', kind: 'danger' })
      && await act(ctx, () => api.medication.stop(s.dataset.stop), 'Stopped')) ctx.rerender();
  });
}

// ---- teacher / principal ---------------------------------------------------------------------------------------
/** The record form: given (dose prefilled from the authorisation, optional witness) or not given with a reason. */
export function recordFieldsHtml(row, slot, staff, reasons) {
  return `<p style="margin:0 0 10px"><strong>${esc(row.medicine)}</strong> &middot; ${esc(row.dose)} &middot; ${esc(row.routeLabel)}${slot ? ` &middot; due at ${esc(slot)}` : ''}
      ${row.storage ? `<br><small>Storage: ${esc(row.storage)}</small>` : ''}</p>
    <fieldset class="field" style="border:0;padding:0;margin:0 0 12px"><legend class="lbl">What happened</legend>
      <label class="check"><input type="radio" name="outcome" value="given" checked> Given</label>
      <label class="check"><input type="radio" name="outcome" value="notGiven"> Not given</label></fieldset>
    <div id="md-given" class="stack">
      <label class="field"><span class="lbl">Dose given</span><input name="dose" maxlength="80" value="${esc(row.dose)}"></label>
      <label class="field"><span class="lbl">Witness (optional)</span><select name="witnessId">${options(staff.map((s) => ({ value: s.id, label: s.name })), '', { blank: 'No witness' })}</select></label></div>
    <label class="field" id="md-reason" hidden><span class="lbl">Reason</span><select name="reason">${options(reasons.map((r) => ({ value: r.key, label: r.label })), reasons[0]?.key)}</select></label>
    <div class="grid cols-2"><label class="field"><span class="lbl">Time</span><input type="time" name="time" value="${esc(nowHHMM())}"></label>
    <label class="field"><span class="lbl">Note (optional)</span><input name="note" maxlength="200"></label></div>`;
}

async function record(ctx, row, slot, staff, reasons) {
  return formModal({
    title: `Record a dose - ${row.studentName}`, submitLabel: 'Record',
    fieldsHtml: recordFieldsHtml(row, slot, staff, reasons),
    onOpen: (d) => d.querySelectorAll('input[name="outcome"]').forEach((r) => r.addEventListener('change', () => {
      const not = d.querySelector('input[value="notGiven"]').checked;
      d.querySelector('#md-given').hidden = not;
      d.querySelector('#md-reason').hidden = !not;
    })),
    onSubmit: (v) => ctx.api.medication.recordDose(doseArgs(v, row.authId, slot)),
  });
}

function doseLine(d, who, reasons) {
  const by = d.givenByName || who.get(d.givenBy) || 'a staff member';
  const wit = d.witnessId ? (d.witnessName || who.get(d.witnessId) || 'a staff member') : '';
  return `${outcomeChip(d, reasons)} <small>at ${esc(d.time)} by ${esc(by)}${wit ? `, witness ${esc(wit)}` : ''}${d.outcome === 'given' && d.dose ? ` &middot; ${esc(d.dose)}` : ''}${d.note ? ` &middot; ${esc(d.note)}` : ''}</small>`;
}

/** One medicine of one child today: its times (due or recorded), its when-needed doses, the storage note. */
function medicineHtml(row, who, reasons) {
  const slots = row.slots.map((s) => `<li><div class="row between"><div><strong>${esc(s.slot)}</strong> ${s.dose ? doseLine(s.dose, who, reasons) : badge('Due', 'warn')}</div>
    ${s.dose ? '' : `<button class="btn sm primary" data-rec="${esc(row.authId)}" data-slot="${esc(s.slot)}">Record</button>`}</div></li>`);
  const extra = row.extra.map((d) => `<li><div>${doseLine(d, who, reasons)}</div></li>`);
  const needed = row.asNeeded ? `<li><div class="row between"><small>Only when needed${row.asNeededReason ? `: ${esc(row.asNeededReason)}` : ''}${row.extra.length ? '' : ' &middot; none given today'}</small>
    <button class="btn sm" data-rec="${esc(row.authId)}">Record a dose</button></div></li>` : '';
  return `<div><div class="item-title">${esc(row.medicine)} &middot; ${esc(row.dose)}</div>
    <small>${esc(row.routeLabel)} &middot; ${esc(row.scheduleText)}</small>
    ${row.storage ? `<div><small>Storage: ${esc(row.storage)}</small></div>` : ''}
    <ul class="list">${slots.join('')}${extra.join('')}${needed}</ul></div>`;
}

export function todayHtml(ctx, t, who, reasons) {
  if (!t.rows.length) return empty('No medicines to give today', 'When a parent authorises a medicine for a child in your class, it appears here on the days it is due.');
  const kids = new Map(); // one card per child, their medicines inside
  for (const r of t.rows) { if (!kids.has(r.studentId)) kids.set(r.studentId, []); kids.get(r.studentId).push(r); }
  return `<div class="stack">${[...kids.values()].map((rows) => `<div class="card stack">
    <div class="row between"><div><div class="item-title">${esc(rows[0].studentName)}</div><small>${esc(rows[0].programName)}</small></div>
      <a class="btn sm" href="${esc(ctx.href('/medication', { studentId: rows[0].studentId }))}">Full log</a></div>
    ${rows.map((r) => medicineHtml(r, who, reasons)).join('')}</div>`).join('')}</div>`;
}

async function renderChild(ctx) {
  const kid = await ctx.api.medication.forChild(ctx.query.studentId).catch(notFoundOrThrow);
  const back = `<a class="btn sm" href="${esc(ctx.href('/medication'))}">Today's medicines</a>`;
  if (!kid) { ctx.el.innerHTML = `${pageHead('Medicines')}<div class="stack">${empty('Child not found', 'You can see the medicines of children in your own classes.')}${back}</div>`; return; }
  ctx.el.innerHTML = `${pageHead('Medicines', kid.studentName, back)}
    <div class="stack"><div class="card stack"><h2 style="margin:0">Authorised by the family</h2>${authorisationsHtml(kid.authorisations)}</div>
      <div class="card stack"><h2 style="margin:0">Doses recorded</h2>${doseLogHtml(kid.doses)}</div></div>`;
}

async function renderToday(ctx) {
  const { api, persona, query } = ctx;
  const progs = persona.role === 'admin' ? (ctx.db.programs || []) : [];
  const programId = progs.find((p) => p.id === query.programId)?.id || '';
  const [t, staff, reasons] = await Promise.all([api.medication.today(programId ? { programId } : {}), api.medication.staffChoices(), api.medication.notGivenReasons()]);
  const who = new Map(staff.map((s) => [s.id, s.name]));
  if (persona.staffId) who.set(persona.staffId, 'you');
  const reasonLabels = new Map(reasons.map((r) => [r.key, r.label]));
  ctx.el.innerHTML = `${pageHead('Medicines today', fdate(t.date))}
    <div class="row" style="margin-bottom:12px">
      ${progs.length > 1 ? `<select id="md-prog" aria-label="Programme" style="width:auto">${options(progs.map((p) => ({ value: p.id, label: p.name })), programId, { blank: 'All programmes' })}</select>` : ''}
      <span class="muted">${t.rows.length ? `${esc(t.due)} still to give &middot; ${esc(t.recorded)} recorded today` : ''}</span></div>
    ${todayHtml(ctx, t, who, reasonLabels)}`;
  ctx.el.querySelector('#md-prog')?.addEventListener('change', (e) => ctx.setQuery({ programId: e.target.value }));
  const byAuth = new Map(t.rows.map((r) => [r.authId, r]));
  ctx.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rec]');
    const row = b && byAuth.get(b.dataset.rec);
    if (row && await record(ctx, row, b.dataset.slot || null, staff, reasons)) { ctx.toast(`Recorded for ${row.studentName}`); ctx.rerender(); }
  });
}

export async function render(ctx) {
  if (ctx.persona.role === 'parent') return renderParent(ctx);
  return ctx.query.studentId ? renderChild(ctx) : renderToday(ctx);
}
