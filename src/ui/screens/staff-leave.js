// Staff leave (principal): requests waiting for a decision, everyone's requests, balances with corrections, leave types.
// The rules (who may approve, balances, what a cancel needs) live in src/domain/hr.js and are enforced by the commands.
import { esc, empty, pageHead, fdatetime, badge, banner, options, formModal, attempt, toast, fullName, DASH } from '../components.js';
import { statusChip, dayText, range } from './my-leave.js';

const TABS = [['waiting', 'Waiting'], ['all', 'All requests'], ['balances', 'Balances'], ['types', 'Leave types']];
const ROLE = { admin: 'Principal', teacher: 'Teacher', accountant: 'Accountant', driver: 'Driver' };
const num = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const field = (label, inner, help = '') => `<label class="field"><span class="lbl">${esc(label)}</span>${inner}${help ? `<span class="help">${esc(help)}</span>` : ''}</label>`;

export async function render(ctx) {
  const tab = TABS.some(([k]) => k === ctx.query.tab) ? ctx.query.tab : 'waiting';
  const pending = await ctx.api.hr.pendingCount();
  ctx.el.innerHTML = `${pageHead('Staff leave', 'Requests, balances and leave types')}
    <div class="seg" style="margin-bottom:14px">${TABS.map(([k, l]) => `<a href="${esc(ctx.href('/staff-leave', { tab: k }))}"${k === tab ? ' aria-current="page"' : ''}>${esc(l)}${k === 'waiting' && pending ? ` (${esc(pending)})` : ''}</a>`).join('')}</div>
    <div id="sl-body" class="stack"></div>`;
  const host = ctx.el.querySelector('#sl-body');
  await ({ waiting, all, balances, types }[tab])(ctx, host);
  host.addEventListener('click', (e) => onClick(ctx, e));
}

const handlers = {};
function onClick(ctx, e) {
  const b = e.target.closest('[data-act]');
  if (b && handlers[b.dataset.act]) handlers[b.dataset.act](ctx, b.dataset);
}
const done = async (ctx, fn, msg) => { if ((await attempt(fn, msg)).ok) ctx.rerender(); };

const person = (r) => `<div class="item-title">${esc(r.staffName)}</div>`;
function requestRow(r, { actions }) {
  return `<li><div class="row between"><div>${person(r)}<div>${esc(r.typeName)} &middot; ${esc(range(r))} &middot; ${esc(dayText(r.days))}</div>
    ${r.reason ? `<small>${esc(r.reason)}</small>` : ''}
    ${r.decisionNote ? `<div><small>Note: ${esc(r.decisionNote)}</small></div>` : ''}
    ${r.status === 'cancelled' && r.cancelReason ? `<div><small>Cancelled: ${esc(r.cancelReason)}</small></div>` : ''}
    <small class="muted">Asked on ${esc(fdatetime(r.appliedAt))}</small></div>
    <div class="row" style="flex-wrap:wrap;gap:6px">${statusChip(r.status)}${actions(r)}</div></div></li>`;
}

// ---------------------------------------------------------------- waiting
async function waiting(ctx, host) {
  const rows = await ctx.api.hr.requests({ status: 'pending' });
  const act = (r) => {
    if (!r.canApprove) return `<small class="muted">${esc(r.approveBlockedReason || 'You cannot approve this request.')}</small><button class="btn sm danger" data-act="reject" data-id="${esc(r.id)}" data-name="${esc(r.staffName)}">Reject</button>`;
    return `<button class="btn sm primary" data-act="approve" data-id="${esc(r.id)}">${r.selfApproval ? 'Approve (self-approved: you are the only principal)' : 'Approve'}</button>
      <button class="btn sm danger" data-act="reject" data-id="${esc(r.id)}" data-name="${esc(r.staffName)}">Reject</button>`;
  };
  host.innerHTML = rows.length ? `<ul class="list">${rows.map((r) => requestRow(r, { actions: act })).join('')}</ul>` : empty('Nothing waiting', 'No staff leave request needs a decision.');
}
handlers.approve = (ctx, { id }) => done(ctx, () => ctx.api.hr.decide(id, { decision: 'approve', note: '' }), 'Leave approved');
handlers.reject = async (ctx, { id, name }) => {
  const ok = await formModal({
    title: `Reject ${name}'s leave`, submitLabel: 'Reject',
    fieldsHtml: field('Reason (the person sees it)', '<input name="note" maxlength="200" autocomplete="off">'),
    onSubmit: (v) => ctx.api.hr.decide(id, { decision: 'reject', note: v.note }),
  });
  if (ok) { toast('Leave rejected'); ctx.rerender(); }
};

