// Staff documents: the principal's list of certificates and licences with their expiry dates (first aid, police
// verification, driving licence...), and every other staff member's read-only view of their own. Only the last 4
// characters of a reference number are ever kept (the api cuts it before anything is sent); there are no files here.
// The rules (who may see what, the 30-day window, the missing driving licence) live in the domain and the commands.
import { esc, empty, pageHead, fdate, badge, banner, options, formModal, confirmDialog, attempt, toast } from '../components.js';

const FILTERS = [['all', 'All'], ['expiring', 'Expiring in 30 days'], ['expired', 'Expired'], ['missing', 'Missing']];
const ROLE = { admin: 'Principal', teacher: 'Teacher', accountant: 'Accountant', driver: 'Driver' };
const field = (label, inner, help = '') => `<label class="field"><span class="lbl">${esc(label)}</span>${inner}${help ? `<span class="help">${esc(help)}</span>` : ''}</label>`;
const days = (n) => `${n} day${n === 1 ? '' : 's'}`;

function stateBadge(r) {
  if (r.state === 'expired') return badge(r.daysLeft == null ? 'Expired' : `Expired ${days(Math.abs(r.daysLeft))} ago`, 'bad');
  if (r.state === 'expiring') return badge(r.daysLeft === 0 ? 'Expires today' : `Expires in ${days(r.daysLeft)}`, 'warn');
  if (r.state === 'noExpiry') return badge('No expiry date', 'mute');
  return badge('Valid', 'ok');
}

/** One document; `actions` is '' on the read-only view. `who` adds the staff member's name and role (the principal's list). */
function docRow(r, { who, actions }) {
  return `<li><div class="row between"><div>
      <div class="item-title">${who ? `${esc(r.staffName)} <small>${esc(ROLE[r.staffRole] || r.staffRole || '')}</small> &middot; ` : ''}${esc(r.typeLabel)}</div>
      <small>${r.refLast4 ? `Number ends in &bull;&bull;&bull;&bull;${esc(r.refLast4)} &middot; ` : ''}Issued ${esc(fdate(r.issuedOn))} &middot; Expires ${esc(fdate(r.expiresOn))}</small>
      ${r.note ? `<div><small>${esc(r.note)}</small></div>` : ''}</div>
    <div class="row" style="flex-wrap:wrap;gap:6px">${stateBadge(r)}${actions ? actions(r) : ''}</div></div></li>`;
}

async function mine(ctx) {
  const { rows } = await ctx.api.staffDocs.mine();
  ctx.el.innerHTML = `${pageHead('My documents', 'Your certificates and licences on the school’s record')}
    ${banner('info', 'The principal keeps this list. Tell the principal when a document is renewed or something here is wrong.')}
    ${rows.length ? `<ul class="list card-list">${rows.map((r) => docRow(r, { who: false })).join('')}</ul>` : empty('No documents on record', 'The principal has not added any document for you yet.')}`;
}

