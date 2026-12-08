// Permission slips and RSVP (Phase 5). The principal asks the whole school or programmes; a teacher their own
// programmes. Kind: permission (Yes / No per child) or RSVP (how many will attend). Staff read the per-child table
// (yes / no / no reply, with the family's phone as a tel: link for no reply; no messaging apps) and print it. A parent
// answers per child and may change the answer until the reply-by date. Every value is escaped.
import { todayISO } from '../../domain/dates.js';
import { esc, empty, pageHead, fdate, fdatetime, badge, options, formModal, attempt, toast, DASH } from '../components.js';

const field = (label, inner, help = '') => `<label class="field"><span class="lbl">${esc(label)}</span>${inner}${help ? `<span class="help">${esc(help)}</span>` : ''}</label>`;
const telHref = (phone) => `tel:${String(phone).replace(/[^+\d]/g, '')}`;

async function createForm(ctx) {
  const [programs, kinds] = await Promise.all([ctx.api.people.programs(), ctx.api.slips.kinds()]);
  const teacher = ctx.persona.role === 'teacher';
  const progs = programs.filter((p) => !teacher || (ctx.persona.programIds || []).includes(p.id));
  return formModal({
    title: 'Ask families', submitLabel: 'Send',
    fieldsHtml: `${field('Title', '<input name="title" maxlength="120" required>')}
      ${field('Details', '<textarea name="details" rows="3" maxlength="1000"></textarea>')}
      <div class="grid cols-2">${field('Kind', `<select name="kind" required>${options(kinds.map((k) => ({ value: k.key, label: k.label })), 'permission')}</select>`)}
      ${field('Event date (optional)', '<input type="date" name="eventDate">')}
      ${field('Reply by', `<input type="date" name="replyBy" required min="${esc(todayISO())}">`)}</div>
      ${field('Who is asked', `<select name="programIds" multiple size="${esc(Math.min(progs.length, 5))}">${options(progs.map((p) => ({ value: p.id, label: p.name })), '')}</select>`,
        teacher ? 'Your programmes.' : 'Choose none for the whole school.')}`,
    onSubmit: (v) => ctx.api.slips.create({ title: v.title, details: v.details || '', kind: v.kind, eventDate: v.eventDate || null, replyBy: v.replyBy,
      programIds: [].concat(v.programIds || []) }),
  });
}

const answerText = (r, kind) => (!r.at ? 'No reply' : kind === 'permission' ? (r.answer === 'yes' ? 'Yes' : 'No') : `${r.attending} attending`);

async function table(ctx) {
  const t = await ctx.api.slips.table(ctx.query.id);
  const s = t.slip;
  ctx.el.innerHTML = `${pageHead(s.title, `${s.kindLabel} · ${s.audience} · reply by ${fdate(s.replyBy)}`,
    `<a class="btn sm ghost no-print" href="${esc(ctx.href('/slips'))}">&larr; Requests</a><button class="btn sm no-print" data-act="print">Print</button>`)}
    ${s.details ? `<p>${esc(s.details)}</p>` : ''}
    <p><strong>${esc(t.counts.replied)} of ${esc(t.counts.children)} replied</strong>${s.kind === 'permission' ? ` &middot; Yes ${esc(t.counts.yes)} &middot; No ${esc(t.counts.no)}` : ` &middot; ${esc(t.counts.attending)} attending`} &middot; No reply ${esc(t.counts.noReply)}</p>
    ${t.rows.length ? `<table class="table"><thead><tr><th scope="col">Child</th><th scope="col">Programme</th><th scope="col">Answer</th><th scope="col">Note</th><th scope="col">Family</th></tr></thead><tbody>
      ${t.rows.map((r) => `<tr><th scope="row">${esc(r.studentName)}</th><td>${esc(r.programName)}</td>
        <td>${r.at ? badge(answerText(r, s.kind), r.answer === 'no' ? 'bad' : 'ok') : badge('No reply', 'warn')}</td><td>${esc(r.note || '')}</td>
        <td>${r.at ? `<small>${esc(r.guardianName || DASH)}, ${esc(fdatetime(r.at))}</small>` : r.phones.map((ph) => `<a href="${esc(telHref(ph.phone))}">${esc(ph.name)}: ${esc(ph.phone)}</a>`).join('<br>') || DASH}</td></tr>`).join('')}
      </tbody></table>` : empty('No children are asked', '')}`;
  ctx.el.addEventListener('click', (e) => { if (e.target.closest('[data-act="print"]')) window.print(); });
}

