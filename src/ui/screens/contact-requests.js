// Contact-detail requests (schema v10). A parent asks the school to change THEIR OWN phone, alternate phone or postal
// address (never the sign-in email, never a child's details); one request waits at a time. The principal sees each beside
// what the school has now and approves (the change goes through the same check as a correction by the office) or declines
// with a reason the family reads. Requests are deleted 90 days after the answer.
import { esc, badge, empty, pageHead, formModal, fdatetime, attempt, toast, DASH } from '../components.js';

const STATUS_BADGE = { open: ['Waiting for the school', 'warn'], approved: ['Changed', 'ok'], declined: ['Not changed', 'bad'] };
const TABS = [['open', 'Waiting'], ['approved', 'Approved'], ['declined', 'Declined']];
const LABEL = { phone: 'Phone', altPhone: 'Alternate phone', address: 'Postal address' };

const answerLine = (r) => (r.status === 'open' ? `<small>Sent ${fdatetime(r.filedAt)}</small>`
  : `<small>Sent ${fdatetime(r.filedAt)} &middot; answered ${fdatetime(r.decidedAt)}</small>${r.status === 'declined' && r.reason ? `<div class="banner warn" style="margin-top:6px">${esc(r.reason)}</div>` : ''}`);

async function parentView(ctx) {
  const { api } = ctx;
  const { current, requests } = await api.contacts.mine();
  const waiting = requests.some((r) => r.status === 'open');
  const cur = current || {};
  ctx.el.innerHTML = `${pageHead('My contact details', 'Ask the school to change your phone number, alternate phone or postal address.')}
    <div class="card stack">
      <h2 style="margin:0">What the school has now</h2>
      <div><small class="muted">Phone</small><div>${esc(cur.phone || DASH)}</div></div>
      <div><small class="muted">Alternate phone</small><div>${esc(cur.altPhone || DASH)}</div></div>
      <div><small class="muted">Postal address</small><div style="white-space:pre-wrap">${esc(cur.address || DASH)}</div></div>
      <p class="help" style="margin:0">Your sign-in email is changed by the school office, and your child's details by the school. Ask at the office for those.</p>
      ${waiting ? '<div class="banner info">Your request is waiting for the school. You can send another once it is answered.</div>' : '<div><button class="btn primary" id="cr-new">Ask for a change</button></div>'}
    </div>
    <h2 style="margin-top:18px">Your requests</h2>
    ${requests.length ? `<ul class="list card-list">${requests.map((r) => `<li><div class="stack">
      <div class="row between"><div class="item-title">${r.fields.map((f) => esc(f.label || LABEL[f.key] || f.key)).join(', ')}</div>${badge(...(STATUS_BADGE[r.status] || [r.status, 'mute']))}</div>
      ${r.fields.map((f) => `<small>${esc(f.label || LABEL[f.key] || f.key)}: <strong>${esc(f.value || DASH)}</strong></small>`).join('<br>')}
      ${answerLine(r)}</div></li>`).join('')}</ul>` : empty('No requests yet', 'Use "Ask for a change" when your phone or address changes.')}`;
  ctx.el.querySelector('#cr-new')?.addEventListener('click', async () => {
    const ok = await formModal({
      title: 'Ask for a change', submitLabel: 'Send to the school',
      fieldsHtml: `<p class="muted" style="margin-top:0">Fill in only what has changed. The principal checks it before it replaces what the school has.</p>
        <label class="field"><span class="lbl">New phone</span><input name="phone" type="tel" maxlength="20" autocomplete="tel"></label>
        <label class="field"><span class="lbl">New alternate phone</span><input name="altPhone" type="tel" maxlength="20"></label>
        <label class="field"><span class="lbl">New postal address</span><textarea name="address" maxlength="200"></textarea></label>`,
      onSubmit: async (v) => {
        const input = {};
        for (const k of ['phone', 'altPhone', 'address']) { const t = String(v[k] || '').trim(); if (t) input[k] = t; }
        if (!Object.keys(input).length) throw new Error('Write the new phone, alternate phone or address.');
        await api.contacts.request(input);
      },
    });
    if (ok) { toast('Sent to the school'); ctx.rerender(); }
  });
}

async function principalView(ctx) {
  const { api, query } = ctx;
  const status = TABS.some(([v]) => v === query.status) ? query.status : 'open';
  const all = await api.contacts.list();
  const rows = all.filter((r) => r.status === status);
  if (status === 'open') rows.reverse(); // oldest first: answered in the order they came in
  const count = (s) => all.filter((r) => r.status === s).length;
  ctx.el.innerHTML = `${pageHead('Contact-detail requests', 'Parents asking to change their own phone, alternate phone or postal address. Approving applies the change.')}
    <div class="seg" style="margin-bottom:12px">${TABS.map(([v, l]) => `<button data-status="${esc(v)}" aria-pressed="${status === v}">${esc(l)}${count(v) ? ` (${esc(count(v))})` : ''}</button>`).join('')}</div>
    ${rows.length ? `<ul class="list card-list">${rows.map((r) => `<li><div class="stack">
      <div class="row between"><div class="item-title">${esc(r.guardianName || DASH)}</div>${badge(...(STATUS_BADGE[r.status] || [r.status, 'mute']))}</div>
      <div class="tablewrap"><table><thead><tr><th scope="col">Detail</th><th scope="col">Now</th><th scope="col">Asked for</th></tr></thead><tbody>
        ${r.fields.map((f) => `<tr><th scope="row">${esc(f.label || LABEL[f.key] || f.key)}</th><td>${esc(f.current || DASH)}</td><td><strong>${esc(f.value || DASH)}</strong></td></tr>`).join('')}
      </tbody></table></div>
      ${answerLine(r)}
      ${r.status === 'open' ? `<div class="row"><button class="btn primary" data-act="approve" data-id="${esc(r.id)}" aria-label="${esc(`Approve and change for ${r.guardianName || 'this family'}`)}">Approve and change</button><button class="btn" data-act="decline" data-id="${esc(r.id)}" aria-label="${esc(`Decline the request from ${r.guardianName || 'this family'}`)}">Decline</button></div>` : ''}
    </div></li>`).join('')}</ul>` : empty(status === 'open' ? 'Nothing waiting' : 'None yet', status === 'open' ? 'No family has asked for a change.' : '')}`;
  ctx.el.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => ctx.setQuery({ status: b.dataset.status })));
  ctx.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act="approve"], [data-act="decline"]');
    const r = b && all.find((x) => x.id === b.dataset.id);
    if (!r) return;
    if (b.dataset.act === 'approve') {
      if ((await attempt(() => api.contacts.approve(r.id), 'Changed')).ok) ctx.rerender();
      return;
    }
    const ok = await formModal({
      title: 'Decline this request', submitLabel: 'Decline',
      fieldsHtml: `<p style="margin-top:0">${esc(r.guardianName || 'The family')} sees your reason, so say what they should do.</p>
        <label class="field"><span class="lbl">Reason (required)</span><textarea name="reason" required maxlength="200"></textarea></label>`,
      onSubmit: async (v) => {
        const reason = String(v.reason || '').trim();
        if (!reason) throw new Error('Give the reason the family will see.');
        await api.contacts.decline(r.id, reason);
      },
    });
    if (ok) { toast('Declined'); ctx.rerender(); }
  });
}

export async function render(ctx) {
  if (ctx.persona.role === 'parent') await parentView(ctx); else await principalView(ctx);
}
