// Parent "Today at school": one timeline for one child and one day, gathered from what the parent can already read
// elsewhere (register, diary, shared observations, pick-up log, bus, medicine doses, notices). Nothing new is exposed;
// a source that fails is named in a quiet note and the rest is still shown.
import { todayISO, addDays, isISODate, tsToLocalDate } from '../../domain/dates.js';
import { esc, empty, pageHead, fdate, ftime, fullName, badge, banner } from '../components.js';
import { entryBody } from './diary.js';
import { photoImg, loadPhotos } from '../photo-view.js';

const AREA = { practicalLife: 'Practical life', sensorial: 'Sensorial', language: 'Language', math: 'Mathematics', culture: 'Culture' };
const TAG = { attendance: 'Attendance', diary: 'Diary', learning: 'Learning', pickup: 'Going home', bus: 'Bus', medicine: 'Medicine', notice: 'Notice' };
const hhmm = (ts) => (ts ? ftime(ts) : '');
const attempt = async (fn) => { try { return { ok: true, v: await fn() }; } catch (e) { console.error(e); return { ok: false }; } };

const needsLine = (e) => (e.receivedAt ? badge('Received by the school', 'ok') : e.ackAt ? badge('You said you will send it', 'ok')
  : `<a class="btn sm" href="#/diary?student=${esc(e.studentId)}&amp;date=${esc(e.date)}">Answer in the diary</a>`);

