// PTM prep sheet (staff): one printable A4 page to hold in a parent-teacher meeting. Route #/print/ptm-prep/:studentId,
// linked from a booked slot on the PTM screen. It gathers what the api already returns for the child: observations of the
// last 60 days (shared with the family or staff-only, marked), what the child is working on and what comes next in each
// area, attendance for the academic year so far, and health alerts. Principal and the child's class teachers only;
// anything else is "Not available". Observations marked "Staff only" are for the teacher's eyes: do not hand this
// sheet to the family.
import { todayISO, addDays } from '../../domain/dates.js';
import { esc, fdate, empty, fullName, DASH } from '../components.js';
import { AREA_LABEL, STATUS_LABEL } from '../learn-labels.js';
import { isRealMode } from '../mode.js';

const WINDOW_DAYS = 60;
const text = (t) => (t ? `<span style="white-space:pre-wrap">${esc(t)}</span>` : 'None recorded');

/** The sheet's HTML. */
export function sheetHtml({ s, health, obs, lessons, att, attFrom, today }, { demo = false } = {}) {
  const from = addDays(today, -WINDOW_DAYS);
  const areas = lessons.areas.filter((a) => a.current.length || a.next.length);
  return `<article class="evr" aria-label="Meeting prep sheet for ${esc(fullName(s))}">
    ${demo ? '<div class="stamp">DEMO &mdash; FAKE DATA</div>' : ''}
    <header class="evr-head"><div class="evr-level">PARENT-TEACHER MEETING: PREP SHEET</div><div class="evr-year">For the teacher. Not for the family: it includes staff-only notes.</div></header>
    <table class="evr-id"><tbody>
      <tr><th>Name</th><td><strong>${esc(fullName(s))}</strong></td></tr>
      <tr><th>Class</th><td>${esc(s.programName || DASH)}</td></tr>
      <tr><th>Date of birth</th><td>${s.dob ? fdate(s.dob) : DASH}</td></tr></tbody></table>
    <table class="evr-t"><thead><tr class="sec"><th colspan="2">Allergies and medical alerts</th></tr></thead><tbody>
      <tr><td>Allergies</td><td>${text(health.allergies)}</td></tr>
      <tr><td>Medical alerts</td><td>${text(health.medical)}</td></tr>
      ${health.notes ? `<tr><td>Health note</td><td>${text(health.notes)}</td></tr>` : ''}</tbody></table>
    <table class="evr-t"><thead><tr class="sec"><th colspan="2">Attendance, ${esc(fdate(attFrom))} to ${esc(fdate(today))}</th></tr></thead><tbody>
      ${att ? `<tr><td>Working days</td><td class="sc">${esc(att.workingDays)}</td></tr>
        <tr><td>Present</td><td class="sc">${esc(att.present)}</td></tr><tr><td>Late</td><td class="sc">${esc(att.late)}</td></tr>
        <tr><td>Absent</td><td class="sc">${esc(att.absent)}</td></tr><tr><td>On leave</td><td class="sc">${esc(att.leave)}</td></tr>
        <tr><td>Not marked</td><td class="sc">${esc(att.unmarked)}</td></tr>` : '<tr><td colspan="2">Attendance could not be loaded.</td></tr>'}</tbody></table>
    <table class="evr-t"><thead><tr class="sec"><th colspan="2">Working on now and next, by area</th></tr></thead><tbody>
      ${areas.length ? areas.map((a) => `<tr><td>${esc(AREA_LABEL[a.area] || a.area)}</td><td>
        ${a.current.map((c) => `<div>Now: ${esc(c.name ?? DASH)} (${esc(STATUS_LABEL[c.status] || c.status)}, ${esc(fdate(c.date))})</div>`).join('')}
        ${a.next.map((p, i) => `<div>${i === 0 ? 'Next' : 'Then'}: ${esc(p.name)}</div>`).join('')}</td></tr>`).join('') : '<tr><td colspan="2">No progress recorded and no curriculum to suggest from.</td></tr>'}</tbody></table>
    <table class="evr-t"><thead><tr class="sec"><th colspan="2">Observations, ${esc(fdate(from))} to ${esc(fdate(today))}</th></tr></thead><tbody>
      ${obs.length ? obs.map((o) => `<tr><td>${esc(fdate(o.date))}<br>${esc(AREA_LABEL[o.area] || o.area)}<br><em>${o.sharedAt ? 'Shared with family' : 'Staff only'}</em></td>
        <td>${o.presentationName ? `<strong>${esc(o.presentationName)}</strong><br>` : ''}<span style="white-space:pre-wrap">${esc(o.text)}</span></td></tr>`).join('') : '<tr><td colspan="2">No observations in this period.</td></tr>'}</tbody></table>
  </article>`;
}

export async function render(ctx) {
  const { api, persona } = ctx;
  const style = document.createElement('style');
  style.textContent = '@page { size: A4; margin: 12mm; }';
  document.head.appendChild(style);
  ctx.cleanup(() => style.remove());
  const unavailable = empty('Not available', 'The prep sheet is for the principal and the child’s class teachers.');
  if (!['admin', 'teacher'].includes(persona.role)) { ctx.el.innerHTML = unavailable; return; }
  const id = ctx.params.id;
  const today = todayISO();
  let data;
  try {
    const [s, health, obs, lessons, years] = await Promise.all([
      api.people.student(id), api.health.get(id), api.observations.list({ studentId: id, from: addDays(today, -WINDOW_DAYS), to: today }),
      api.learning.nextLessons(id), api.calendar.academicYears(),
    ]);
    const year = years.find((y) => y.current);
    const attFrom = year && year.startDate <= today ? year.startDate : addDays(today, -WINDOW_DAYS);
    const att = await api.attendance.summary(id, attFrom, today).catch(() => null);
    data = { s, health, obs, lessons, att, attFrom, today };
  } catch (e) { ctx.el.innerHTML = unavailable; return; }
  ctx.el.innerHTML = `<div class="no-print row between" style="max-width:794px;margin:0 auto 12px">
      <button class="btn" id="p-back">&larr; Back</button>
      <button class="btn primary" id="p-print">Print / Save as PDF</button></div>
    ${sheetHtml(data, { demo: !isRealMode() })}`;
  ctx.el.querySelector('#p-print').addEventListener('click', () => window.print());
  ctx.el.querySelector('#p-back').addEventListener('click', () => (history.length > 1 ? history.back() : ctx.go('/ptm')));
}
