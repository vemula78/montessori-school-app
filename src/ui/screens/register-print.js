// Paper fallback for the register when the network is down. Route (bare, printable): #/print/register/:programId
//   ?kind=month&month=YYYY-MM  a blank monthly register (A4 landscape): the programme's active children down the side,
//                              the month's working days across (weekly offs and holidays left out, from the school
//                              calendar through the api), empty boxes to tick;
//   ?kind=today                today's list (A4): arrival, departure and collected-by columns to fill in by hand.
// Principal and the programme's teachers only; anyone else sees "Not available" and nothing of the class.
import { todayISO, isISODate, daysInMonth, dayOfWeek } from '../../domain/dates.js';
import { esc, fdate, empty, fullName } from '../components.js';
import { isRealMode } from '../mode.js';

const WEEKDAY = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTH_NAME = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** 'YYYY-MM' → every date of that month, or null when the month is malformed. */
export function monthDates(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(month || '');
  if (!m || !isISODate(`${m[1]}-${m[2]}-01`)) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  return Array.from({ length: daysInMonth(y, mo) }, (_, i) => `${m[1]}-${m[2]}-${String(i + 1).padStart(2, '0')}`);
}

/** The month's working days for this programme, asked of the api one date at a time (the calendar is the single source). */
export async function workingDaysOf(api, programId, month) {
  const all = monthDates(month) || [];
  const ok = await Promise.all(all.map((d) => api.calendar.isWorkingDay(d, programId)));
  return all.filter((_, i) => ok[i]);
}

const head = (school, title, sub, demo) => `${demo ? '<div class="stamp">DEMO &mdash; FAKE DATA</div>' : ''}
  <header class="reg-head">${school ? `<div class="reg-school">${esc(school)}</div>` : ''}<div class="reg-title">${esc(title)}</div><div>${sub}</div></header>`;

export function monthHtml({ school, programName, month, days, kids, demo }) {
  const [y, m] = month.split('-').map(Number);
  return `<article class="reg reg-month" aria-label="Blank register">
    ${head(school, 'ATTENDANCE REGISTER', `${esc(programName)} &middot; ${esc(MONTH_NAME[m - 1])} ${esc(y)} &middot; ${esc(days.length)} working day${days.length === 1 ? '' : 's'}`, demo)}
    ${days.length ? `<table class="reg-t"><thead><tr><th class="reg-name">Child</th>${days.map((d) => `<th class="reg-day" data-date="${esc(d)}">${esc(Number(d.slice(8)))}<br><small>${esc(WEEKDAY[dayOfWeek(d)])}</small></th>`).join('')}</tr></thead>
      <tbody>${kids.map((s) => `<tr><td class="reg-name">${esc(fullName(s))}</td>${days.map(() => '<td class="reg-box"></td>').join('')}</tr>`).join('')}</tbody></table>`
      : '<p>No working days in this month.</p>'}
    <p class="reg-note">P present &middot; A absent &middot; L late &middot; V leave. Enter these marks in the app when it is back; weekly offs and holidays are left out.</p>
  </article>`;
}

export function todayHtml({ school, programName, date, kids, demo }) {
  return `<article class="reg reg-today" aria-label="Today's list">
    ${head(school, 'TODAY’S LIST', `${esc(programName)} &middot; ${fdate(date)}`, demo)}
    <table class="reg-t"><thead><tr><th class="reg-name">Child</th><th>Arrival time</th><th>Departure time</th><th>Collected by</th></tr></thead>
      <tbody>${kids.map((s) => `<tr><td class="reg-name">${esc(fullName(s))}</td><td class="reg-box"></td><td class="reg-box"></td><td class="reg-box"></td></tr>`).join('')}</tbody></table>
    <p class="reg-note">Only a person on the child&rsquo;s pick-up list may collect them. Enter the register in the app when it is back.</p>
  </article>`;
}

export async function render(ctx) {
  const { api, persona, query, db } = ctx;
  const pid = ctx.params.programId;
  const kind = query.kind === 'today' ? 'today' : 'month';
  const style = document.createElement('style');
  style.textContent = `@page { size: A4${kind === 'month' ? ' landscape' : ''}; margin: 10mm; }`;
  document.head.appendChild(style);
  ctx.cleanup(() => style.remove());
  const unavailable = empty('Not available', 'The printed register is for the principal and the class teachers.');
  if (!['admin', 'teacher'].includes(persona.role) || (persona.role === 'teacher' && !(persona.programIds || []).includes(pid))) { ctx.el.innerHTML = unavailable; return; }
  const prog = (db.programs || []).find((p) => p.id === pid);
  if (!prog) { ctx.el.innerHTML = empty('Programme not found'); return; }
  const today = todayISO();
  const month = monthDates(query.month) ? query.month : today.slice(0, 7);
  let kids, days = [];
  try {
    kids = (await api.people.students({ programId: pid })).filter((s) => s.status === 'active');
    if (kind === 'month') days = await workingDaysOf(api, pid, month);
  } catch (e) { ctx.el.innerHTML = unavailable; return; }
  const args = { school: db.school?.name || '', programName: prog.name, kids, demo: !isRealMode() };
  ctx.el.innerHTML = `<div class="no-print row between" style="max-width:1120px;margin:0 auto 12px">
      <button class="btn" id="g-back">&larr; Back</button>
      <button class="btn primary" id="g-print">Print / Save as PDF</button></div>
    ${kids.length ? (kind === 'month' ? monthHtml({ ...args, month, days }) : todayHtml({ ...args, date: today })) : empty('No children in this class')}`;
  ctx.el.querySelector('#g-print').addEventListener('click', () => window.print());
  ctx.el.querySelector('#g-back').addEventListener('click', () => (history.length > 1 ? history.back() : ctx.go('/attendance', { program: pid })));
}