async function editForm(ctx, { row = null, staffId = '', type = '' } = {}) {
  const [people, types] = await Promise.all([ctx.api.staffDocs.staffChoices(), ctx.api.staffDocs.types()]);
  return formModal({
    title: row ? `Edit ${row.typeLabel}: ${row.staffName}` : 'Add a staff document', submitLabel: row ? 'Save' : 'Add',
    fieldsHtml: `${field('Staff member', `<select name="staffId" required>${options(people.map((p) => ({ value: p.id, label: `${p.name} (${ROLE[p.role] || p.role})` })), row?.staffId || staffId, { blank: 'Choose a person...' })}</select>`)}
      ${field('Type of document', `<select name="type" required>${options(types.map((t) => ({ value: t.key, label: t.label })), row?.type || type, { blank: 'Choose a type...' })}</select>`)}
      ${field('Reference number', '<input name="reference" maxlength="40" autocomplete="off">', row?.refLast4 ? `Only the last 4 characters are kept. Leave blank to keep the number ending in ${row.refLast4}.` : 'Only the last 4 characters are kept.')}
      <div class="grid cols-2">${field('Issued on', `<input type="date" name="issuedOn" value="${esc(row?.issuedOn ?? '')}">`)}
      ${field('Expires on', `<input type="date" name="expiresOn" value="${esc(row?.expiresOn ?? '')}">`, 'Leave blank when it does not expire.')}</div>
      ${field('Note', `<input name="note" maxlength="200" value="${esc(row?.note ?? '')}">`)}`,
    onSubmit: (v) => {
      if (!v.staffId) throw new Error('Choose the staff member.');
      if (!v.type) throw new Error('Choose the type of document.');
      const reference = String(v.reference || '').trim();
      return ctx.api.staffDocs.save({ ...(row ? { id: row.id } : {}), staffId: v.staffId, type: v.type, ...(reference ? { reference } : {}),
        issuedOn: v.issuedOn || null, expiresOn: v.expiresOn || null, note: String(v.note || '').trim() });
    },
  });
}

async function principal(ctx) {
  const filter = FILTERS.some(([k]) => k === ctx.query.filter) ? ctx.query.filter : 'all';
  const res = await ctx.api.staffDocs.list({ filter });
  const acts = (r) => `<button class="btn sm" data-act="edit" data-id="${esc(r.id)}">Edit</button><button class="btn sm danger" data-act="remove" data-id="${esc(r.id)}">Remove</button>`;
  const missing = (res.missing || []).map((m) => `<li><div class="row between"><div><div class="item-title">${esc(m.staffName)} <small>${esc(ROLE[m.staffRole] || m.staffRole || '')}</small></div>
      <small>No valid ${esc(String(m.typeLabel).toLowerCase())} on record</small></div>
    <div class="row">${badge('Missing', 'bad')}<button class="btn sm" data-act="add" data-staff="${esc(m.staffId)}" data-type="${esc(m.typeKey)}">Add it</button></div></div></li>`);
  let body;
  if (filter === 'missing') body = missing.length ? `<ul class="list card-list">${missing.join('')}</ul>` : empty('Nothing missing', 'Every driver has a valid driving licence on record.');
  else body = res.rows.length ? `<ul class="list card-list">${res.rows.map((r) => docRow(r, { who: true, actions: acts })).join('')}</ul>`
    : filter === 'all' ? empty('No staff documents yet', 'Use "Add a document" to record the first one.') : empty('None', filter === 'expired' ? 'No document on record has expired.' : 'No document expires within 30 days.');
  ctx.el.innerHTML = `${pageHead('Staff documents', 'Certificates and licences, with their expiry dates', '<button class="btn primary" data-act="add">Add a document</button>')}
    <div class="seg" style="margin-bottom:14px">${FILTERS.map(([k, l]) => `<a href="${esc(ctx.href('/staff-documents', { filter: k }))}"${k === filter ? ' aria-current="page"' : ''}>${esc(l)} (${esc(res.counts?.[k] ?? 0)})</a>`).join('')}</div>
    ${body}`;
  ctx.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const { act, id, staff, type } = b.dataset;
    if (act === 'add' && await editForm(ctx, { staffId: staff, type })) { toast('Document added'); ctx.rerender(); }
    if (act === 'edit') {
      const row = res.rows.find((r) => r.id === id);
      if (row && await editForm(ctx, { row })) { toast('Saved'); ctx.rerender(); }
    }
    if (act === 'remove' && await confirmDialog('Remove this document', 'It leaves the list and its reminders stop. The record that it was kept stays in the audit log.', { okLabel: 'Remove', kind: 'danger' })
      && (await attempt(() => ctx.api.staffDocs.remove(id), 'Document removed')).ok) ctx.rerender();
  });
}

export async function render(ctx) {
  if (ctx.persona.role === 'admin') await principal(ctx); else await mine(ctx);
}
