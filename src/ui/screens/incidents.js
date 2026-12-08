// Incident and accident reports (Phase 5). Staff (a teacher: the children of their programmes; the principal: all)
// record a report about ONE child; the form warns never to name another child. The principal reviews it, which shares it
// with the child's parents (a report with an injury is shared at once). A parent reads their own child's shared reports
// and acknowledges each ("I have read this", optional comment). The rules live in the domain; every value is escaped.
import { todayISO } from '../../domain/dates.js';
import { esc, empty, pageHead, fdate, fdatetime, badge, options, formModal, attempt, toast, banner, DASH } from '../components.js';

const field = (label, inner, help = '') => `<label class="field"><span class="lbl">${esc(label)}</span>${inner}${help ? `<span class="help">${esc(help)}</span>` : ''}</label>`;
const STATE = { unreviewed: ['Not yet reviewed', 'warn'], shared: ['Shared, not acknowledged', 'mute'], acknowledged: ['Acknowledged', 'ok'] };
// the 24-hour flag is for the office; a parent sees a plain "please read" on their own unacknowledged report
const stateBadge = (r, parent) => (parent
  ? (r.state === 'acknowledged' ? badge('Acknowledged', 'ok') : badge('Please read', 'warn'))
  : badge(r.overdue ? 'Not acknowledged after 24 hours' : STATE[r.state][0], r.overdue ? 'bad' : STATE[r.state][1]));

async function recordForm(ctx) {
  const [kids, kinds, injuries, staff, warning] = await Promise.all([ctx.api.people.students(), ctx.api.incidents.kinds(), ctx.api.incidents.injuries(),
    ctx.api.incidents.staffChoices(), ctx.api.incidents.otherChildWarning()]);
  const active = kids.filter((k) => k.status === 'active');
  const staffOpts = staff.map((s) => ({ value: s.id, label: s.name }));
  return formModal({
    title: 'Record an incident or accident', submitLabel: 'Record',
    fieldsHtml: `${banner('warn', esc(warning))}
      <div class="grid cols-2">${field('Child', `<select name="studentId" required>${options(active.map((k) => ({ value: k.id, label: `${k.name} (${k.programName})` })), ctx.query.student, { blank: 'Choose...' })}</select>`)}
      ${field('Kind', `<select name="kind" required>${options(kinds.map((k) => ({ value: k.key, label: k.label })), 'accident')}</select>`)}
      ${field('Date', `<input type="date" name="date" required value="${esc(todayISO())}">`)}
      ${field('Time', '<input type="time" name="time" required>')}
      ${field('Where', '<input name="where" maxlength="120" required placeholder="Garden, classroom...">')}
      ${field('Injury', `<select name="injury" required>${options(injuries.map((k) => ({ value: k.key, label: k.label })), 'none')}</select>`, 'With an injury the parents can read the report at once.')}</div>
      ${field('What happened', '<textarea name="what" rows="4" maxlength="1000" required></textarea>', 'About this child only. Say "another child", never a name.')}
      <div class="grid cols-2">${field('First aid given', '<input name="firstAid" maxlength="300">')}
      ${field('First aid given by', `<select name="firstAidBy">${options(staffOpts, '', { blank: 'Nobody' })}</select>`)}</div>
      ${field('Staff who saw it', `<select name="witnessIds" multiple size="4">${options(staffOpts, '')}</select>`)}
      <div class="grid cols-2"><label class="field"><span class="lbl">Parent phoned</span><span><input type="checkbox" name="parentPhoned"> Yes</span></label>
      ${field('Phoned at', '<input type="time" name="phonedAt">')}</div>
      ${field('Follow-up', '<input name="followUp" maxlength="300">')}`,
    onSubmit: (v) => ctx.api.incidents.record({ studentId: v.studentId, kind: v.kind, date: v.date, time: v.time, where: v.where, what: v.what, injury: v.injury,
      firstAid: v.firstAid || '', firstAidBy: v.firstAidBy || null, witnessIds: [].concat(v.witnessIds || []), parentPhoned: v.parentPhoned === 'on',
      phonedAt: v.parentPhoned === 'on' ? v.phonedAt : null, followUp: v.followUp || '' }),
  });
}

