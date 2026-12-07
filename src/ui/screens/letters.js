// Letters (Phase 4), printed on A4 under the school's letterhead from its settings. Principal only. Bare routes:
//   #/print/letter/bonafide/:id   the child is studying in programme X in academic year Y (attending children only)
//   #/print/letter/leaving/:id    date joined, date left, last programme (only a child who has left with a leaving date)
// The date a child joined is not stored, so the leaving certificate says "Not recorded" rather than guessing one.
// The reference number is derived when the letter is drawn (BON|LC / year / admission number / date) — no stored
// sequence in this phase, so printing the same letter twice on one day gives the same number.
// Signatures (the principal's own and the director's) arrive as Blobs from the api and are shown through object URLs
// only, revoked when the page is left; a missing signature leaves a blank line to sign by hand.
import { todayISO } from '../../domain/dates.js';
import { esc, fdate, empty, banner, DASH } from '../components.js';
import { isRealMode } from '../mode.js';
import { schoolInfo } from './id-cards.js';

const KINDS = { bonafide: { title: 'Bonafide Certificate', code: 'BON' }, leaving: { title: 'Leaving Certificate', code: 'LC' } };
const refPart = (v) => String(v || '').replace(/[^A-Za-z0-9-]/g, '') || 'NA';

/** The derived reference: BON/2026-27/A-0012/20261207. */
export const letterRef = (kind, yearLabel, admissionNo, dateISO) => `${KINDS[kind].code}/${refPart(yearLabel)}/${refPart(admissionNo)}/${dateISO.replace(/-/g, '')}`;

/** The letter's HTML. sig: [{label, name, url|null}] */
export function letterHtml({ kind, s, year, today, sc, sig }, { demo = false } = {}) {
  const k = KINDS[kind];
  const ref = letterRef(kind, year, s.admissionNo, today);
  const body = kind === 'bonafide'
    ? `<p>This is to certify that <strong>${esc(s.name)}</strong>${s.admissionNo ? `, admission number ${esc(s.admissionNo)}` : ''}${s.dob ? `, born on ${fdate(s.dob)}` : ''}, is a student of this school, studying in <strong>${esc(s.programName)}</strong> in the academic year <strong>${esc(year || DASH)}</strong>.</p>
       <p>This certificate is issued on request.</p>`
    : `<p>This is to certify that <strong>${esc(s.name)}</strong> was a student of this school. The school’s records show:</p>
       <table class="letter-t"><tbody>
         <tr><th>Admission number</th><td>${esc(s.admissionNo || DASH)}</td></tr>
         <tr><th>Date of birth</th><td>${fdate(s.dob)}</td></tr>
         <tr><th>Date joined</th><td>Not recorded</td></tr>
         <tr><th>Date left</th><td>${fdate(s.leftOn)}</td></tr>
         <tr><th>Last programme</th><td>${esc(s.programName || DASH)}</td></tr></tbody></table>
       <p>We wish the child well.</p>`;
  const contact = [sc.address, sc.phones.join(' / '), sc.email, sc.website].filter(Boolean).map((x) => esc(x)).join(' &middot; ');
  return `<article class="letter" aria-label="${esc(k.title)} for ${esc(s.name)}">
    ${demo ? '<div class="stamp">DEMO &mdash; NOT A REAL CERTIFICATE</div>' : ''}
    <header class="letter-head">${sc.name ? `<div class="letter-school">${esc(sc.name)}</div>` : ''}${contact ? `<div class="letter-contact">${contact}</div>` : ''}</header>
    <div class="row between letter-meta"><span>Ref: ${esc(ref)}</span><span>Date: ${fdate(today)}</span></div>
    <h1 class="letter-title">${esc(k.title)}</h1>
    ${body}
    <div class="letter-sign">${sig.map((x) => `<div class="letter-signer"><div class="letter-sigimg">${x.url ? `<img src="${esc(x.url)}" alt="Signature of ${esc(x.name || x.label)}">` : ''}</div><div>${esc(x.name || '')}</div><small>${esc(x.label)}</small></div>`).join('')}</div>
  </article>`;
}

export async function render(ctx) {
  const { api, persona, params } = ctx;
  const style = document.createElement('style');
  style.textContent = '@page { size: A4; margin: 18mm; }';
  document.head.appendChild(style);
  ctx.cleanup(() => style.remove());
  if (persona.role !== 'admin') { ctx.el.innerHTML = empty('Not available', 'Letters are issued by the principal.'); return; }
  const kind = KINDS[params.kind] ? params.kind : null;
  if (!kind) { ctx.el.innerHTML = empty('Unknown letter'); return; }
  let s;
  try { s = await api.people.student(params.id); } catch (e) { ctx.el.innerHTML = empty('Child not found'); return; }
  const back = `<p class="no-print"><a class="btn" href="${esc(ctx.href(`/people/${s.id}`))}">&larr; Back to ${esc(s.name)}</a></p>`;
  if (kind === 'leaving' && !(s.status === 'left' && s.leftOn)) {
    ctx.el.innerHTML = `${empty('No leaving certificate', s.status === 'left' ? 'This child has left but no leaving date is recorded. Set the leaving date on the child’s page first.' : 'A leaving certificate is only for a child who has left the school.')}${back}`;
    return;
  }
  if (kind === 'bonafide' && s.status !== 'active') {
    ctx.el.innerHTML = `${empty('No bonafide certificate', 'This child has left the school; issue a leaving certificate instead.')}${back}`;
    return;
  }
  const today = todayISO();
  const [sc, years, sigs] = await Promise.all([schoolInfo(api), api.calendar.academicYears().catch(() => []), api.signatures.list().catch(() => [])]);
  const on = kind === 'leaving' ? s.leftOn : today;
  const year = (years.find((y) => y.startDate <= on && on <= y.endDate) || {}).label || '';
  const mine = sigs.find((x) => x.owner?.kind === 'staff' && x.owner.staffId === persona.staffId);
  const director = sigs.find((x) => x.owner?.kind === 'director');
  const urls = [];
  ctx.cleanup(() => urls.forEach((u) => URL.revokeObjectURL(u)));
  const urlOf = async (row) => {
    if (!row?.signature || typeof URL?.createObjectURL !== 'function') return null;
    try { const u = URL.createObjectURL(await api.signatures.blob(row.signature.id)); urls.push(u); return u; } catch (e) { return null; }
  };
  const sig = [
    { label: 'Principal', name: mine?.name || '', url: await urlOf(mine) },
    { label: 'Director', name: sc.directorName || director?.name || '', url: await urlOf(director) },
  ];
  const missing = sig.filter((x) => !x.url).map((x) => x.label.toLowerCase());
  ctx.el.innerHTML = `<div class="no-print stack" style="max-width:794px;margin:0 auto 12px">
      <div class="row between"><a class="btn" href="${esc(ctx.href(`/people/${s.id}`))}">&larr; Back</a><button class="btn primary" id="lt-print">Print / Save as PDF</button></div>
      ${!sc.name || (!sc.address && !sc.phones.length) ? banner('warn', 'Part of the letterhead is not set and is left out. Set it in Settings &gt; School details.') : ''}
      ${missing.length ? banner('info', `No signature on file for the ${esc(missing.join(' and '))}: the letter leaves a line to sign by hand. Signatures are added on Progress Reports &gt; Signatures.`) : ''}
      <small>The reference number is made from the letter type, year, admission number and today’s date; it is not stored.</small></div>
    ${letterHtml({ kind, s, year, today, sc, sig }, { demo: !isRealMode() })}`;
  ctx.el.querySelector('#lt-print').addEventListener('click', () => window.print());
}
