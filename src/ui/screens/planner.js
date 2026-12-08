// Lesson planner (schema v11, Phase 7A; staff only: the principal and the programme's teachers). One week, Monday to
// Saturday, for one programme: the teacher adds presentations for children (from the class suggestions of
// src/domain/next-lessons.js, or by hand), marks one Given, which records progress through the existing progress.record
// command, or removes one not yet given. Last week's items not given are offered for this week (offered, never copied).
// ?print=1 draws the week as a black-on-white grid (print.css .planner-grid). Parents never see plans.
import { todayISO, addDays } from '../../domain/dates.js';
import { esc, empty, pageHead, fdate, badge, options, formModal, attempt, confirmDialog } from '../components.js';
import { AREA_LABEL } from '../learn-labels.js';
import { isRealMode } from '../mode.js';

const DAY_NAME = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SUGGEST_MAX = 12;
const isMonday = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && new Date(`${s}T00:00:00Z`).getUTCDay() === 1;

/** The date a Given records: the planned day if it has come, else today inside the week, else the week's Saturday. */
function giveDate(item, week, today) {
  if (item.day && item.day <= today) return item.day;
  const sat = addDays(week, 5);
  return today <= sat ? today : sat;
}

/** Rows: one per child with items this week; columns: Monday–Saturday, then "Any day". */
function gridRows(items) {
  const byKid = new Map();
  for (const it of items) {
    if (!byKid.has(it.studentId)) byKid.set(it.studentId, { name: it.studentName, items: [] });
    byKid.get(it.studentId).items.push(it);
  }
  return [...byKid.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function printHtml({ school, plan, demo }) {
  const cols = [...plan.days, null];
  const cell = (its) => its.map((it) => `<div>${it.status === 'given' ? '&#10003;' : '&#9744;'} ${esc(it.presentationName)}</div>`).join('');
  return `<article class="planner-grid reg" aria-label="Week plan">
    ${demo ? '<div class="stamp">DEMO &mdash; FAKE DATA</div>' : ''}
    <header class="reg-head">${school ? `<div class="reg-school">${esc(school)}</div>` : ''}<div class="reg-title">LESSON PLAN</div>
      <div>${esc(plan.programName)} &middot; week of ${fdate(plan.week)}</div></header>
    ${plan.items.length ? `<table class="reg-t"><thead><tr><th class="reg-name">Child</th>${cols.map((d, i) => `<th>${d ? `${esc(DAY_NAME[i])}<br><small>${fdate(d)}</small>` : 'Any day'}</th>`).join('')}</tr></thead>
      <tbody>${gridRows(plan.items).map((r) => `<tr><td class="reg-name">${esc(r.name)}</td>${cols.map((d) => `<td>${cell(r.items.filter((it) => (it.day || null) === d))}</td>`).join('')}</tr>`).join('')}</tbody></table>`
      : '<p>Nothing planned for this week.</p>'}
    <p class="reg-note">&#10003; given &middot; &#9744; planned. Record each lesson in the app (Given) so the child's progress is kept.</p>
  </article>`;
}

async function addForm(ctx, plan, students) {
  const presentations = (await ctx.api.curriculum.list({})).filter((p) => p.active);
  const dayOpts = [{ value: '', label: 'Any day' }, ...plan.days.map((d, i) => ({ value: d, label: `${DAY_NAME[i]} ${d.slice(8)}` }))];
  return formModal({
    title: 'Add a lesson to the plan', submitLabel: 'Add',
    fieldsHtml: `<label class="field"><span class="lbl">Child</span><select name="studentId" required>${options(students.map((s) => ({ value: s.id, label: `${s.firstName} ${s.lastName}` })), '', { blank: 'Choose a child' })}</select></label>
      <label class="field"><span class="lbl">Presentation</span><select name="presentationId" required>${options(presentations.map((p) => ({ value: p.id, label: `${AREA_LABEL[p.area] || p.area}: ${p.name}` })), '', { blank: 'Choose a presentation' })}</select></label>
      <label class="field"><span class="lbl">Day</span><select name="day">${options(dayOpts, '')}</select></label>`,
    onSubmit: (v) => ctx.api.planner.add({ programId: plan.programId, week: plan.week, items: [{ studentId: v.studentId, presentationId: v.presentationId, day: v.day || null }] }),
  });
}

export async function render(ctx) {
  const { api, db, persona, query } = ctx;
  const unavailable = `${pageHead('Lesson planner')}${empty('Not available', 'The lesson planner is for the principal and the class teachers.')}`;
  if (!['admin', 'teacher'].includes(persona.role)) { ctx.el.innerHTML = unavailable; return; }
  const progs = persona.role === 'teacher' ? (db.programs || []).filter((p) => (persona.programIds || []).includes(p.id)) : (db.programs || []);
  if (!progs.length) { ctx.el.innerHTML = `${pageHead('Lesson planner')}${empty('No programme assigned to you')}`; return; }
  const week = isMonday(query.week) ? query.week : undefined;
  let programId = progs.find((p) => p.id === query.program)?.id;
  let plan;
  try {
    // no explicit programme: the first one with lessons planned for the shown week (a teacher has only their own), else the first
    if (!programId) {
      for (const p of progs) { const w = await api.planner.week({ programId: p.id, week }); if (w.items.length) { programId = p.id; plan = w; break; } }
      programId ||= progs[0].id;
    }
    plan ||= await api.planner.week({ programId, week });
  } catch { ctx.el.innerHTML = unavailable; return; }
  const today = todayISO();

  if (query.print === '1') {
    const style = document.createElement('style');
    style.textContent = '@page { size: A4 landscape; margin: 10mm; }';
    document.head.appendChild(style);
    ctx.cleanup(() => style.remove());
    ctx.el.innerHTML = `<div class="no-print row between" style="max-width:1120px;margin:0 auto 12px">
        <a class="btn" href="${esc(ctx.href('/planner', { program: programId, week: plan.week }))}">&larr; Back</a>
        <button class="btn primary" id="pl-print">Print / Save as PDF</button></div>
      ${printHtml({ school: db.school?.name || '', plan, demo: !isRealMode() })}`;
    ctx.el.querySelector('#pl-print')?.addEventListener('click', () => window.print());
    return;
  }

  const students = (await api.people.students({ programId })).filter((s) => s.status === 'active');
  let groups = [];
  try { groups = (await api.learning.nextLessonsForClass(programId)).groups; } catch { /* no curriculum yet: no suggestions */ }
  const onPlan = new Set(plan.items.map((it) => `${it.studentId}|${it.presentationId}`));
  const suggestions = groups.map((g) => ({ ...g, studentIds: g.studentIds.filter((id) => !onPlan.has(`${id}|${g.presentation.id}`)) }))
    .filter((g) => g.studentIds.length).slice(0, SUGGEST_MAX);
  const kidName = new Map(students.map((s) => [s.id, `${s.firstName} ${s.lastName}`]));
  const future = plan.week > today;
  const go = (patch) => ctx.setQuery({ program: programId, week: plan.week, ...patch });

  const itemHtml = (it) => `<div class="lrow"><div><div class="lname">${esc(it.presentationName)}</div>
      <small>${esc(AREA_LABEL[it.area] || it.area || '')}${it.carriedFrom ? ' &middot; from last week' : ''}</small></div>
      <div class="row">${it.status === 'given' ? badge(`Given ${fdate(it.givenAt ? it.givenAt.slice(0, 10) : plan.week)}`, 'ok')
        : `${future ? '' : `<button class="btn sm primary" data-give="${esc(it.id)}">Given</button>`}<button class="btn sm" data-remove="${esc(it.id)}" aria-label="Remove ${esc(it.presentationName)} for ${esc(it.studentName)}">Remove</button>`}</div></div>`;
  const cols = [...plan.days.map((d, i) => ({ day: d, label: `${DAY_NAME[i]}, ${fdate(d)}` })), { day: null, label: 'Any day this week' }];
  const grid = cols.map((c) => {
    const its = plan.items.filter((it) => (it.day || null) === c.day);
    if (!its.length && c.day === null) return '';
    return `<section class="stack" aria-label="${esc(c.label)}"><h3 style="margin:0">${esc(c.label)}</h3>
      ${its.length ? `<div class="lbox">${gridRows(its).map((r) => `<div class="lrow"><div class="lname">${esc(r.name)}</div><span></span></div>${r.items.map(itemHtml).join('')}`).join('')}</div>`
        : '<p class="muted" style="margin:0">Nothing planned.</p>'}</section>`;
  }).join('');

  ctx.el.innerHTML = `${pageHead('Lesson planner', `${plan.programName}, week of ${fdate(plan.week)}`,
    `<a class="btn sm" href="${esc(ctx.href('/planner', { program: programId, week: plan.week, print: '1' }))}">Print the week</a><button class="btn sm primary" id="pl-add">Add a lesson</button>`)}
    <div class="row" style="margin-bottom:12px">
      ${progs.length > 1 ? `<select id="pl-prog" aria-label="Programme" style="width:auto">${options(progs.map((p) => ({ value: p.id, label: p.name })), programId)}</select>` : ''}
      <button class="btn sm" id="pl-prev" aria-label="Previous week">&larr;</button>
      <span class="muted">${fdate(plan.week)} &ndash; ${fdate(addDays(plan.week, 5))}</span>
      <button class="btn sm" id="pl-next" aria-label="Next week">&rarr;</button>
      ${plan.week !== plan.thisWeek ? '<button class="btn sm" id="pl-this">This week</button>' : ''}
    </div>
    <p class="muted" style="margin:0 0 12px">Staff only; families never see the plan. Given records the lesson in the child's progress as the next step.</p>
    <div class="stack">
      ${plan.notYetGiven.length ? `<div class="card stack"><h2 style="margin:0">Not yet given last week</h2>
        <div class="lbox">${plan.notYetGiven.map((it) => `<div class="lrow"><div><div class="lname">${esc(it.studentName)}: ${esc(it.presentationName)}</div><small>${esc(AREA_LABEL[it.area] || it.area || '')}</small></div>
          <button class="btn sm" data-carry="${esc(it.id)}">Plan this week</button></div>`).join('')}</div></div>` : ''}
      ${grid}
      <div class="card stack"><h2 style="margin:0">Suggested</h2>
        <p class="muted" style="margin:0">Children ready for the same next presentation, from the curriculum's sequence and their progress.</p>
        ${suggestions.length ? `<div class="lbox">${suggestions.map((g, i) => `<div class="lrow"><div><div class="lname">${esc(g.presentation.name)}</div>
          <small>${esc(AREA_LABEL[g.area] || g.area)} &middot; ${g.studentIds.map((id) => esc(kidName.get(id) || id)).join(', ')}</small></div>
          <button class="btn sm" data-suggest="${esc(i)}">Add to the plan</button></div>`).join('')}</div>` : empty('Nothing to suggest', 'Every suggestion is already on this week\'s plan, or there is no curriculum yet.')}</div>
    </div>`;

  ctx.el.querySelector('#pl-prog')?.addEventListener('change', (e) => ctx.setQuery({ program: e.target.value, week: plan.week }));
  ctx.el.querySelector('#pl-prev').addEventListener('click', () => go({ week: addDays(plan.week, -7) }));
  ctx.el.querySelector('#pl-next').addEventListener('click', () => go({ week: addDays(plan.week, 7) }));
  ctx.el.querySelector('#pl-this')?.addEventListener('click', () => go({ week: plan.thisWeek }));
  ctx.el.querySelector('#pl-add').addEventListener('click', async () => { if (await addForm(ctx, plan, students)) ctx.rerender(); });
  ctx.el.addEventListener('click', async (e) => {
    const g = e.target.closest('[data-give]'), r = e.target.closest('[data-remove]'), c = e.target.closest('[data-carry]'), s = e.target.closest('[data-suggest]');
    if (g) {
      const it = plan.items.find((x) => x.id === g.dataset.give);
      if (!it) return;
      g.disabled = true;
      if ((await attempt(() => api.planner.give(it.id, { date: giveDate(it, plan.week, today) }), 'Given: recorded in the child\'s progress')).ok) ctx.rerender(); else g.disabled = false;
    } else if (r) {
      if (await confirmDialog('Remove from the plan', 'Remove this lesson from the week\'s plan?', { okLabel: 'Remove' })
        && (await attempt(() => api.planner.remove(r.dataset.remove), 'Removed')).ok) ctx.rerender();
    } else if (c) {
      const it = plan.notYetGiven.find((x) => x.id === c.dataset.carry);
      if (it && (await attempt(() => api.planner.add({ programId, week: plan.week, items: [{ studentId: it.studentId, presentationId: it.presentationId, carriedFrom: it.id }] }), 'Planned this week')).ok) ctx.rerender();
    } else if (s) {
      const sg = suggestions[Number(s.dataset.suggest)];
      if (sg && (await attempt(() => api.planner.add({ programId, week: plan.week, items: sg.studentIds.map((id) => ({ studentId: id, presentationId: sg.presentation.id })) }), 'Added to the plan')).ok) ctx.rerender();
    }
  });
}
