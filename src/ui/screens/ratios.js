// Staff-to-child ratio per programme for today (Phase 7B, principal only). Children from the register (present or late
// count; children not yet marked are shown separately, never guessed as present), adults from the staff attendance (a
// teacher on approved leave or absent is not counted, an unmarked one is shown as "not marked"; a cover teacher the
// principal has named counts in the room they cover). The owner has set no target, so the page shows numbers, not a verdict.
import { todayISO } from '../../domain/dates.js';
import { esc, empty, pageHead, fdate, badge, ratioText } from '../components.js';

const KIND = { present: 'ok', halfDay: 'warn', late: 'warn', absent: 'bad', onLeave: 'mute' };

export async function render(ctx) {
  const date = ctx.query.date || todayISO();
  const { rows } = await ctx.api.ratios.today({ date });
  ctx.el.innerHTML = `${pageHead('Staff-to-child ratio', fdate(date), `<a class="btn sm" href="${esc(ctx.href('/staff-attendance'))}">Staff attendance</a>`)}
    <div class="row" style="margin-bottom:12px"><label class="lbl" for="r-date">Date</label><input type="date" id="r-date" data-filter="date" value="${esc(date)}" style="width:auto"></div>
    ${rows.length ? `<div class="stack">${rows.map((r) => `<section class="card stack" aria-labelledby="r-${esc(r.programId)}">
      <div class="row between"><h2 id="r-${esc(r.programId)}" style="margin:0">${esc(r.name)}</h2>${r.working ? `<strong>${esc(ratioText(r))}</strong>` : badge('No school this day', 'mute')}</div>
      ${r.working ? `<div><small>Children: ${esc(r.present)} present, ${esc(r.late)} late, ${esc(r.absent)} absent, ${esc(r.leave)} on leave, ${esc(r.unmarked)} not marked (${esc(r.enrolled)} enrolled)</small></div>
      ${r.unmarked ? `<div><small>${esc(r.unmarked)} ${r.unmarked === 1 ? 'child is' : 'children are'} not marked yet and ${r.unmarked === 1 ? 'is' : 'are'} not counted as present.</small></div>` : ''}
      <ul class="list">${r.staff.map((s) => `<li><div class="row between"><span>${esc(s.name)}${s.viaCover ? ' <small>(cover)</small>' : ''}</span>
        ${badge(s.statusLabel, s.status ? KIND[s.status] : 'mute')}</div></li>`).join('') || '<li><small>No teacher is assigned to this programme.</small></li>'}</ul>
      ${r.halfDay ? `<small>${esc(r.halfDay)} on a half day, counted as present.</small>` : ''}` : ''}</section>`).join('')}</div>` : empty('No programmes', '')}`;
  ctx.el.addEventListener('change', (e) => { if (e.target.dataset?.filter === 'date') ctx.setQuery({ date: e.target.value || undefined }); });
}
