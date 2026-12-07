// Analytics (Phase 4): the principal's figures for one academic year from the app's own records, month by month:
// enrolment, attendance, fees, staff leave and documents, learning. The accountant sees the fee part only (the api
// returns the other sections as null). Charts are plain inline SVG bars drawn here, coloured with app.css tokens, each
// followed by the same figures as a table (open "Show as a table"; screen readers read the table, the SVG is hidden from
// them). Money is integer paise shown with formatPaise; percentages arrive as basis points. Every value goes through esc().
import { MONTHS } from '../../domain/dates.js';
import { esc, money, fdate, badge, empty, pageHead, options, DASH } from '../components.js';
import { AREA_LABEL } from '../learn-labels.js';
import { LEVEL_LABEL } from '../eval-labels.js';

const monthLabel = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const monthShort = (m) => MONTHS[Number(m.slice(5, 7)) - 1];
const pct = (b) => (b === null || b === undefined ? DASH : `${(b / 100).toFixed(1)}%`);
const SERIES = ['var(--clay)', 'var(--sky)', 'var(--peach)', 'var(--sage)', 'var(--bark)'];
const AGE = [['notDue', 'Not yet due'], ['d0to30', '0–30 days late'], ['d31to60', '31–60 days late'], ['d61to90', '61–90 days late'], ['over90', 'Over 90 days late']];

/**
 * Grouped bar chart as inline SVG. rows: [{label, values:[number|null], focus?}], series: [{name}] (one colour each).
 * The SVG is decorative for assistive technology (aria-hidden); the table that follows carries the figures.
 */