export async function render(ctx) {
  const { api, persona, query } = ctx;
  const kids = (await api.people.childrenOf(persona.guardianId)).filter((k) => k.status === 'active');
  if (!kids.length) { ctx.el.innerHTML = `${pageHead('Today at school')}${empty('No children linked to this account')}`; return; }
  const kid = kids.find((k) => k.id === query.student) || kids[0]; // an id that is not this family's child falls back to the first
  const today = todayISO();
  const date = isISODate(query.date) && query.date <= today ? query.date : today; // the future has nothing to show
  const items = []; // {time:'HH:MM'|'', tag, html}
  const failed = [];

  const [att, diary, obs, pick, bus, med, notes] = await Promise.all([
    attempt(async () => {
      const s = await api.attendance.summary(kid.id, date, date);
      if (!s.workingDays) return { text: 'No school this day', kind: 'mute' };
      if (s.present) return { text: 'At school', kind: 'ok' };
      if (s.late) return { text: 'Arrived late', kind: 'warn' };
      if (s.absent) return { text: 'Absent', kind: 'bad' };
      if (s.leave) return { text: 'On leave', kind: 'warn' };
      const r = (await api.care.leave({ studentId: kid.id, from: date })).find((x) => x.status === 'active' && x.fromDate <= date && date <= x.toDate);
      return r ? { text: `Absence reported${r.reason ? `: ${r.reason}` : ''}`, kind: 'warn' } : { text: 'Not marked yet', kind: 'mute' };
    }),
    attempt(() => api.diary.forStudentDate(kid.id, date)),
    attempt(async () => {
      const list = await api.observations.list({ studentId: kid.id, from: date, to: date });
      const consent = await Promise.resolve().then(() => api.photos.consentStatus({ studentIds: [kid.id] })).catch((e) => { console.error(e); return null; });
      return list.map((o) => (consent && consent[kid.id] === false ? { ...o, photoIds: [] } : o)); // photos only once every guardian using the app has agreed
    }),
    attempt(async () => {
      const rows = await api.care.pickups({ studentId: kid.id, date });
      if (!rows.length) return [];
      const who = await api.care.whoMayCollect(kid.id).catch(() => ({ guardians: [], contacts: [], former: [] }));
      const name = (p) => (p.kind === 'bus' ? 'the school bus' : p.kind === 'other' ? `${p.name} (not on the list)`
        : [...who.guardians, ...who.contacts, ...who.former].find((c) => c.id === p.personId)?.name || (p.kind === 'contact' ? 'a person on the list' : 'a guardian'));
      return rows.map((p) => ({ time: p.time || hhmm(p.at), text: `Collected by ${name(p)}`, note: p.note || '' }));
    }),
    attempt(async () => {
      if (!kid.routeId || date !== today) return []; // the bus view only knows today's trip
      const v = await api.transport.parentView(kid.id);
      return v?.trip && v.trip.date === date ? v.events : [];
    }),
    attempt(async () => (await api.medication.forChild(kid.id)).doses.filter((d) => d.date === date)),
    attempt(async () => (await api.notices.list()).filter((n) => !n.withdrawnAt && tsToLocalDate(n.createdAt) === date && (!n.aboutStudentIds || n.aboutStudentIds.includes(kid.id)))),
  ]);

  if (att.ok) items.push({ time: '', tag: 'attendance', html: badge(att.v.text, att.v.kind) }); else failed.push('attendance');
  if (diary.ok) for (const e of diary.v) items.push({ time: hhmm(e.createdAt), tag: 'diary', html: `${entryBody(e)}${e.type === 'needs' ? `<div>${needsLine(e)}</div>` : ''}` }); else failed.push('the diary');
  if (obs.ok) {
    for (const o of obs.v) {
      const tip = await Promise.resolve(api.learning.homeTip(o.area, o.id)).catch(() => null);
      items.push({ time: '', tag: 'learning', html: `<strong>${esc(AREA[o.area] || o.area || '')}</strong>${o.presentationName ? ` &middot; ${esc(o.presentationName)}` : ''}<div class="obs-text">${esc(o.text)}</div>${tip ? `<div class="home-tip"><small><strong>How to help at home:</strong> ${esc(tip)}</small></div>` : ''}${o.photoIds?.length ? `<div class="photo-row">${o.photoIds.map((id) => photoImg(id)).join('')}</div>` : ''}` });
    }
  } else failed.push('shared observations');
  if (pick.ok) for (const p of pick.v) items.push({ time: p.time, tag: 'pickup', html: `${esc(p.text)}${p.note ? ` &mdash; ${esc(p.note)}` : ''}` }); else failed.push('pick-up');
  if (bus.ok) for (const e of bus.v) items.push({ time: hhmm(e.ts), tag: 'bus', html: esc(e.text) }); else failed.push('the bus');
  if (med.ok) for (const d of med.v) items.push({ time: d.time || '', tag: 'medicine', html: `${esc(d.medicine)}${d.outcome === 'given' && d.dose ? ` (${esc(d.dose)})` : ''}: ${d.outcome === 'given' ? 'given' : 'not given'}` }); else failed.push('medicines');
  if (notes.ok) for (const n of notes.v) items.push({ time: hhmm(n.createdAt), tag: 'notice', html: `<a href="#/notices/${esc(n.id)}">${esc(n.title)}</a>` }); else failed.push('notices');
  items.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)); // all-day items (no time) lead; the sort is stable

  const next = addDays(date, 1);
  ctx.el.innerHTML = `${pageHead('Today at school', fullName(kid))}
    ${kids.length > 1 ? `<div class="seg" role="group" aria-label="Child" style="margin-bottom:10px">${kids.map((k) => `<button aria-pressed="${k.id === kid.id}" data-kid="${esc(k.id)}">${esc(k.firstName)}</button>`).join('')}</div>` : ''}
    <div class="row" style="margin-bottom:12px">
      <button class="btn sm" id="t-prev" aria-label="Previous day">&larr;</button><input type="date" id="t-date" value="${esc(date)}" max="${esc(today)}" style="width:auto" aria-label="Date"><button class="btn sm" id="t-next" aria-label="Next day" ${next > today ? 'disabled' : ''}>&rarr;</button>
      <span class="muted">${date === today ? 'Today, ' : ''}${fdate(date)}</span></div>
    ${failed.length ? banner('info', `<small>Could not load ${esc(failed.join(', '))} just now; the rest is shown below.</small>`) : ''}
    ${items.length ? `<ul class="timeline">${items.map((i) => `<li><div class="t">${i.time ? esc(i.time) + ' &middot; ' : ''}${esc(TAG[i.tag])}</div><div>${i.html}</div></li>`).join('')}</ul>` : empty('Nothing to show for this day', 'Entries appear here as the school records them.')}
    <div class="row" style="margin-top:12px"><a class="btn sm" href="#/diary?student=${esc(kid.id)}&amp;date=${esc(date)}&amp;view=week">This week&rsquo;s diary</a><a class="btn sm" href="#/learning?student=${esc(kid.id)}">Learning</a></div>`;
  loadPhotos(ctx, ctx.el);
  const go = (patch) => ctx.setQuery({ student: kid.id, date, ...patch });
  ctx.el.querySelectorAll('[data-kid]').forEach((b) => b.addEventListener('click', () => go({ student: b.dataset.kid })));
  ctx.el.querySelector('#t-date').addEventListener('change', (e) => e.target.value && e.target.value <= today && go({ date: e.target.value }));
  ctx.el.querySelector('#t-prev').addEventListener('click', () => go({ date: addDays(date, -1) }));
  ctx.el.querySelector('#t-next').addEventListener('click', () => { if (next <= today) go({ date: next }); });
}
