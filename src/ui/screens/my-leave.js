// My leave (every staff role): balances per leave type, apply for leave, my requests with their status.
// The rules (balance, weekly offs, holidays, who may cancel) live in src/domain/hr.js; this screen only shows them.
import { todayISO } from '../../domain/dates.js';
import { esc, empty, pageHead, fdate, fdatetime, badge, options, formModal, confirmDialog, attempt, toast } from '../components.js';

export const STATUS = { pending: ['Waiting', 'warn'], approved: ['Approved', 'ok'], rejected: ['Not approved', 'bad'], cancelled: ['Cancelled', 'mute'] };
export const statusChip = (s) => badge((STATUS[s] || [s, 'mute'])[0], (STATUS[s] || [s, 'mute'])[1]);
const num = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
export const dayText = (n) => `${num(n)} day${n === 1 ? '' : 's'}`;
export const range = (r) => `${fdate(r.fromDate)}${r.toDate !== r.fromDate ? ` to ${fdate(r.toDate)}` : ''}${r.halfDay ? ' (half day)' : ''}`;

function balancesHtml(rows) {
  return `<div class="grid cols-3">${rows.map((b) => `<div class="card stack" style="gap:4px"><div class="item-title">${esc(b.name)}</div>
    <div class="num" style="font-size:1.5rem;font-weight:800">${b.unlimited ? 'No limit' : `${esc(num(b.available))} <small class="muted" style="font-size:.85rem;font-weight:600">of ${esc(num(b.allowance + b.adjustments))} left</small>`}</div>
    <small>${esc(num(b.approved))} taken &middot; ${esc(num(b.pending))} waiting for approval</small></div>`).join('')}</div>`;
}

function requestsHtml(rows, today) {
  if (!rows.length) return '<p class="muted" style="margin:0">You have not asked for any leave yet.</p>';
  return `<ul class="list">${rows.map((r) => {
    const canCancel = r.status === 'pending' || (r.status === 'approved' && r.fromDate > today);
    return `<li><div class="row between"><div><div class="item-title">${esc(r.typeName)} &middot; ${esc(range(r))}</div>
      <small>${esc(dayText(r.days))}${r.reason ? ` &middot; ${esc(r.reason)}` : ''}</small>
      ${r.decisionNote ? `<div><small>Principal's note: ${esc(r.decisionNote)}</small></div>` : ''}
      ${r.status === 'cancelled' && r.cancelReason ? `<div><small>Cancelled: ${esc(r.cancelReason)}</small></div>` : ''}
      <small class="muted">Asked on ${esc(fdatetime(r.appliedAt))}${r.selfApproved ? ' &middot; approved by you (the only principal)' : ''}</small></div>
      <div class="row">${statusChip(r.status)}${canCancel ? `<button class="btn sm" data-cancel="${esc(r.id)}">Cancel</button>` : ''}</div></div></li>`;
  }).join('')}</ul>`;
}

/** The accountant's payroll view: approved leave of all staff, dates and type only. */
function approvedHtml(rows) {
  if (!rows.length) return '<p class="muted" style="margin:0">No approved leave this month.</p>';
  return `<div class="tablewrap"><table><thead><tr><th>Staff member</th><th>Leave</th><th>Dates</th><th class="num">Days</th></tr></thead><tbody>${rows.map((r) => `<tr>
    <td>${esc(r.staffName)}</td><td>${esc(r.typeName)}</td><td>${esc(range(r))}</td><td class="num">${esc(num(r.days))}</td></tr>`).join('')}</tbody></table></div>`;
}

async function applyForm(ctx, types) {
  const first = types[0];
  return formModal({
    title: 'Ask for leave', submitLabel: 'Send for approval',
    fieldsHtml: `<label class="field"><span class="lbl">Type of leave</span><select name="typeId" required>${options(types.map((t) => ({ value: t.id, label: t.name })), first.id)}</select></label>
      <div class="grid cols-2"><label class="field"><span class="lbl">First day</span><input type="date" name="fromDate" required value="${esc(todayISO())}"></label>
      <label class="field"><span class="lbl">Last day</span><input type="date" name="toDate" required value="${esc(todayISO())}"></label></div>
      <label class="check"><input type="checkbox" name="halfDay" value="1" disabled> Half day</label>
      <label class="field"><span class="lbl">Reason</span><input name="reason" required maxlength="200"></label>
      <div class="help" data-count aria-live="polite"></div>`,
    onOpen: (d, form) => {
      const q = (n) => form.querySelector(`[name=${n}]`);
      const refresh = async () => {
        const t = types.find((x) => x.id === q('typeId').value);
        const half = q('halfDay');
        half.disabled = !(t?.halfDayAllowed && q('fromDate').value && q('fromDate').value === q('toDate').value);
        if (half.disabled) half.checked = false;
        let n = 0;
        try { n = await ctx.api.hr.countDays({ fromDate: q('fromDate').value, toDate: q('toDate').value, halfDay: half.checked }); } catch { /* shown as 0 */ }
        form.querySelector('[data-count]').textContent = n ? `${dayText(n)} of leave; weekly offs and holidays are not counted.` : 'No working days in these dates.';
      };
      form.addEventListener('change', refresh);
      refresh();
    },
    onSubmit: (v) => ctx.api.hr.apply({ typeId: v.typeId, fromDate: v.fromDate, toDate: v.toDate, halfDay: v.halfDay === '1', reason: v.reason }),
  });
}

export async function render(ctx) {
  const { api } = ctx;
  const today = todayISO();
  const [types, bal, mine] = await Promise.all([api.hr.types(), api.hr.myBalances(), api.hr.myRequests()]);
  const month = today.slice(0, 7);
  const approved = ctx.persona.role === 'accountant' ? await api.hr.approvedLeave({ month }) : null;
  if (!types.length) { ctx.el.innerHTML = `${pageHead('My leave')}${empty('The principal has not set up leave types yet', 'Once they do, your balance and the form to ask for leave appear here.')}`; return; }
  const rows = bal.rows.filter((b) => b.active || b.approved || b.pending);
  ctx.el.innerHTML = `${pageHead('My leave', 'Your balance, and the leave you have asked for', '<button class="btn primary" id="ml-apply">Ask for leave</button>')}
    <div class="stack">${balancesHtml(rows)}
      <div class="card stack"><h2 style="margin:0">My requests</h2>${requestsHtml(mine, today)}</div>
      ${approved ? `<div class="card stack"><h2 style="margin:0">Approved staff leave this month</h2><small>For payroll: dates and type of leave only.</small>${approvedHtml(approved)}</div>` : ''}</div>`;
  ctx.el.querySelector('#ml-apply').addEventListener('click', async () => { if (await applyForm(ctx, types)) { toast('Sent to the principal'); ctx.rerender(); } });
  ctx.el.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-cancel]');
    if (c && await confirmDialog('Cancel this leave', 'The principal will see that you cancelled it.', { okLabel: 'Cancel the leave', kind: 'danger' })
      && (await attempt(() => api.hr.cancel(c.dataset.cancel, { reason: '' }), 'Leave cancelled')).ok) ctx.rerender();
  });
}
