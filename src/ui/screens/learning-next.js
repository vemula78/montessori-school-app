// Learning > Next lessons (staff only; the Learning screen never shows this tab to parents). A read-only suggestion
// built by src/domain/next-lessons.js from the curriculum and the current progress: per child, what they are working
// on and what comes next in each area; per class, the children ready for the same next presentation (a small-group
// lesson) and the children with no progress recorded in an area for a while. Recording uses the Progress tab's form.
import { todayISO } from '../../domain/dates.js';
import { nextLessonsForChild, nextLessonsForClass, NOT_SEEN_DAYS } from '../../domain/next-lessons.js';
import { esc, empty, badge, fdate, fullName, options, DASH } from '../components.js';
import { AREA_LABEL, STATUS_LABEL, STATUS_KIND } from '../learn-labels.js';

const DAY_CHOICES = [14, NOT_SEEN_DAYS, 60];

const ageText = (m) => (m === null ? 'date of birth not recorded, so age ranges are not applied' : `age ${Math.floor(m / 12)} yrs ${m % 12} mths`);
const rangeText = (p) => (p.ageFromMonths != null || p.ageToMonths != null
  ? `ages ${p.ageFromMonths != null ? Math.floor(p.ageFromMonths / 12) : 0}${p.ageToMonths != null ? `–${Math.ceil(p.ageToMonths / 12)}` : '+'}` : '');
const WHY = { tooYoung: 'Later: the age range has not started yet', pastRange: 'Past its age range: check whether it is still needed' };
const sinceText = (a) => (a.lastSeen ? `last record ${fdate(a.lastSeen)} (${a.daysSince} days ago)` : 'no progress recorded yet');

/**
 * renderNextLessons(ctx, host, {programId, students, recordForm}): recordForm(ctx, student, presentation, current) is
 * the Progress tab's own form, passed in so the record flow stays in one place.
 */