// ---------------------------------------------------------------- all requests
async function all(ctx, host) {
  const staffId = ctx.query.staff || '', month = /^\d{4}-\d{2}$/.test(ctx.query.month || '') ? ctx.query.month : '';
  const rows = await ctx.api.hr.requests({ staffId: staffId || undefined, month: month || undefined });
  const people = [...ctx.db.staff].sort((a, b) => fullName(a).localeCompare(fullName(b))).map((s) => ({ value: s.id, label: fullName(s) }));
  const act = (r) => (r.status === 'approved' ? `<button class="btn sm" data-act="cancel" data-id="${esc(r.id)}" data-name="${esc(r.staffName)}">Cancel</button>` : '');
  host.innerHTML = `<div class="row" style="flex-wrap:wrap;gap:10px;align-items:flex-end">
      ${field('Person', `<select id="sl-staff">${options(people, staffId, { blank: 'Everyone' })}</select>`)}
      ${field('Month', `<input type="month" id="sl-month" value="${esc(month)}">`)}</div>
    ${rows.length ? `<ul class="list">${rows.map((r) => requestRow(r, { actions: act })).join('')}</ul>` : empty('No requests found', 'Try another person or month.')}`;
  const go = () => ctx.setQuery({ tab: 'all', staff: host.querySelector('#sl-staff').value || undefined, month: host.querySelector('#sl-month').value || undefined });
  host.querySelector('#sl-staff').addEventListener('change', go);
  host.querySelector('#sl-month').addEventListener('change', go);
}
handlers.cancel = async (ctx, { id, name }) => {
  const ok = await formModal({
    title: `Cancel ${name}'s approved leave`, submitLabel: 'Cancel the leave',
    fieldsHtml: field('Reason (required; the person sees it)', '<input name="reason" maxlength="200" autocomplete="off">'),
    onSubmit: (v) => ctx.api.hr.cancel(id, { reason: v.reason }),
  });
  if (ok) { toast('Leave cancelled'); ctx.rerender(); }
};

// ---------------------------------------------------------------- balances
async function balances(ctx, host) {
  const [bal, types] = await Promise.all([ctx.api.hr.balances(), ctx.api.hr.types()]);
  host.dataset.year = bal.academicYearId;
  if (!types.length) { host.innerHTML = empty('No leave types yet', 'Add them on the Leave types tab.'); return; }
  const cell = (b) => (!b ? DASH : b.unlimited ? `${esc(num(b.approved))} taken` : `${esc(num(b.available))} left <small class="muted">of ${esc(num(b.allowance + b.adjustments))}</small>`);
  host.innerHTML = `<div class="row between"><span class="muted">${esc(ctx.db.academicYears.find((a) => a.id === bal.academicYearId)?.label || '')}</span><button class="btn primary" data-act="adjust" data-year="${esc(bal.academicYearId)}">Adjust balance</button></div>
    <div class="tablewrap"><table><thead><tr><th>Person</th><th>Role</th>${types.map((t) => `<th>${esc(t.code)}</th>`).join('')}<th></th></tr></thead><tbody>
      ${bal.staff.map((s) => `<tr><td>${esc(s.staffName)}</td><td>${esc(ROLE[s.role] || s.role)}</td>${types.map((t) => `<td class="nowrap">${cell(s.rows.find((b) => b.typeId === t.id))}</td>`).join('')}
        <td><button class="btn sm" data-act="adjust" data-year="${esc(bal.academicYearId)}" data-staff="${esc(s.staffId)}">Adjust</button></td></tr>`).join('')}
    </tbody></table></div>
    <small>${types.map((t) => `${esc(t.code)} = ${esc(t.name)}`).join('; ')}. Left = allowance + corrections - approved - waiting.</small>
    <h2 style="margin:12px 0 0">Corrections</h2><div id="sl-adj"></div>`;
  const adj = await ctx.api.hr.adjustments({ academicYearId: bal.academicYearId });
  const name = new Map(ctx.db.staff.map((s) => [s.id, fullName(s)]));
  const tname = new Map((await ctx.api.hr.types({ all: true })).map((t) => [t.id, t.name]));
  host.querySelector('#sl-adj').innerHTML = adj.length ? `<ul class="list">${adj.map((a) => `<li><div class="row between"><div><div class="item-title">${esc(name.get(a.staffId) || DASH)} &middot; ${esc(tname.get(a.typeId) || DASH)}</div><small>${esc(a.reason)}</small></div><strong>${a.days > 0 ? '+' : ''}${esc(num(a.days))} days</strong></div></li>`).join('')}</ul>` : '<p class="muted" style="margin:0">No corrections this year.</p>';
}
handlers.adjust = async (ctx, { staff, year }) => {
  const types = await ctx.api.hr.types();
  const people = [...ctx.db.staff].filter((s) => s.active !== false).sort((a, b) => fullName(a).localeCompare(fullName(b))).map((s) => ({ value: s.id, label: fullName(s) }));
  const ok = await formModal({
    title: 'Adjust a leave balance', submitLabel: 'Save',
    fieldsHtml: `${field('Person', `<select name="staffId" required>${options(people, staff, { blank: 'Choose a person...' })}</select>`)}
      ${field('Leave type', `<select name="typeId" required>${options(types.map((t) => ({ value: t.id, label: t.name })), types[0]?.id)}</select>`)}
      ${field('Days (+ adds, - takes away)', '<input name="days" inputmode="decimal" required placeholder="for example -2 or 1.5">', 'In steps of half a day.')}
      ${field('Reason', '<input name="reason" required maxlength="200">')}`,
    onSubmit: (v) => {
      const days = Number(String(v.days).trim());
      if (!String(v.days).trim() || !Number.isFinite(days)) throw new Error('Enter the number of days, for example 2 or -1.5.');
      return ctx.api.hr.adjustBalance({ staffId: v.staffId, typeId: v.typeId, academicYearId: year, days, reason: v.reason });
    },
  });
  if (ok) { toast('Balance adjusted'); ctx.rerender(); }
};