export function barChart(rows, series, { fmt = String, max = null, title } = {}) {
  const W = 360, H = 170, top = 12, bottom = 26, left = 6;
  const top1 = Math.max(1, max ?? Math.max(0, ...rows.flatMap((r) => r.values.map((v) => v || 0))));
  const slot = (W - left) / Math.max(1, rows.length);
  const bw = Math.max(2, Math.min(18, (slot - 4) / series.length));
  const ph = H - top - bottom;
  const bars = rows.map((r, i) => {
    const x0 = left + i * slot + (slot - bw * series.length) / 2;
    const focus = r.focus ? `<rect x="${(left + i * slot).toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${H - bottom + 4}" style="fill:var(--tint)"/>` : '';
    return `${focus}${r.values.map((v, j) => {
      const h = v ? Math.max(1, (v / top1) * ph) : 0;
      return h ? `<rect x="${(x0 + j * bw).toFixed(1)}" y="${(top + ph - h).toFixed(1)}" width="${(bw - 1).toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" style="fill:${SERIES[j % SERIES.length]}"/>` : '';
    }).join('')}<text x="${(left + i * slot + slot / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" style="font-size:10px;fill:var(--ink-soft)">${esc(r.short ?? r.label)}</text>`;
  }).join('');
  const legend = series.length > 1 ? `<div class="row" style="gap:12px;font-size:.82rem;margin-top:4px">${series.map((s, j) => `<span><span aria-hidden="true" style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${SERIES[j % SERIES.length]};margin-right:4px"></span>${esc(s.name)}</span>`).join('')}</div>` : '';
  const table = `<details style="margin-top:6px"><summary>Show as a table${title ? `: ${esc(title)}` : ''}</summary><div class="tablewrap"><table>
    <thead><tr><th>Month</th>${series.map((s) => `<th class="num">${esc(s.name)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${esc(r.label)}</td>${r.values.map((v) => `<td class="num">${v === null || v === undefined ? DASH : esc(fmt(v))}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  return `<figure class="chart" style="margin:0"><svg viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="none" aria-hidden="true" focusable="false" style="display:block;max-width:100%;height:auto">
    <line x1="${left}" x2="${W}" y1="${top + ph}" y2="${top + ph}" style="stroke:var(--line)"/>${bars}</svg>${legend}${table}</figure>`;
}

const kpi = (label, value, kind = '') => `<div class="kpi ${esc(kind)}"><div class="l">${esc(label)}</div><div class="v">${esc(value)}</div></div>`;

export async function render(ctx) {
  const { api, persona, query } = ctx;
  if (!['admin', 'accountant'].includes(persona.role)) { ctx.el.innerHTML = empty('Not available', 'Analytics is for the principal (the accountant sees the fee figures).'); return; }
  const years = await api.calendar.academicYears();
  const ayId = years.some((y) => y.id === query.ay) ? query.ay : undefined;
  const d = await api.analytics.dashboard({ academicYearId: ayId });
  const thisMonth = d.today.slice(0, 7);
  const shown = d.months.filter((m) => m <= thisMonth);
  const months = shown.length ? shown : d.months.slice(0, 1);
  const month = months.includes(query.month) ? query.month : months[months.length - 1];
  const admin = persona.role === 'admin';

  const head = pageHead('Analytics', `${d.academicYearLabel} · from the app’s own records · ${admin ? 'principal' : 'fee figures only'}`);
  const pickers = `<div class="row" style="margin-bottom:12px;gap:8px">
    <label class="field" style="margin:0"><span class="lbl">Academic year</span><select id="an-ay">${options(years.map((y) => ({ value: y.id, label: y.label || y.id })), d.academicYearId)}</select></label>
    <label class="field" style="margin:0"><span class="lbl">Month</span><select id="an-month">${options(months.map((m) => ({ value: m, label: monthLabel(m) })), month)}</select></label></div>`;

  const parts = [];
  // ---- at a glance (the chosen month)
  const f = d.fees, fm = f.months.find((x) => x.month === month) || { invoicedPaise: 0, receivedPaise: 0 };
  const glance = [];
  if (d.attendance) {
    const tot = d.attendance.byProgram.reduce((a, p) => { const c = p.months.find((x) => x.month === month); return c ? { p: a.p + c.present + c.late, m: a.m + c.marked } : a; }, { p: 0, m: 0 });
    glance.push(kpi('Attendance', tot.m ? pct(Math.round((tot.p * 10000) / tot.m)) : DASH));
  }
  glance.push(kpi('Invoiced', money(fm.invoicedPaise)), kpi('Received', money(fm.receivedPaise)));
  if (d.staff) glance.push(kpi('Staff leave days', String(d.staff.leaveByMonth.find((x) => x.month === month)?.days ?? 0)));
  if (d.learning) glance.push(kpi('Observations', String(d.learning.byProgram.reduce((n, p) => n + (p.months.find((x) => x.month === month)?.count || 0), 0))));
  parts.push(`<section class="card stack" aria-labelledby="an-glance"><h2 id="an-glance">${esc(monthLabel(month))} at a glance</h2><div class="grid cols-3">${glance.join('')}</div></section>`);

  // ---- enrolment
  if (d.enrolment) {
    const e = d.enrolment;
    const levelText = (lv) => Object.entries(lv).map(([k, n]) => `${k === 'notSet' ? 'level not set' : LEVEL_LABEL[k] || k}: ${n}`).join(', ');
    parts.push(`<section class="card stack" aria-labelledby="an-enr"><h2 id="an-enr">Enrolment</h2>
      <div class="tablewrap"><table><thead><tr><th>Programme</th><th class="num">Attending</th><th>By level</th></tr></thead><tbody>
        ${e.byProgram.map((p) => `<tr><td>${esc(p.programName)}</td><td class="num">${esc(p.active)}</td><td>${esc(levelText(p.levels) || DASH)}</td></tr>`).join('')}
        <tr><th>All programmes</th><th class="num">${esc(e.totalActive)}</th><td></td></tr></tbody></table></div>
      <p><strong>Left this year:</strong> ${e.leavers.length ? e.leavers.map((s) => `<a href="${esc(ctx.href(`/people/${s.studentId}`))}">${esc(s.name)}</a> (${esc(s.programName)}, ${fdate(s.leftOn)})`).join('; ') : 'none'}.
        ${e.leftNoDate ? ` ${esc(e.leftNoDate)} more left without a leaving date and are not counted.` : ''}</p>
      <small class="muted">Joined this year: not shown. The app does not store the date a child joined, so it is not counted or guessed.</small></section>`);
  }

  // ---- attendance
  if (d.attendance) {
    const a = d.attendance;
    const rows = months.map((m) => ({ label: monthLabel(m), short: monthShort(m), focus: m === month, values: a.byProgram.map((p) => p.months.find((x) => x.month === m)?.presentBp ?? null) }));
    parts.push(`<section class="card stack" aria-labelledby="an-att"><h2 id="an-att">Attendance: % present by month</h2>
      ${a.byProgram.length ? barChart(rows, a.byProgram.map((p) => ({ name: p.programName })), { fmt: pct, max: 10000, title: '% present' }) : empty('No children attending')}
      <small class="muted">Present and late count as present, over the days marked on the programme’s working days; unmarked days are left out.</small>
      <h3>Below ${esc(pct(a.thresholdBp))} this term</h3>
      <small class="muted">${esc(a.term.label)}: ${fdate(a.term.from)} to ${fdate(a.term.to)} (a term starts on its fee instalment’s due date).</small>
      ${a.below.length ? `<ul class="list">${a.below.map((s) => `<li><div class="row between"><div>${admin ? `<a href="${esc(ctx.href(`/people/${s.studentId}`))}">${esc(s.name)}</a>` : esc(s.name)} <small>${esc(s.programName)}</small></div>
        <div>${badge(pct(s.presentBp), 'warn')} <small>${esc(s.present)} of ${esc(s.marked)} days</small></div></div></li>`).join('')}</ul>` : '<p>No child is below the line this term.</p>'}</section>`);
  }

  // ---- fees
  {
    const rows = f.months.filter((x) => !x.outsideYear ? months.includes(x.month) : true).map((x) => ({ label: monthLabel(x.month), short: monthShort(x.month), focus: x.month === month, values: [x.invoicedPaise, x.receivedPaise] }));
    const ageMax = Math.max(1, ...AGE.map(([k]) => f.ageing[k].balancePaise));
    parts.push(`<section class="card stack" aria-labelledby="an-fees"><h2 id="an-fees">Fees: invoiced and received</h2>
      ${barChart(rows, [{ name: 'Invoiced' }, { name: 'Received' }], { fmt: money, title: 'fees by month' })}
      <div class="grid cols-3">${kpi('Invoiced this year', money(f.totals.invoicedPaise))}${kpi('Received this year', money(f.totals.receivedPaise))}${kpi('Outstanding', money(f.totals.openPaise), f.totals.openPaise ? 'bad' : 'good')}</div>
      <small class="muted">Invoiced is after concessions, by the invoice’s issue month; received is money paid in (credit transfers left out), by payment date. These totals equal the Dues summary and Outstanding reports.</small>
      <h3>Outstanding by age</h3>
      <div class="tablewrap"><table><thead><tr><th>Days past due</th><th class="num">Invoices</th><th class="num">Balance</th><th aria-hidden="true" style="width:35%"></th></tr></thead><tbody>
        ${AGE.map(([k, l]) => `<tr><td>${esc(l)}</td><td class="num">${esc(f.ageing[k].invoices)}</td><td class="num">${esc(money(f.ageing[k].balancePaise))}</td>
          <td aria-hidden="true"><svg viewBox="0 0 100 8" width="100%" height="8" preserveAspectRatio="none" focusable="false"><rect x="0" y="0" height="8" rx="2" width="${((f.ageing[k].balancePaise / ageMax) * 100).toFixed(1)}" style="fill:${k === 'notDue' ? 'var(--sage)' : 'var(--berry)'}"/></svg></td></tr>`).join('')}
      </tbody></table></div>
      <p><a href="${esc(ctx.href('/reports'))}">Open the fee reports</a></p></section>`);
  }

  // ---- staff
  let docs = null;
  if (d.staff) {
    docs = await api.staffDocs.list({}).catch(() => null);
    const rows = months.map((m) => ({ label: monthLabel(m), short: monthShort(m), focus: m === month, values: [d.staff.leaveByMonth.find((x) => x.month === m)?.days ?? 0] }));
    const due = docs ? docs.rows.filter((x) => x.state === 'expired' || x.state === 'expiring') : [];
    parts.push(`<section class="card stack" aria-labelledby="an-staff"><h2 id="an-staff">Staff: approved leave days</h2>
      ${barChart(rows, [{ name: 'Leave days' }], { title: 'leave days' })}
      <small class="muted">Working days of approved leave, in the month they fall; ${esc(d.staff.leaveDaysTotal)} in the year.</small>
      <h3>Documents expired or expiring</h3>
      ${!docs ? '<p>Staff documents could not be read.</p>' : due.length || docs.missing.length ? `<ul class="list">${due.map((x) => `<li><div class="row between"><span>${esc(x.staffName)} &middot; ${esc(x.typeLabel)}</span>${badge(x.state === 'expired' ? `Expired ${fdate(x.expiresOn)}` : `Expires ${fdate(x.expiresOn)}`, x.state === 'expired' ? 'bad' : 'warn')}</div></li>`).join('')}
        ${docs.missing.map((x) => `<li><div class="row between"><span>${esc(x.staffName)} &middot; ${esc(x.typeLabel)}</span>${badge('Not on file', 'warn')}</div></li>`).join('')}</ul>` : '<p>Nothing expired or expiring.</p>'}
      <p><a href="${esc(ctx.href('/staff-documents'))}">Staff documents</a> &middot; <a href="${esc(ctx.href('/staff-leave'))}">Staff leave</a></p></section>`);
  }

  // ---- learning
  if (d.learning) {
    const l = d.learning;
    const rows = months.map((m) => ({ label: monthLabel(m), short: monthShort(m), focus: m === month, values: l.byProgram.map((p) => p.months.find((x) => x.month === m)?.count ?? 0) }));
    const classes = await Promise.all(l.byProgram.map((p) => api.learning.nextLessonsForClass(p.programId).then((c) => ({ p, c })).catch(() => ({ p, c: null }))));
    const students = await api.people.students();
    const nameOf = new Map(students.map((s) => [s.id, s.name]));
    const notSeen = classes.map(({ p, c }) => {
      if (!c) return `<li>${esc(p.programName)}: could not be read</li>`;
      const by = new Map();
      for (const n of c.notSeen) by.set(n.studentId, [...(by.get(n.studentId) || []), AREA_LABEL[n.area] || n.area]);
      return by.size ? `<li><strong>${esc(p.programName)}</strong>: ${[...by.entries()].map(([id, areas]) => `${esc(nameOf.get(id) || DASH)} (${esc(areas.join(', '))})`).join('; ')}</li>` : `<li><strong>${esc(p.programName)}</strong>: every child seen recently</li>`;
    }).join('');
    parts.push(`<section class="card stack" aria-labelledby="an-learn"><h2 id="an-learn">Learning: observations recorded</h2>
      ${barChart(rows, l.byProgram.map((p) => ({ name: p.programName })), { title: 'observations' })}
      <h3>Children not seen recently, by area</h3><ul class="list">${notSeen}</ul>
      <small class="muted">From Learning &gt; Next lessons (no lesson recorded in an area for a while). The real app holds staff observations of the last 120 days.</small></section>`);
  }

  ctx.el.innerHTML = `${head}${pickers}<div class="stack">${parts.join('')}</div>`;
  ctx.el.querySelector('#an-ay').addEventListener('change', (e) => ctx.setQuery({ ay: e.target.value, month: '' }));
  ctx.el.querySelector('#an-month').addEventListener('change', (e) => ctx.setQuery({ ...query, month: e.target.value }));
}
