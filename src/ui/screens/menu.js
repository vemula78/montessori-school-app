// Weekly menu (Phase 5). The principal sets a week (Monday to Saturday) for the whole school or one programme: three
// meals a day with allergen tags. Staff and parents read it; a parent sees this week's and next week's menu for their
// children's programmes. The principal and teachers see allergy warnings: children whose allergies (the health alerts)
// mention an allergen of that day's menu — a plain keyword match, so it is a prompt to check, not a guarantee.
import { todayISO, addDays } from '../../domain/dates.js';
import { esc, empty, pageHead, fdate, badge, options, formModal, toast } from '../components.js';

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const field = (label, inner) => `<label class="field"><span class="lbl">${esc(label)}</span>${inner}</label>`;

function weekTable(days, meals, allergens) {
  const tag = (a) => allergens.find((x) => x.key === a)?.label ?? a;
  const cell = (m) => (m ? `${esc(m.name)}${m.allergens.length ? `<br><small>${m.allergens.map((a) => badge(tag(a), 'warn')).join(' ')}</small>` : ''}` : '<small>—</small>');
  return `<table class="table"><thead><tr><th scope="col">Day</th>${meals.map((m) => `<th scope="col">${esc(m.label)}</th>`).join('')}</tr></thead><tbody>
    ${days.map((d, i) => `<tr><th scope="row">${esc(DAY[i])} ${esc(fdate(d.date))}</th>${meals.map((m) => `<td>${cell(d.meals?.[m.key])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

async function editForm(ctx, monday, programId) {
  const [meals, allergens, stored] = await Promise.all([ctx.api.menu.meals(), ctx.api.menu.allergens(), ctx.api.menu.stored({ weekStart: monday, programId })]);
  const dates = DAY.map((_, i) => addDays(monday, i));
  const name = (d, m) => `${d}|${m}`;
  return formModal({
    title: `Menu for the week of ${fdate(monday)}`, submitLabel: 'Save menu',
    fieldsHtml: dates.map((d, i) => `<fieldset class="card"><legend>${esc(DAY[i])} ${esc(fdate(d))}</legend>${meals.map((m) => {
      const it = stored?.days?.[d]?.[m.key];
      return `<div class="grid cols-2">${field(m.label, `<input name="${esc(name(d, m.key))}" maxlength="80" value="${esc(it?.name ?? '')}">`)}
        <div class="row" style="gap:8px;flex-wrap:wrap">${allergens.map((a) => `<label><input type="checkbox" name="${esc(name(d, m.key))}|a" value="${esc(a.key)}" aria-label="${esc(`${DAY[i]} ${m.label}: ${a.label}`)}"${it?.allergens.includes(a.key) ? ' checked' : ''}> ${esc(a.label)}</label>`).join('')}</div></div>`;
    }).join('')}</fieldset>`).join(''),
    onSubmit: (v) => {
      const days = {};
      for (const d of dates) for (const m of meals) {
        const n = String(v[name(d, m.key)] || '').trim();
        if (n) (days[d] ||= {})[m.key] = { name: n, allergens: [].concat(v[`${name(d, m.key)}|a`] || []) };
      }
      return ctx.api.menu.saveWeek({ weekStart: monday, programId: programId || null, days });
    },
  });
}

async function warningsHtml(ctx, date, programId) {
  const w = await ctx.api.menu.allergyWarnings({ date, programId: programId || undefined });
  if (!w.length) return '';
  return `<div class="banner warn"><strong>Allergy check for ${esc(fdate(date))}</strong> (the allergy note mentions an allergen on the menu; a keyword match, so check each one):
    <ul>${w.map((x) => `<li>${esc(x.name)} (${esc(x.programName)}): ${esc(x.allergenLabels.join(', '))} in ${esc(x.mealLabels.join(', '))} &middot; <small>${esc(x.allergies)}</small></li>`).join('')}</ul></div>`;
}

export async function render(ctx) {
  const [meals, allergens] = await Promise.all([ctx.api.menu.meals(), ctx.api.menu.allergens()]);
  const today = todayISO();
  if (ctx.persona.role === 'parent') {
    const progs = await ctx.api.menu.forParent();
    ctx.el.innerHTML = `${pageHead('Menu', 'This week and next')}
      ${progs.map((p) => `<h2>${esc(p.programName)} <small>(${esc(p.children.join(', '))})</small></h2>${p.weeks.map((w) => `<h3>Week of ${esc(fdate(w.weekStart))}</h3>
        ${w.days.some((d) => d.meals) ? weekTable(w.days, meals, allergens) : empty('No menu yet', '')}`).join('')}`).join('') || empty('No menu', '')}`;
    return;
  }
  const date = ctx.query.date || today;
  const programId = ctx.query.program || '';
  const programs = await ctx.api.people.programs();
  const week = await ctx.api.menu.week({ date, programId: programId || undefined });
  const staffWarn = ['admin', 'teacher'].includes(ctx.persona.role);
  ctx.el.innerHTML = `${pageHead('Menu', `Week of ${fdate(week.weekStart)}`, ctx.persona.role === 'admin' ? '<button class="btn primary" data-act="edit">Edit this week</button>' : '')}
    <div class="row" style="margin-bottom:12px;gap:8px">
      <a class="btn sm" href="${esc(ctx.href('/menu', { date: addDays(week.weekStart, -7), program: programId || undefined }))}">&larr; Previous week</a>
      <a class="btn sm" href="${esc(ctx.href('/menu', { date: addDays(week.weekStart, 7), program: programId || undefined }))}">Next week &rarr;</a>
      <select data-filter="program" aria-label="Programme">${options(programs.map((p) => ({ value: p.id, label: p.name })), programId, { blank: 'Whole school' })}</select></div>
    ${staffWarn ? await warningsHtml(ctx, today >= week.weekStart && today <= addDays(week.weekStart, 5) ? today : week.weekStart, programId) : ''}
    ${week.days.some((d) => d.meals) ? weekTable(week.days, meals, allergens) : empty('No menu for this week', ctx.persona.role === 'admin' ? 'Use "Edit this week" to set it.' : '')}
    <small>${programId ? 'A programme without its own menu follows the whole-school menu.' : ''}</small>`;
  ctx.el.addEventListener('change', (e) => { if (e.target.dataset?.filter === 'program') ctx.setQuery({ program: e.target.value || undefined }); });
  ctx.el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="edit"]') && await editForm(ctx, week.weekStart, programId)) { toast('Menu saved'); ctx.rerender(); }
  });
}