function reportHtml(r, parent) {
  const line = (l, v) => (v ? `<div><small class="lbl">${esc(l)}</small><div>${esc(v)}</div></div>` : '');
  return `<div class="card stack"><div class="row between"><div><div class="item-title">${esc(r.kindLabel)}: ${esc(r.studentName)}</div>
      <small>${esc(fdate(r.date))}, ${esc(r.time)} &middot; ${esc(r.where)} &middot; ${esc(r.programName)}</small></div>
      <div class="row" style="gap:6px">${badge(r.injuryLabel, r.injury === 'none' ? 'mute' : 'warn')}${stateBadge(r, parent)}</div></div>
    ${line('What happened', r.what)}
    ${line('First aid', r.firstAid ? `${r.firstAid}${r.firstAidByName ? ` (by ${r.firstAidByName})` : ''}` : '')}
    ${line('Staff who saw it', (r.witnessNames || []).filter(Boolean).join(', '))}
    ${line('Parent phoned', r.parentPhoned ? `Yes, at ${r.phonedAt}` : '')}
    ${line('Follow-up', r.followUp)}
    <small>Recorded by ${esc(r.recordedByName || DASH)}, ${esc(fdatetime(r.recordedAt))}${r.reviewedAt ? ` &middot; reviewed by ${esc(r.reviewedByName || DASH)}, ${esc(fdatetime(r.reviewedAt))}` : ''}
      ${r.ackAt ? ` &middot; acknowledged by ${esc(r.ackByName || 'a parent')}, ${esc(fdatetime(r.ackAt))}${r.ackComment ? `: "${esc(r.ackComment)}"` : ''}` : ''}</small>
    <div class="row">${r.canReview ? `<button class="btn sm primary" data-review="${esc(r.id)}" aria-label="${esc(`Reviewed: share the report about ${r.studentName} with the parents`)}">Reviewed: share with the parents</button>` : ''}
      ${r.canAck ? `<button class="btn sm primary" data-ack="${esc(r.id)}" aria-label="${esc(`I have read this report about ${r.studentName}`)}">I have read this</button>` : ''}</div></div>`;
}

export async function render(ctx) {
  const parent = ctx.persona.role === 'parent';
  const rows = await ctx.api.incidents.list({ studentId: ctx.query.student || undefined, state: ctx.query.state || undefined });
  const shown = ctx.query.id ? rows.filter((r) => r.id === ctx.query.id) : rows;
  ctx.el.innerHTML = `${pageHead('Incidents and accidents', parent ? 'Reports about your children' : 'Reports about one child each',
    parent ? '' : '<button class="btn primary" data-act="record">Record a report</button>')}
    ${parent ? '' : `<div class="seg" style="margin-bottom:12px">${[['', 'All'], ['unreviewed', 'Not yet reviewed'], ['shared', 'Not acknowledged'], ['acknowledged', 'Acknowledged']]
      .map(([k, l]) => `<a href="${esc(ctx.href('/incidents', { state: k || undefined }))}"${(ctx.query.state || '') === k ? ' aria-current="page"' : ''}>${esc(l)}</a>`).join('')}</div>`}
    <div class="stack">${shown.map((r) => reportHtml(r, parent)).join('') || empty(parent ? 'No reports' : 'No reports yet', parent ? 'A report about your child shows here once the school shares it.' : '')}</div>`;
  ctx.el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="record"]') && await recordForm(ctx)) { toast('Report recorded'); ctx.rerender(); }
    const rv = e.target.closest('[data-review]')?.dataset.review;
    if (rv && (await attempt(() => ctx.api.incidents.review(rv, {}), 'Reviewed and shared with the parents')).ok) ctx.rerender();
    const ack = e.target.closest('[data-ack]')?.dataset.ack;
    if (ack && await formModal({ title: 'I have read this report', submitLabel: 'Acknowledge',
      fieldsHtml: field('Comment (optional)', '<input name="comment" maxlength="300">'), onSubmit: (v) => ctx.api.incidents.acknowledge(ack, { comment: v.comment || '' }) })) {
      toast('Thank you'); ctx.rerender();
    }
  });
}
