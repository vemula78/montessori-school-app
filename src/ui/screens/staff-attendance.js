// Staff attendance and cover (Phase 5). The principal marks each working day (present, half day, late with the time,
// absent, on leave) and corrects a self check-in; an approved leave shows as "on leave" and needs a correction note to
// mark otherwise. Every staff member checks themself in and reads their own month. The monthly sheet (counts per staff
// member) is the accountant's (counts only) and the principal's; it prints. Cover: the principal names a teacher to cover
// a programme on a day when its teacher is away; this is a record shown on the homes, it gives no register access.
import { todayISO } from '../../domain/dates.js';
import { esc, empty, pageHead, fdate, badge, options, formModal, attempt, toast, DASH } from '../components.js';

const field = (label, inner, help = '') => `<label class="field"><span class="lbl">${esc(label)}</span>${inner}${help ? `<span class="help">${esc(help)}</span>` : ''}</label>`;
const KIND = { present: 'ok', halfDay: 'warn', late: 'warn', absent: 'bad', onLeave: 'mute' };
const COLS = [['present', 'Present'], ['halfDay', 'Half day'], ['late', 'Late'], ['absent', 'Absent'], ['onLeave', 'On leave'], ['unmarked', 'Not marked']];

function sheetHtml(sh) {
  return `<p>${esc(sh.workingDays)} working day${sh.workingDays === 1 ? '' : 's'} up to ${esc(fdate(sh.to))}</p>
    <table class="table"><thead><tr><th scope="col">Staff member</th>${COLS.map(([, l]) => `<th scope="col">${esc(l)}</th>`).join('')}</tr></thead><tbody>
    ${sh.rows.map((r) => `<tr><th scope="row">${esc(r.name)}</th>${COLS.map(([k]) => `<td>${esc(r[k])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

async function markForm(ctx, row, date) {
  const statuses = await ctx.api.staffAttendance.statuses();
  return formModal({
    title: `${row.name}, ${fdate(date)}`, submitLabel: 'Save',
    fieldsHtml: `<div class="grid cols-2">${field('Status', `<select name="status" required>${options(statuses.map((s) => ({ value: s.key, label: s.label })), row.status || 'present')}</select>`)}
      ${field('Arrived at (late)', `<input type="time" name="time" value="${esc(row.time || '')}">`)}</div>
      ${field('Note', '<input name="note" maxlength="200">', row.onLeave ? 'This day is on approved leave: a correction note is needed to mark them at work.' : '')}`,
    onSubmit: (v) => ctx.api.staffAttendance.mark({ staffId: row.staffId, date, status: v.status, time: v.status === 'late' ? v.time : null, note: v.note || '' }),
  });
}

async function coverForm(ctx, need, date) {
  const teachers = (await ctx.api.cover.teachers()).filter((t) => t.id !== need.staffId);
  return formModal({
    title: `Cover for ${need.programName}, ${fdate(date)}`, submitLabel: 'Assign',
    fieldsHtml: `${field('Cover teacher', `<select name="coverStaffId" required>${options(teachers.map((t) => ({ value: t.id, label: t.name })), need.cover?.coverStaffId, { blank: 'Choose...' })}</select>`,
      'A record for the homes; it does not give the cover teacher this programme\'s register.')}${field('Note', '<input name="note" maxlength="200">')}`,
    onSubmit: (v) => ctx.api.cover.assign({ date, programId: need.programId, coverStaffId: v.coverStaffId, absentStaffId: need.staffId, note: v.note || '' }),
  });
}

async function principal(ctx) {
  const date = ctx.query.date || todayISO();
  const [day, needed] = await Promise.all([ctx.api.staffAttendance.day({ date }), ctx.api.cover.needed({ date })]);
  ctx.el.innerHTML = `${pageHead('Staff attendance', fdate(date), `<a class="btn sm" href="${esc(ctx.href('/staff-attendance', { view: 'month' }))}">Monthly sheet</a><a class="btn sm" href="${esc(ctx.href('/ratios', { date }))}">Ratios</a>`)}
    <div class="row" style="margin-bottom:12px"><input type="date" data-filter="date" value="${esc(date)}" aria-label="Date"></div>
    ${day.working ? `<ul class="list card-list">${day.rows.map((r, i) => `<li><div class="row between"><div><div class="item-title">${esc(r.name)}</div>
      <small>${esc(r.role)}${r.self ? ' &middot; checked in themself' : ''}${r.fromLeave ? ' &middot; from approved leave' : ''}${r.note ? ` &middot; ${esc(r.note)}` : ''}</small></div>
      <div class="row" style="gap:6px">${badge(`${r.statusLabel}${r.time ? ` ${r.time}` : ''}`, r.status ? KIND[r.status] : 'mute')}<button class="btn sm" data-mark="${esc(i)}" aria-label="${esc(`${r.status && !r.fromLeave ? 'Correct' : 'Mark'} ${r.name}`)}">${r.status && !r.fromLeave ? 'Correct' : 'Mark'}</button></div></div></li>`).join('')}</ul>`
    : empty('Not a working day', '')}
    <h2 style="margin-top:20px">Cover</h2>
    ${needed.length ? `<ul class="list card-list">${needed.map((n, i) => `<li><div class="row between"><div><div class="item-title">${esc(n.programName)}</div>
      <small>${esc(n.staffName)} is ${n.status === 'onLeave' ? 'on leave' : 'absent'}${n.cover ? ` &middot; covered by ${esc(n.cover.coverName)}` : ''}</small></div>
      <button class="btn sm${n.cover ? '' : ' primary'}" data-cover="${esc(i)}" aria-label="${esc(`${n.cover ? 'Change' : 'Assign'} cover for ${n.programName}`)}">${n.cover ? 'Change' : 'Assign cover'}</button></div></li>`).join('')}</ul>`
    : empty('No teacher is away', '')}`;
  ctx.el.addEventListener('change', (e) => { if (e.target.dataset?.filter === 'date') ctx.setQuery({ date: e.target.value || undefined }); });
  ctx.el.addEventListener('click', async (e) => {
    const m = e.target.closest('[data-mark]')?.dataset.mark;
    if (m !== undefined && await markForm(ctx, day.rows[Number(m)], date)) { toast('Saved'); ctx.rerender(); }
    const c = e.target.closest('[data-cover]')?.dataset.cover;
    if (c !== undefined && await coverForm(ctx, needed[Number(c)], date)) { toast('Cover assigned'); ctx.rerender(); }
  });
}

async function monthly(ctx) {
  const month = ctx.query.month || todayISO().slice(0, 7);
  const sh = await ctx.api.staffAttendance.monthly({ month });
  ctx.el.innerHTML = `${pageHead('Staff attendance: monthly sheet', month, `${ctx.persona.role === 'admin' ? `<a class="btn sm ghost no-print" href="${esc(ctx.href('/staff-attendance'))}">&larr; Day</a>` : ''}<button class="btn sm no-print" data-act="print">Print</button>`)}
    <div class="row no-print" style="margin-bottom:12px"><input type="month" data-filter="month" value="${esc(month)}" aria-label="Month"></div>
    ${sh.rows.length ? sheetHtml(sh) : empty('No staff', '')}`;
  ctx.el.addEventListener('change', (e) => { if (e.target.dataset?.filter === 'month') ctx.setQuery({ month: e.target.value || undefined }); });
  ctx.el.addEventListener('click', (e) => { if (e.target.closest('[data-act="print"]')) window.print(); });
}

async function mine(ctx) {
  const month = ctx.query.month || todayISO().slice(0, 7);
  const [me, cover] = await Promise.all([ctx.api.staffAttendance.mine({ month }), ctx.persona.role === 'teacher' ? ctx.api.cover.list({}) : Promise.resolve([])]);
  const t = me.today;
  ctx.el.innerHTML = `${pageHead('My attendance', fdate(t.date), ctx.persona.role === 'accountant' ? `<a class="btn sm" href="${esc(ctx.href('/staff-attendance', { view: 'month' }))}">Monthly sheet (all staff)</a>` : '')}
    <div class="card stack"><div class="row between"><span>Today: ${badge(`${t.statusLabel}${t.time ? ` ${t.time}` : ''}`, t.status ? KIND[t.status] : 'mute')}</span>
      ${t.canCheckIn ? '<span class="row" style="gap:6px"><button class="btn primary sm" data-in="present">I am here</button><button class="btn sm" data-in="late">I am late</button></span>' : ''}</div></div>
    ${cover.length ? `<h2 style="margin-top:20px">Cover</h2><ul class="list card-list">${cover.map((c) => `<li>${esc(fdate(c.date))}: ${c.coverStaffId === ctx.persona.staffId
      ? `you cover ${esc(c.programName)}${c.absentName ? ` for ${esc(c.absentName)}` : ''}` : `${esc(c.coverName)} covers ${esc(c.programName)}`}${c.note ? ` &middot; <small>${esc(c.note)}</small>` : ''}</li>`).join('')}</ul>` : ''}
    <h2 style="margin-top:20px">${esc(month)}</h2>
    <div class="row" style="margin-bottom:12px"><input type="month" data-filter="month" value="${esc(month)}" aria-label="Month"></div>
    ${me.sheet.row ? sheetHtml({ ...me.sheet, rows: [me.sheet.row] }) : empty('Nothing yet', '')}
    ${me.sheet.row ? `<ul class="list">${me.sheet.row.days.filter((d) => d.status).map((d) => `<li>${esc(fdate(d.date))}: ${esc(COLS.find(([k]) => k === d.status)?.[1] ?? DASH)}${d.time ? ` ${esc(d.time)}` : ''}</li>`).join('')}</ul>` : ''}`;
  ctx.el.addEventListener('change', (e) => { if (e.target.dataset?.filter === 'month') ctx.setQuery({ month: e.target.value || undefined }); });
  ctx.el.addEventListener('click', async (e) => {
    const k = e.target.closest('[data-in]')?.dataset.in;
    if (k && (await attempt(() => ctx.api.staffAttendance.checkIn({ late: k === 'late' }), 'Checked in')).ok) ctx.rerender();
  });
}

export async function render(ctx) {
  if (ctx.query.view === 'month' && ['admin', 'accountant'].includes(ctx.persona.role)) return monthly(ctx);
  if (ctx.persona.role === 'admin' && ctx.query.view !== 'mine') return principal(ctx);
  return mine(ctx);
}
