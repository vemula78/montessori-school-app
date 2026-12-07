// Inventory (Phase 4): Montessori materials, consumable supplies and furniture, by programme or for the whole school, with
// the low-stock list (quantity at or below the reorder level) and the materials needing repair. The principal keeps the
// items; a teacher records stock in/out and condition checks for their programmes' items and the whole school's; the
// accountant reads. No prices in this phase. The rules live in the domain; every value is escaped.
import { esc, empty, pageHead, fdate, badge, options, formModal, confirmDialog, attempt, toast, DASH } from '../components.js';

const FILTERS = [['all', 'All items'], ['low', 'Low on stock'], ['repair', 'Needs repair']];
const field = (label, inner, help = '') => `<label class="field"><span class="lbl">${esc(label)}</span>${inner}${help ? `<span class="help">${esc(help)}</span>` : ''}</label>`;

function itemBadges(i) {
  return [i.lowStock ? badge('Low on stock', 'bad') : '', i.needsRepair ? badge(i.conditionLabel || 'Needs repair', 'warn') : '',
    !i.needsRepair && i.conditionLabel ? badge(i.conditionLabel, i.condition === 'good' ? 'ok' : 'mute') : ''].join('');
}

async function itemForm(ctx, row = null) {
  const [programs, kinds, conditions] = await Promise.all([ctx.api.people.programs(), ctx.api.inventory.kinds(), ctx.api.inventory.conditions()]);
  return formModal({
    title: row ? `Edit ${row.name}` : 'Add an item', submitLabel: row ? 'Save' : 'Add',
    fieldsHtml: `<div class="grid cols-2">${field('Name', `<input name="name" maxlength="80" required value="${esc(row?.name ?? '')}">`)}
      ${field('Kind', `<select name="kind" required>${options(kinds.map((k) => ({ value: k.key, label: k.label })), row?.kind, { blank: 'Choose...' })}</select>`)}
      ${field('Programme', `<select name="programId">${options(programs.map((p) => ({ value: p.id, label: p.name })), row?.programId ?? '', { blank: 'Whole school' })}</select>`)}
      ${row ? field('Quantity', `<input value="${esc(row.quantity)} ${esc(row.unit)}" disabled>`, 'Changes only by recording stock in or out.') : field('Quantity', '<input type="number" name="quantity" min="0" step="1" value="0" required>')}
      ${field('Unit', `<input name="unit" maxlength="20" required value="${esc(row?.unit ?? '')}" placeholder="set, box, sheets...">`)}
      ${field('Reorder level (supplies)', `<input type="number" name="reorderLevel" min="0" step="1" value="${esc(row?.reorderLevel ?? '')}">`, 'Listed as low on stock at or below this.')}
      ${field('Condition (materials)', `<select name="condition">${options(conditions.map((c) => ({ value: c.key, label: c.label })), row?.condition ?? 'good')}</select>`)}
      ${field('Where it is kept', `<input name="location" maxlength="80" value="${esc(row?.location ?? '')}">`)}</div>
      ${field('Note', `<input name="note" maxlength="200" value="${esc(row?.note ?? '')}">`)}`,
    onSubmit: (v) => ctx.api.inventory.saveItem({ ...(row ? { id: row.id } : { quantity: Number(v.quantity) }), name: v.name, kind: v.kind, programId: v.programId || null,
      unit: v.unit, reorderLevel: v.reorderLevel === '' ? null : Number(v.reorderLevel), condition: v.kind === 'material' ? v.condition : null, location: v.location || '', note: v.note || '' }),
  });
}

async function movementForm(ctx, item) {
  const conditions = await ctx.api.inventory.conditions();
  const material = item.kind === 'material';
  const reasons = [['in:purchase', 'Stock in: bought'], ['in:donation', 'Stock in: donated'], ['out:used', 'Stock out: used up'], ['out:damaged', 'Stock out: damaged'], ['out:lost', 'Stock out: lost'],
    ...(material ? [['check', 'Condition check']] : [])];
  return formModal({
    title: `Record for ${item.name}`, submitLabel: 'Record',
    fieldsHtml: `${field('What', `<select name="what">${options(reasons.map(([value, label]) => ({ value, label })), 'out:used')}</select>`)}
      <div class="grid cols-2">${field('Quantity', '<input type="number" name="quantity" min="1" step="1">', `Now ${item.quantity} ${item.unit}.`)}
      ${material ? field('Condition (for a check)', `<select name="condition">${options(conditions.map((c) => ({ value: c.key, label: c.label })), item.condition)}</select>`) : ''}
      ${field('Date', '<input type="date" name="date">', 'Leave blank for today.')}</div>
      ${field('Note', '<input name="note" maxlength="200">')}`,
    onSubmit: (v) => {
      const [kind, reason] = String(v.what).split(':');
      return ctx.api.inventory.record({ itemId: item.id, kind, ...(kind === 'check' ? { condition: v.condition } : { reason, quantity: Number(v.quantity) }), ...(v.date ? { date: v.date } : {}), note: v.note || '' });
    },
  });
}