export async function renderNextLessons(ctx, host, { programId, students, recordForm }) {
  const { api, query } = ctx;
  const today = todayISO();
  const days = DAY_CHOICES.includes(Number(query.days)) ? Number(query.days) : NOT_SEEN_DAYS;
  const studentId = students.find((s) => s.id === query.student)?.id || '';
  const [presentations, state] = await Promise.all([api.curriculum.list({}), api.progress.state({ programId })]);
  const go = (patch) => ctx.setQuery({ tab: 'next', program: programId, student: studentId, days, ...patch });
  const picker = `<div class="row">
      <label class="field" style="margin:0"><span class="lbl">Child</span><select id="nl-child">${options(students.map((s) => ({ value: s.id, label: fullName(s) })), studentId, { blank: 'Whole class' })}</select></label>
      <label class="field" style="margin:0"><span class="lbl">Not seen for more than</span><select id="nl-days">${options(DAY_CHOICES.map((d) => ({ value: d, label: `${d} days` })), days)}</select></label></div>`;
  const wire = () => {
    host.querySelector('#nl-child')?.addEventListener('change', (e) => go({ student: e.target.value }));
    host.querySelector('#nl-days')?.addEventListener('change', (e) => go({ days: e.target.value }));
  };
  if (!students.length) { host.innerHTML = empty('No children in this programme'); return; }
  if (!presentations.some((p) => p.active)) {
    host.innerHTML = `<div class="stack">${picker}${empty('No curriculum yet', 'The principal can load the starter list in the Curriculum tab; suggestions follow its sequence numbers.')}</div>`;
    wire();
    return;
  }
  const byStudent = new Map(students.map((s) => [s.id, s]));
  const childLink = (id) => `<a class="chip" href="${esc(ctx.href('/learning', { tab: 'next', program: programId, student: id, days }))}">${esc(fullName(byStudent.get(id)))}</a>`;

  if (!studentId) {
    const cls = nextLessonsForClass({ presentations, state, students, today, notSeenDays: days });
    host.innerHTML = `<div class="stack">${picker}
      <p class="muted" style="margin:0">Suggestions follow the curriculum's sequence in each area and each child's age. Choose a child to see more and record a lesson.</p>
      <h2 style="margin:0">Ready for a small-group lesson</h2>
      ${cls.groups.length ? `<div class="lbox">${cls.groups.map((g) => `<div class="lrow"><div><div class="lname">${esc(g.presentation.name)}</div>
        <small>${esc(AREA_LABEL[g.area] || g.area)}${rangeText(g.presentation) ? ` &middot; ${esc(rangeText(g.presentation))}` : ''}</small>
        <div class="row nl-kids" style="margin-top:6px">${g.studentIds.map(childLink).join('')}</div></div>
        <div>${badge(`${g.studentIds.length} ${g.studentIds.length === 1 ? 'child' : 'children'}`, g.studentIds.length > 1 ? 'ok' : 'mute')}</div></div>`).join('')}</div>`
        : empty('Nothing suggested', 'Every child has been introduced to every presentation that suits their age.')}
      <h2 style="margin:0">Not seen recently</h2>
      <p class="muted" style="margin:0">No progress recorded in the area for more than ${esc(days)} days, or none yet.</p>
      ${cls.notSeen.length ? `<div class="lbox">${cls.notSeen.map((n) => `<div class="lrow"><div><div class="lname">${esc(fullName(byStudent.get(n.studentId)))}</div>
        <small>${esc(AREA_LABEL[n.area] || n.area)} &middot; ${esc(sinceText(n))}</small></div>
        <a class="btn" href="${esc(ctx.href('/learning', { tab: 'next', program: programId, student: n.studentId, days }))}">Next lessons</a></div>`).join('')}</div>`
        : empty('Everyone has been seen recently', `Every child has a progress record in every area within ${days} days.`)}</div>`;
    wire();
    return;
  }

  const s = byStudent.get(studentId);
  const child = nextLessonsForChild({ presentations, state, student: s, today, notSeenDays: days });
  const cur = new Map(state.filter((x) => x.studentId === studentId).map((x) => [x.presentationId, x]));
  const presById = new Map(presentations.map((p) => [p.id, p]));
  const rec = (id, label = 'Record') => `<button class="btn${label === 'Record' ? ' primary' : ''}" data-rec="${esc(id)}">${esc(label)}</button>`;
  const more = (n, area) => (n > 0 ? `<div class="lrow"><small>${esc(n)} more after these in the sequence</small><a class="btn" href="${esc(ctx.href('/learning', { tab: 'progress', program: programId, student: studentId, area }))}">See all</a></div>` : '');
  host.innerHTML = `<div class="stack">${picker}
    <div class="row"><a class="btn" href="${esc(ctx.href('/learning', { tab: 'next', program: programId, days }))}">&larr; Whole class</a><h2 style="margin:0">${esc(fullName(s))}</h2><small class="muted">${esc(ageText(child.ageMonths))}</small></div>
    ${child.areas.map((a) => `<section class="stack" aria-label="${esc(AREA_LABEL[a.area] || a.area)}">
      <div class="row between"><h3 style="margin:0">${esc(AREA_LABEL[a.area] || a.area)}</h3>${a.notSeen ? badge(`Not seen: ${sinceText(a)}`, 'warn') : `<small class="muted">${esc(sinceText(a))}</small>`}</div>
      <div class="lbox">
        ${a.current.map((c) => `<div class="lrow"><div><div class="lname">${esc(c.name ?? DASH)}</div><small>Working on now: ${badge(STATUS_LABEL[c.status] || c.status, STATUS_KIND[c.status] || '')} since ${esc(fdate(c.date))}</small></div>
          ${presById.get(c.presentationId) ? rec(c.presentationId, 'Record next step') : ''}</div>`).join('')}
        ${a.next.map((p, i) => `<div class="lrow"><div><div class="lname">${esc(p.name)}</div><small>${i === 0 ? '<strong>Next</strong>' : 'Then'}${numberText(p)}${rangeText(p) ? ` &middot; ${esc(rangeText(p))}` : ''}</small></div>${rec(p.id)}</div>`).join('')}
        ${more(a.nextCount - a.next.length, a.area)}
        ${a.later.map((p) => `<div class="lrow retired"><div><div class="lname">${esc(p.name)}</div><small>${esc(WHY[p.why] || p.why)}${rangeText(p) ? ` &middot; ${esc(rangeText(p))}` : ''}</small></div>${rec(p.id, 'Record anyway')}</div>`).join('')}
        ${a.laterCount > a.later.length ? `<div class="lrow"><small>${esc(a.laterCount - a.later.length)} more outside the age range</small></div>` : ''}
        ${!a.current.length && !a.next.length && !a.later.length ? `<div class="lrow"><small>Nothing left to introduce in this area.</small></div>` : ''}
      </div></section>`).join('')}</div>`;
  wire();
  host.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rec]');
    if (!b) return;
    const p = presById.get(b.dataset.rec);
    if (p && (await recordForm(ctx, s, p, cur.get(p.id)))) ctx.rerender();
  });
}

const numberText = (p) => (Number.isSafeInteger(p.sequence) && p.sequence > 0 ? ` &middot; no. ${esc(p.sequence)}` : '');