// ---------------------------------------------------------------- leave types
async function types(ctx, host) {
  const rows = await ctx.api.hr.types({ all: true });
  host.innerHTML = `<div class="row between"><span class="muted">${esc(rows.filter((t) => t.active).length)} in use</span><button class="btn primary" data-act="type-edit">Add a leave type</button></div>
    ${banner('info', 'A person’s balance is the days a year plus any corrections, less leave approved or waiting. A type with no limit never runs out.')}
    ${rows.length ? `<div class="tablewrap"><table><thead><tr><th>Name</th><th>Code</th><th class="r">Days a year</th><th>Half day</th><th>Status</th><th></th></tr></thead><tbody>
      ${rows.map((t) => `<tr><td>${esc(t.name)}</td><td>${esc(t.code)}</td><td class="r num">${t.daysPerYear == null ? 'No limit' : esc(num(t.daysPerYear))}</td><td>${t.halfDayAllowed ? 'Allowed' : 'No'}</td>
        <td>${t.active ? badge('In use', 'ok') : badge('Not in use', 'mute')}</td><td><button class="btn sm" data-act="type-edit" data-id="${esc(t.id)}">Edit</button></td></tr>`).join('')}
    </tbody></table></div>` : empty('No leave types yet', 'Add the kinds of leave your staff may take, with their days a year.')}`;
}
handlers['type-edit'] = async (ctx, { id }) => {
  const t = id ? (await ctx.api.hr.types({ all: true })).find((x) => x.id === id) : null;
  const ok = await formModal({
    title: t ? `Edit ${t.name}` : 'Add a leave type', submitLabel: t ? 'Save' : 'Add',
    fieldsHtml: `${field('Name', `<input name="name" required maxlength="60" value="${esc(t?.name ?? '')}">`)}
      ${field('Short code', `<input name="code" required maxlength="8" value="${esc(t?.code ?? '')}" placeholder="for example CL">`)}
      ${field('Days a year', `<input name="daysPerYear" inputmode="decimal" value="${esc(t?.daysPerYear ?? '')}">`, 'Leave blank for no limit. Half days count as 0.5.')}
      <label class="check"><input type="checkbox" name="halfDayAllowed" value="1"${t?.halfDayAllowed ? ' checked' : ''}> Half days allowed</label>
      <label class="check"><input type="checkbox" name="active" value="1"${!t || t.active ? ' checked' : ''}> In use (people can ask for it)</label>`,
    onSubmit: (v) => {
      const raw = String(v.daysPerYear ?? '').trim();
      const days = raw === '' ? null : Number(raw);
      if (days !== null && !Number.isFinite(days)) throw new Error('Days a year must be a number, or blank for no limit.');
      return ctx.api.hr.saveType({ ...(t ? { id: t.id } : {}), name: v.name, code: v.code, daysPerYear: days, halfDayAllowed: v.halfDayAllowed === '1', active: v.active === '1' });
    },
  });
  if (ok) { toast(t ? 'Saved' : 'Leave type added'); ctx.rerender(); }
};
