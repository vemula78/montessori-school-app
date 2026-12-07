// Emergency card (staff): one A4 page per child with what is needed in a hurry: class, date of birth, allergies and
// medical alerts, guardians and the family's pick-up list with tap-to-call numbers, and the school bus stop. No photo.
// Routes (bare, printable): #/print/emergency/:id (one child) and #/print/emergency-class/:programId (one card per child
// of a class, a page break between). Principal and the class's teachers only; the api already limits what each role
// reads, and this screen says "Not available" instead of drawing a half page. Phone numbers are tel: links only.
import { esc, fdate, empty, fullName, DASH } from '../components.js';
import { isRealMode } from '../mode.js';

const telOf = (phone) => String(phone || '').replace(/[^\d+]/g, '');
const phoneCell = (phone) => (phone ? `<a href="tel:${esc(telOf(phone))}">${esc(phone)}</a>` : DASH);
const text = (t) => (t ? `<span style="white-space:pre-wrap">${esc(t)}</span>` : 'None recorded');

async function loadCard(api, id) {
  const [s, health, who, bus] = await Promise.all([
    api.people.student(id), api.health.get(id), api.care.whoMayCollect(id),
    api.transport.routeForStudent(id).catch(() => null),
  ]);
  return { s, health, who, bus };
}

/** The card's HTML. */
export function cardHtml({ s, health, who, bus }, { demo = false } = {}) {
  const alerts = health.allergies || health.medical || health.notes;
  return `<article class="evr" aria-label="Emergency card for ${esc(fullName(s))}">
    ${demo ? '<div class="stamp">DEMO &mdash; FAKE DATA</div>' : ''}
    <header class="evr-head"><div class="evr-level">EMERGENCY CARD</div></header>
    <table class="evr-id"><tbody>
      <tr><th>Name</th><td><strong>${esc(fullName(s))}</strong></td></tr>
      <tr><th>Class</th><td>${esc(s.programName || DASH)}</td></tr>
      <tr><th>Date of birth</th><td>${s.dob ? fdate(s.dob) : DASH}</td></tr>
      <tr><th>Admission number</th><td>${esc(s.admissionNo || DASH)}</td></tr>
      <tr><th>School bus</th><td>${bus ? `${esc(bus.route.name)}${bus.stop ? `, ${esc(bus.stop.name)}` : ''}` : 'Does not use the school bus'}</td></tr></tbody></table>
    <table class="evr-t"><thead><tr class="sec"><th colspan="2">Allergies and medical alerts</th></tr></thead><tbody>
      <tr><td>Allergies</td><td>${text(health.allergies)}</td></tr>
      <tr><td>Medical alerts</td><td>${text(health.medical)}</td></tr>
      ${health.notes ? `<tr><td>Health note</td><td>${text(health.notes)}</td></tr>` : ''}
      ${alerts ? '' : '<tr><td colspan="2">Nothing recorded for this child.</td></tr>'}</tbody></table>
    <table class="evr-t"><thead><tr class="sec"><th colspan="2">Parents and guardians</th></tr></thead><tbody>
      ${who.guardians.length ? who.guardians.map((g) => `<tr><td>${esc(g.name)}${g.relation ? ` (${esc(g.relation)})` : ''}</td><td>${phoneCell(g.phone)}</td></tr>`).join('') : '<tr><td colspan="2">No guardian on file.</td></tr>'}</tbody></table>
    <table class="evr-t"><thead><tr class="sec"><th colspan="2">Authorised for pick-up</th></tr></thead><tbody>
      ${who.contacts.length ? who.contacts.map((c) => `<tr><td>${esc(c.name)}${c.relation ? ` (${esc(c.relation)})` : ''}</td><td>${phoneCell(c.phone)}</td></tr>`).join('') : '<tr><td colspan="2">No one on the family&rsquo;s pick-up list besides the guardians.</td></tr>'}</tbody></table>
  </article>`;
}

export async function render(ctx) {
  const { api, persona } = ctx;
  const style = document.createElement('style');
  style.textContent = '@page { size: A4; margin: 12mm; }';
  document.head.appendChild(style);
  ctx.cleanup(() => style.remove());
  const unavailable = empty('Not available', 'The emergency card is for the principal and the class teachers.');
  if (!['admin', 'teacher'].includes(persona.role)) { ctx.el.innerHTML = unavailable; return; }
  let cards, back;
  try {
    if (ctx.params.programId) {
      const pid = ctx.params.programId;
      if (persona.role === 'teacher' && !(persona.programIds || []).includes(pid)) { ctx.el.innerHTML = unavailable; return; }
      const kids = (await api.people.students({ programId: pid })).filter((s) => s.status === 'active');
      cards = await Promise.all(kids.map((s) => loadCard(api, s.id)));
      back = '/attendance';
    } else {
      cards = [await loadCard(api, ctx.params.id)];
      back = persona.role === 'admin' ? `/people/${ctx.params.id}` : '/attendance';
    }
  } catch (e) { ctx.el.innerHTML = unavailable; return; }
  ctx.el.innerHTML = `<div class="no-print row between" style="max-width:794px;margin:0 auto 12px">
      <button class="btn" id="e-back">&larr; Back</button>
      <button class="btn primary" id="e-print">Print / Save as PDF</button></div>
    ${cards.length ? cards.map((c) => cardHtml(c, { demo: !isRealMode() })).join('') : empty('No children in this class')}`;
  ctx.el.querySelector('#e-print').addEventListener('click', () => window.print());
  ctx.el.querySelector('#e-back').addEventListener('click', () => (history.length > 1 ? history.back() : ctx.go(back)));
}
