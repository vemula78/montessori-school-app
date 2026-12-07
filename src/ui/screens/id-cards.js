// Identity cards (Phase 4), printed eight to an A4 sheet with cut lines. Principal only. Bare routes:
//   #/print/id-card/:id            one child          #/print/id-cards/:programId   every attending child of a class
//   #/print/staff-id/:staffId      one staff member   #/print/staff-id/all          everyone on the staff
// A child's card: name, programme, admission number, blood group only when one is stored, one guardian's phone, the
// academic year, and the school's name, address and phone from the school's settings (never written into this file;
// left out when not set). There is NO photo on any card in this phase: children's photos follow each family's photo
// consent, and the screen says so. Staff cards: name, role, the phone the api returns to the principal, the school.
import { esc, empty, banner, DASH } from '../components.js';
import { isRealMode } from '../mode.js';

const ROLE_LABEL = { admin: 'Principal', teacher: 'Teacher', accountant: 'Accountant', driver: 'Driver' };
const PER_SHEET = 8;

/** {name, address, phones:[], email, website} from the school's stored settings; '' / [] where unset. */
export async function schoolInfo(api) {
  const det = await api.school.details().catch(() => ({}));
  const s = api.getDb()?.school || {};
  const f = det?.reportFooter || null;
  return {
    name: String(s.name || '').trim(),
    address: String(f?.address || s.address || '').trim(),
    phones: (f?.phones?.length ? f.phones : s.phone ? [s.phone] : []).map((p) => String(p).trim()).filter(Boolean),
    email: String(f?.email || '').trim(),
    website: String(f?.website || '').trim(),
    directorName: String(det?.directorName || '').trim(),
  };
}

const schoolFoot = (sc) => [sc.address, sc.phones.join(' / ')].filter(Boolean).map((x) => esc(x)).join(' &middot; ');
const row = (label, value) => (value ? `<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>` : '');

/** One child's card. */
export function childCardHtml({ s, phone, year }, sc, { demo = false } = {}) {
  return `<article class="idcard" aria-label="Identity card for ${esc(s.name)}">
    <header class="idcard-head">${sc.name ? `<strong>${esc(sc.name)}</strong>` : ''}<span>Student identity card${year ? ` &middot; ${esc(year)}` : ''}</span></header>
    <div class="idcard-name">${esc(s.name)}</div>
    <table class="idcard-t"><tbody>
      ${row('Programme', s.programName || DASH)}${row('Admission no.', s.admissionNo || DASH)}${s.bloodGroup ? row('Blood group', s.bloodGroup) : ''}${row('Parent’s phone', phone)}
    </tbody></table>
    ${schoolFoot(sc) ? `<footer class="idcard-foot">${schoolFoot(sc)}</footer>` : ''}
    ${demo ? '<div class="idcard-demo">DEMO &mdash; FAKE DATA</div>' : ''}
  </article>`;
}

/** One staff member's card. */
export function staffCardHtml({ st, year }, sc, { demo = false } = {}) {
  return `<article class="idcard" aria-label="Identity card for ${esc(st.name)}">
    <header class="idcard-head">${sc.name ? `<strong>${esc(sc.name)}</strong>` : ''}<span>Staff identity card${year ? ` &middot; ${esc(year)}` : ''}</span></header>
    <div class="idcard-name">${esc(st.name)}</div>
    <table class="idcard-t"><tbody>${row('Role', ROLE_LABEL[st.role] || st.role)}${row('Phone', st.phone)}</tbody></table>
    ${schoolFoot(sc) ? `<footer class="idcard-foot">${schoolFoot(sc)}</footer>` : ''}
    ${demo ? '<div class="idcard-demo">DEMO &mdash; FAKE DATA</div>' : ''}
  </article>`;
}

/** Cards in sheets of eight (2 x 4, dashed cut lines); a new A4 page per sheet. */
export const sheetsHtml = (cards) => {
  const out = [];
  for (let i = 0; i < cards.length; i += PER_SHEET) out.push(`<div class="idsheet">${cards.slice(i, i + PER_SHEET).join('')}</div>`);
  return out.join('');
};

async function childCard(api, s, year) {
  const who = await api.care.whoMayCollect(s.id).catch(() => null);
  const phone = (who?.guardians || []).map((g) => g.phone).find(Boolean) || '';
  return { s, phone, year };
}

export async function render(ctx) {
  const { api, persona, params } = ctx;
  const style = document.createElement('style');
  style.textContent = '@page { size: A4; margin: 10mm; }';
  document.head.appendChild(style);
  ctx.cleanup(() => style.remove());
  if (persona.role !== 'admin') { ctx.el.innerHTML = empty('Not available', 'Identity cards are printed by the principal.'); return; }
  const demo = !isRealMode();
  const [sc, years] = await Promise.all([schoolInfo(api), api.calendar.academicYears().catch(() => [])]);
  const curId = api.getDb()?.school?.currentAcademicYearId;
  const year = (years.find((y) => y.id === curId) || {}).label || '';
  let cards = [], back = '/people', what = 'child';
  try {
    if (params.programId) {
      const kids = (await api.people.students({ programId: params.programId })).filter((s) => s.status === 'active');
      cards = (await Promise.all(kids.map((s) => childCard(api, s, year)))).map((c) => childCardHtml(c, sc, { demo }));
    } else if (params.staffId) {
      what = 'staff'; back = '/setup';
      const all = params.staffId === 'all';
      const staff = (await api.people.staff()).filter((x) => x.active !== false && (all || x.id === params.staffId));
      if (!all && !staff.length) throw new Error('not found');
      cards = staff.map((st) => staffCardHtml({ st, year }, sc, { demo }));
    } else {
      const s = await api.people.student(params.id);
      back = `/people/${s.id}`;
      cards = [childCardHtml(await childCard(api, s, year), sc, { demo })];
    }
  } catch (e) { ctx.el.innerHTML = empty('Not found', 'This person could not be found.'); return; }
  const unset = !sc.address && !sc.phones.length;
  ctx.el.innerHTML = `<div class="no-print stack" style="max-width:794px;margin:0 auto 12px">
      <div class="row between"><button class="btn" id="id-back">&larr; Back</button><button class="btn primary" id="id-print">Print / Save as PDF</button></div>
      ${what === 'child' ? banner('info', 'No photo on the card in this phase: children’s photos follow each family’s photo consent, so the card carries none.') : ''}
      ${unset ? banner('warn', 'The school’s address and phone are not set, so the cards leave them out. Set them in Settings &gt; School details.') : ''}
      <small>Eight cards to an A4 sheet; cut along the dashed lines.</small></div>
    ${cards.length ? sheetsHtml(cards) : empty('Nobody to print')}`;
  ctx.el.querySelector('#id-print').addEventListener('click', () => window.print());
  ctx.el.querySelector('#id-back').addEventListener('click', () => (history.length > 1 ? history.back() : ctx.go(back)));
}