async function staffList(ctx) {
  const rows = await ctx.api.slips.list();
  ctx.el.innerHTML = `${pageHead('Permission slips and RSVP', 'Ask families; see who answered', '<button class="btn primary" data-act="new">Ask families</button>')}
    ${rows.length ? `<ul class="list card-list">${rows.map((s) => `<li><div class="row between"><a href="${esc(ctx.href('/slips', { id: s.id }))}" style="text-decoration:none;color:inherit"><div class="item-title">${esc(s.title)}</div>
      <small>${esc(s.kindLabel)} &middot; ${esc(s.audience)} &middot; reply by ${esc(fdate(s.replyBy))}${s.eventDate ? ` &middot; event ${esc(fdate(s.eventDate))}` : ''}</small></a>
      <div class="row" style="gap:6px">${badge(`${s.counts.replied}/${s.counts.children} replied`, s.counts.noReply ? 'warn' : 'ok')}${s.open ? '' : badge('Closed', 'mute')}
      ${s.canClose ? `<button class="btn sm" data-close="${esc(s.id)}" aria-label="${esc(`Close ${s.title}`)}">Close</button>` : ''}</div></div></li>`).join('')}</ul>`
    : empty('No requests yet', 'Use "Ask families" for a permission slip or an RSVP.')}`;
  ctx.el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="new"]') && await createForm(ctx)) { toast('Sent'); ctx.rerender(); }
    const id = e.target.closest('[data-close]')?.dataset.close;
    if (id && (await attempt(() => ctx.api.slips.close(id), 'Closed')).ok) ctx.rerender();
  });
}

async function parentList(ctx) {
  const rows = await ctx.api.slips.list();
  ctx.el.innerHTML = `${pageHead('Permission slips and RSVP', 'Answer for each child')}
    <div class="stack">${rows.map((s) => `<div class="card stack"><div class="row between"><div><div class="item-title">${esc(s.title)}</div>
      <small>${s.eventDate ? `Event ${esc(fdate(s.eventDate))} &middot; ` : ''}reply by ${esc(fdate(s.replyBy))}</small></div>${s.open ? '' : badge('Closed', 'mute')}</div>
      ${s.details ? `<div>${esc(s.details)}</div>` : ''}
      ${s.children.map((c) => `<div class="row between"><span><strong>${esc(c.firstName)}</strong>: ${c.reply ? esc(answerText(c.reply, s.kind)) : 'not answered'}</span>
        ${s.open ? (s.kind === 'permission'
          ? `<span class="row" style="gap:6px"><button class="btn sm${c.reply?.answer === 'yes' ? ' primary' : ''}" data-slip="${esc(s.id)}" data-child="${esc(c.studentId)}" data-answer="yes" aria-label="${esc(`Yes for ${c.firstName}`)}" aria-pressed="${c.reply?.answer === 'yes'}">Yes</button>
             <button class="btn sm${c.reply?.answer === 'no' ? ' primary' : ''}" data-slip="${esc(s.id)}" data-child="${esc(c.studentId)}" data-answer="no" aria-label="${esc(`No for ${c.firstName}`)}" aria-pressed="${c.reply?.answer === 'no'}">No</button></span>`
          : `<button class="btn sm" data-slip="${esc(s.id)}" data-child="${esc(c.studentId)}" data-rsvp="1" aria-label="${esc(`${c.reply ? 'Change' : 'Reply'} for ${c.firstName}`)}">${c.reply ? 'Change' : 'Reply'}</button>`) : ''}</div>`).join('')}</div>`).join('')
    || empty('Nothing to answer', 'Requests from the school for your children show here.')}</div>`;
  ctx.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-slip]');
    if (!b) return;
    const { slip, child, answer } = b.dataset;
    if (answer && (await attempt(() => ctx.api.slips.reply({ slipId: slip, studentId: child, answer }), 'Answer saved')).ok) ctx.rerender();
    if (b.dataset.rsvp && await formModal({ title: 'How many will attend?', submitLabel: 'Save',
      fieldsHtml: `${field('Number attending', '<input type="number" name="attending" min="0" max="10" step="1" required value="1">')}${field('Note (optional)', '<input name="note" maxlength="200">')}`,
      onSubmit: (v) => ctx.api.slips.reply({ slipId: slip, studentId: child, attending: Number(v.attending), note: v.note || '' }) })) { toast('Answer saved'); ctx.rerender(); }
  });
}

export async function render(ctx) {
  if (ctx.persona.role === 'parent') return parentList(ctx);
  if (ctx.query.id) {
    const r = await attempt(() => table(ctx));
    if (!r.ok) ctx.el.innerHTML = empty('Request not found', '');
    return;
  }
  return staffList(ctx);
}