async function detail(ctx) {
  const i = await ctx.api.inventory.item(ctx.query.id);
  const acts = [i.canRecord ? '<button class="btn sm primary" data-act="record">Record</button>' : '', i.canEdit ? '<button class="btn sm" data-act="edit">Edit</button><button class="btn sm danger" data-act="retire">Remove</button>' : ''].join('');
  ctx.el.innerHTML = `${pageHead(i.name, `${i.kindLabel} · ${i.programName}`, `<a class="btn sm ghost" href="${esc(ctx.href('/inventory'))}">&larr; Inventory</a>`)}
    <div class="card stack"><div class="row between"><div><strong>${esc(i.quantity)} ${esc(i.unit)}</strong>${i.reorderLevel != null ? ` <small>(reorder at ${esc(i.reorderLevel)})</small>` : ''} ${itemBadges(i)}</div><div class="row" style="gap:6px">${acts}</div></div>
      <small>${esc(i.location || DASH)}${i.note ? ` &middot; ${esc(i.note)}` : ''}</small></div>
    <h2 style="margin-top:18px">Stock and condition history</h2>
    ${i.movements.length ? `<ul class="list card-list">${i.movements.map((m) => `<li><div class="row between"><div><div class="item-title">${esc(m.label)}${m.kind === 'check' ? `: ${esc(m.conditionLabel)}` : ` ${m.kind === 'in' ? '+' : '−'}${esc(m.quantity)}`}</div>
      <small>${esc(fdate(m.date))} &middot; ${esc(m.byName)}${m.note ? ` &middot; ${esc(m.note)}` : ''}</small></div><small>${m.kind === 'check' ? '' : `${esc(m.before)} &rarr; ${esc(m.after)}`}</small></div></li>`).join('')}</ul>`
    : empty('No history yet', 'Stock in, stock out and condition checks are listed here.')}`;
  ctx.el.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'record' && await movementForm(ctx, i)) { toast('Recorded'); ctx.rerender(); }
    if (act === 'edit' && await itemForm(ctx, i)) { toast('Saved'); ctx.rerender(); }
    if (act === 'retire' && await confirmDialog('Remove this item', 'It leaves the lists; its history stays.', { okLabel: 'Remove', kind: 'danger' })
      && (await attempt(() => ctx.api.inventory.retire(i.id), 'Item removed')).ok) ctx.go('/inventory');
  });
}

async function list(ctx) {
  const filter = FILTERS.some(([k]) => k === ctx.query.filter) ? ctx.query.filter : 'all';
  const admin = ctx.persona.role === 'admin';
  const [res, programs] = await Promise.all([ctx.api.inventory.list({ filter, programId: ctx.query.program || undefined }), ctx.api.people.programs()]);
  const progOpts = [{ value: 'school', label: 'Whole school' }, ...programs.filter((p) => ctx.persona.role !== 'teacher' || (ctx.persona.programIds || []).includes(p.id)).map((p) => ({ value: p.id, label: p.name }))];
  ctx.el.innerHTML = `${pageHead('Inventory', 'Materials and supplies', admin ? '<button class="btn primary" data-act="add">Add an item</button>' : '')}
    <div class="seg" style="margin-bottom:12px">${FILTERS.map(([k, l]) => `<a href="${esc(ctx.href('/inventory', { filter: k, program: ctx.query.program }))}"${k === filter ? ' aria-current="page"' : ''}>${esc(l)} (${esc(res.counts[k])})</a>`).join('')}</div>
    <div class="row" style="margin-bottom:12px"><select data-filter="program" aria-label="Programme">${options(progOpts, ctx.query.program, { blank: 'Every programme' })}</select></div>
    ${res.rows.length ? `<ul class="list card-list">${res.rows.map((i) => `<li><a class="row between" href="${esc(ctx.href('/inventory', { id: i.id }))}" style="text-decoration:none;color:inherit"><div>
      <div class="item-title">${esc(i.name)}</div><small>${esc(i.kindLabel)} &middot; ${esc(i.programName)} &middot; ${esc(i.quantity)} ${esc(i.unit)}${i.location ? ` &middot; ${esc(i.location)}` : ''}</small></div>
      <div class="row" style="gap:6px">${itemBadges(i)}</div></a></li>`).join('')}</ul>`
    : empty(filter === 'low' ? 'Nothing low on stock' : filter === 'repair' ? 'Nothing needs repair' : 'No items yet', admin && filter === 'all' ? 'Use "Add an item" to start the list.' : '')}`;
  ctx.el.addEventListener('change', (e) => { if (e.target.dataset?.filter === 'program') ctx.setQuery({ program: e.target.value || undefined }); });
  ctx.el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="add"]') && await itemForm(ctx)) { toast('Item added'); ctx.rerender(); }
  });
}

export async function render(ctx) {
  if (ctx.query.id) {
    const r = await attempt(() => detail(ctx));
    if (!r.ok) ctx.el.innerHTML = empty('Item not found', 'It may belong to another class.');
    return;
  }
  return list(ctx);
}
