// Admissions (Phase 4): enquiries the office records from phone calls and walk-ins (no public form), each enquiry's
// activity log and status, and the waitlist with the seats of each programme. The principal and the accountant only.
// "Admit" adds the child through the existing people.addStudent (principal) and links the enquiry, which then keeps only
// that link. The rules (pipeline, waitlist order, what is kept and for how long) live in the domain; every value is escaped.
import { esc, empty, pageHead, fdate, fdatetime, badge, banner, options, formModal, attempt, toast, DASH } from '../components.js';

const field = (label, inner, help = '') => `<label class="field"><span class="lbl">${esc(label)}</span>${inner}${help ? `<span class="help">${esc(help)}</span>` : ''}</label>`;
const STATUS_KIND = { new: 'warn', contacted: 'info', visitBooked: 'info', visited: 'info', offered: 'ok', waitlisted: 'warn', admitted: 'ok', declined: 'mute', withdrawn: 'mute' };
const statusBadge = (e) => badge(e.statusLabel, STATUS_KIND[e.status] || '');
const monthText = (ym) => { const [y, m] = String(ym || '').split('-'); return y && m ? fdate(`${y}-${m}-01`).replace(/^01[- ]/, '') : DASH; };

async function enquiryForm(ctx, row = null) {
  const [programs, sources] = await Promise.all([ctx.api.people.programs(), ctx.api.admissions.sources()]);
  return formModal({
    title: row ? 'Edit the enquiry' : 'Add an enquiry', submitLabel: row ? 'Save' : 'Add',
    fieldsHtml: `<div class="grid cols-2">${field("Enquirer's name", `<input name="enquirerName" maxlength="80" required value="${esc(row?.enquirerName ?? '')}">`)}
      ${field('Relationship to the child', `<input name="relationship" maxlength="40" required value="${esc(row?.relationship ?? '')}" placeholder="Mother, father, grandparent...">`)}
      ${field('Mobile number', `<input name="phone" inputmode="tel" maxlength="20" required value="${esc(row?.phone ?? '')}">`)}
      ${field('Email (optional)', `<input name="email" type="email" maxlength="120" value="${esc(row?.email ?? '')}">`)}
      ${field("Child's first name", `<input name="childFirstName" maxlength="40" required value="${esc(row?.childFirstName ?? '')}">`)}
      ${field("Child's date of birth", `<input type="date" name="childDob" required value="${esc(row?.childDob ?? '')}">`)}
      ${field('Programme wanted', `<select name="programId" required>${options(programs.filter((p) => p.active !== false).map((p) => ({ value: p.id, label: p.name })), row?.programId, { blank: 'Choose...' })}</select>`)}
      ${field('Start month wanted', `<input type="month" name="startMonth" required value="${esc(row?.startMonth ?? '')}">`)}
      ${field('How they heard of us', `<select name="source" required>${options(sources.map((s) => ({ value: s.key, label: s.label })), row?.source, { blank: 'Choose...' })}</select>`)}
      ${row ? '' : field('Enquiry date', '<input type="date" name="enquiredOn">', 'Leave blank for today.')}</div>
      ${field('Notes', `<textarea name="notes" maxlength="500">${esc(row?.notes ?? '')}</textarea>`, 'Only what the office needs to answer the enquiry.')}`,
    onSubmit: (v) => ctx.api.admissions.save({ ...(row ? { id: row.id } : {}), enquirerName: v.enquirerName, relationship: v.relationship, phone: v.phone, email: v.email || '',
      childFirstName: v.childFirstName, childDob: v.childDob, programId: v.programId, startMonth: v.startMonth, source: v.source, notes: v.notes || '',
      ...(!row && v.enquiredOn ? { enquiredOn: v.enquiredOn } : {}) }),
  });
}

async function list(ctx) {
  const q = ctx.query;
  const [rows, statuses, programs] = await Promise.all([
    ctx.api.admissions.list({ status: q.status || undefined, programId: q.program || undefined, startMonth: q.month || undefined }),
    ctx.api.admissions.statuses(), ctx.api.people.programs(),
  ]);
  const statusOpts = [{ value: 'open', label: 'All open' }, ...statuses.map((s) => ({ value: s.key, label: s.label }))];
  ctx.el.innerHTML = `${pageHead('Admissions', 'Enquiries from phone calls and walk-ins', '<button class="btn primary" data-act="add">Add an enquiry</button>')}
    <div class="seg" style="margin-bottom:14px"><a href="${esc(ctx.href('/admissions'))}" aria-current="page">Enquiries</a><a href="${esc(ctx.href('/admissions', { view: 'waitlist' }))}">Waitlist and seats</a></div>
    <div class="row" style="flex-wrap:wrap;gap:8px;margin-bottom:12px">
      <select data-filter="status" aria-label="Status">${options(statusOpts, q.status, { blank: 'Every status' })}</select>
      <select data-filter="program" aria-label="Programme">${options(programs.map((p) => ({ value: p.id, label: p.name })), q.program, { blank: 'Every programme' })}</select>
      <input type="month" data-filter="month" aria-label="Start month" value="${esc(q.month || '')}"></div>
    ${rows.length ? `<ul class="list card-list">${rows.map((e) => `<li><a class="row between" href="${esc(ctx.href('/admissions', { id: e.id }))}" style="text-decoration:none;color:inherit"><div>
        <div class="item-title">${esc(e.status === 'admitted' ? e.studentName || DASH : e.childFirstName)} &middot; ${esc(e.programName)}</div>
        <small>${e.status === 'admitted' ? 'Admitted' : `${esc(e.enquirerName)} (${esc(e.relationship)})`} &middot; start ${esc(monthText(e.startMonth))} &middot; enquired ${esc(fdate(e.enquiredOn))} &middot; ${esc(e.sourceLabel)}</small>
        ${e.status === 'visitBooked' && e.visitDate ? `<div><small>Visit ${esc(fdate(e.visitDate))} at ${esc(e.visitTime)}</small></div>` : ''}</div>
      ${statusBadge(e)}</a></li>`).join('')}</ul>`
    : empty('No enquiries', q.status || q.program || q.month ? 'Nothing matches these filters.' : 'Use "Add an enquiry" when a family calls or walks in.')}`;
  ctx.el.addEventListener('change', (e) => { const k = e.target.dataset?.filter; if (k) ctx.setQuery({ [k]: e.target.value || undefined }); });
  ctx.el.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-act="add"]')) return;
    if (await enquiryForm(ctx)) { toast('Enquiry added'); ctx.rerender(); }
  });
}

async function waitlistView(ctx) {
  const seats = await ctx.api.admissions.seats();
  const lists = await Promise.all(seats.map((s) => ctx.api.admissions.waitlist({ programId: s.programId, startMonth: ctx.query.month || undefined })));
  const num = (n) => (n == null ? DASH : String(n));
  ctx.el.innerHTML = `${pageHead('Admissions', 'Waitlist and seats')}
    <div class="seg" style="margin-bottom:14px"><a href="${esc(ctx.href('/admissions'))}">Enquiries</a><a href="${esc(ctx.href('/admissions', { view: 'waitlist' }))}" aria-current="page">Waitlist and seats</a></div>
    <div class="row" style="margin-bottom:12px"><input type="month" data-filter="month" aria-label="Start month" value="${esc(ctx.query.month || '')}"><small class="muted">Waitlist for one start month (blank: every month)</small></div>
    <div class="card"><table class="table"><thead><tr><th>Programme</th><th>Seats</th><th>Children now</th><th>Seats offered</th><th>Waitlisted</th><th>Free</th></tr></thead>
      <tbody>${seats.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(num(s.capacity))}</td><td>${esc(s.active)}</td><td>${esc(s.offered)}</td><td>${esc(s.waitlisted)}</td><td>${s.free == null ? '<small>Seats not set</small>' : esc(s.free)}</td></tr>`).join('')}</tbody></table>
      <small class="muted">The principal sets the seats of each programme under Staff, classes &amp; routes.</small></div>
    ${seats.map((s, i) => `<h2 style="margin-top:18px">${esc(s.name)}</h2>${lists[i].length ? `<ol class="list card-list">${lists[i].map((e) => `<li><a class="row between" href="${esc(ctx.href('/admissions', { id: e.id }))}" style="text-decoration:none;color:inherit"><div>
        <div class="item-title">${esc(e.position)}. ${esc(e.childFirstName)}</div><small>start ${esc(monthText(e.startMonth))} &middot; enquired ${esc(fdate(e.enquiredOn))}</small></div>${badge(`Position ${e.position}`, 'warn')}</a></li>`).join('')}</ol>`
      : '<p class="muted">No one waitlisted.</p>'}`).join('')}`;
  ctx.el.addEventListener('change', (e) => { if (e.target.dataset?.filter === 'month') ctx.setQuery({ month: e.target.value || undefined }); });
}

async function statusForm(ctx, e, statuses) {
  const choices = statuses.filter((s) => s.key !== 'admitted');
  return formModal({
    title: 'Change the status', submitLabel: 'Save',
    fieldsHtml: `${field('Status', `<select name="status" required>${options(choices.map((s) => ({ value: s.key, label: s.label })), e.status)}</select>`)}
      <div class="grid cols-2">${field('Visit date', `<input type="date" name="visitDate" value="${esc(e.visitDate ?? '')}">`, 'Only for "Visit booked".')}${field('Visit time', `<input type="time" name="visitTime" value="${esc(e.visitTime ?? '')}">`)}</div>
      ${field('Note (optional)', '<input name="note" maxlength="500">')}`,
    onSubmit: (v) => ctx.api.admissions.setStatus(e.id, { status: v.status, ...(v.status === 'visitBooked' ? { visitDate: v.visitDate, visitTime: v.visitTime } : {}), note: v.note || '' }),
  });
}

function activityForm(ctx, e, kinds) {
  return formModal({
    title: 'Add to the log', submitLabel: 'Add',
    fieldsHtml: `<div class="grid cols-2">${field('What', `<select name="kind">${options(kinds.map((k) => ({ value: k.key, label: k.label })), 'call')}</select>`)}${field('Date', '<input type="date" name="on">', 'Leave blank for today.')}</div>
      ${field('What happened', '<textarea name="text" maxlength="500" required></textarea>')}`,
    onSubmit: (v) => ctx.api.admissions.addActivity(e.id, { kind: v.kind, text: v.text, ...(v.on ? { on: v.on } : {}) }),
  });
}

async function admitForm(ctx, e) {
  const draft = await ctx.api.admissions.admitDraft(e.id);
  return formModal({
    title: `Admit ${e.childFirstName}`, submitLabel: 'Admit',
    fieldsHtml: `${banner('info', 'This adds the child and the parent to Children &amp; families. The enquiry then keeps only the link to the child.')}
      <div class="grid cols-2">${field('Admission number', '<input name="admissionNo" maxlength="30" required>')}
      ${field("Child's first name", `<input name="firstName" maxlength="40" required value="${esc(draft.firstName)}">`)}
      ${field("Child's last name", '<input name="lastName" maxlength="40" required>')}
      ${field('Date of birth', `<input type="date" name="dob" required value="${esc(draft.dob)}">`)}
      ${field("Parent's name", `<input name="guardian1Name" maxlength="80" required value="${esc(draft.guardian1Name)}">`)}
      ${field('Relationship', `<input name="guardian1Relation" maxlength="40" value="${esc(draft.guardian1Relation)}">`)}
      ${field('Mobile number', `<input name="guardian1Phone" maxlength="20" value="${esc(draft.guardian1Phone)}">`)}
      ${field('Email', `<input name="guardian1Email" type="email" maxlength="120" value="${esc(draft.guardian1Email)}">`)}</div>`,
    onSubmit: (v) => ctx.api.admissions.admit(e.id, { admissionNo: v.admissionNo, firstName: v.firstName, lastName: v.lastName, dob: v.dob, program: draft.program,
      guardian1Name: v.guardian1Name, guardian1Relation: v.guardian1Relation, guardian1Phone: v.guardian1Phone, guardian1Email: v.guardian1Email }),
  });
}

async function detail(ctx) {
  const [e, statuses, kinds, keep] = await Promise.all([ctx.api.admissions.get(ctx.query.id), ctx.api.admissions.statuses(), ctx.api.admissions.activityKinds(), ctx.api.admissions.keepNote()]);
  const admin = ctx.persona.role === 'admin';
  const back = `<a class="btn sm ghost" href="${esc(ctx.href('/admissions'))}">&larr; All enquiries</a>`;
  if (e.status === 'admitted') {
    ctx.el.innerHTML = `${pageHead('Enquiry', 'Admitted', back)}
      <div class="card stack">${statusBadge(e)}<div>Admitted on ${esc(fdate(e.admittedOn))} to ${esc(e.programName)}: <a href="${esc(ctx.href(`/people/${e.studentId}`))}">${esc(e.studentName || DASH)}</a></div>
      <small class="muted">The enquiry keeps only this link; the family's details are in the child's record.</small></div>`;
    return;
  }
  const closed = e.status === 'declined' || e.status === 'withdrawn';
  ctx.el.innerHTML = `${pageHead(`${e.childFirstName}: ${e.programName}`, `Enquiry of ${fdate(e.enquiredOn)}`, back)}
    ${banner('info', `<strong>What we keep, and for how long</strong> (you can read this out): ${esc(keep)}`)}
    <div class="card stack"><div class="row between"><div>${statusBadge(e)}${e.status === 'visitBooked' && e.visitDate ? ` <small>Visit ${esc(fdate(e.visitDate))} at ${esc(e.visitTime)}</small>` : ''}</div>
      <div class="row" style="flex-wrap:wrap;gap:6px"><button class="btn sm" data-act="log">Add to the log</button><button class="btn sm" data-act="status">Change the status</button>
      <button class="btn sm" data-act="edit">Edit</button>${admin && !closed ? '<button class="btn sm primary" data-act="admit">Admit</button>' : ''}</div></div>
      ${closed ? `<small class="muted">Closed on ${esc(fdate(e.closedOn))}: this enquiry is deleted 30 days after closing unless it is reopened.</small>` : ''}
      <dl class="grid cols-2">
        <div><dt>Enquirer</dt><dd>${esc(e.enquirerName)} (${esc(e.relationship)})</dd></div><div><dt>Mobile</dt><dd>${esc(e.phone)}</dd></div>
        <div><dt>Email</dt><dd>${esc(e.email || DASH)}</dd></div><div><dt>Child</dt><dd>${esc(e.childFirstName)}, born ${esc(fdate(e.childDob))}</dd></div>
        <div><dt>Programme</dt><dd>${esc(e.programName)}</dd></div><div><dt>Start month</dt><dd>${esc(monthText(e.startMonth))}</dd></div>
        <div><dt>Heard of us</dt><dd>${esc(e.sourceLabel)}</dd></div><div><dt>Notes</dt><dd>${esc(e.notes || DASH)}</dd></div></dl></div>
    <h2 style="margin-top:18px">Log</h2>
    ${e.activity.length ? `<ul class="list card-list">${[...e.activity].reverse().map((a) => `<li><div class="item-title">${esc(a.kind === 'status' ? 'Status' : kinds.find((k) => k.key === a.kind)?.label || a.kind)} &middot; ${esc(fdate(a.on))}</div>
      <div>${esc(a.text)}</div><small class="muted">${esc(a.byName)} &middot; ${esc(fdatetime(a.at))}</small></li>`).join('')}</ul>` : empty('Nothing logged yet', 'Add a call, a visit or a note.')}`;
  ctx.el.addEventListener('click', async (ev) => {
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const done = act === 'log' ? await activityForm(ctx, e, kinds) : act === 'status' ? await statusForm(ctx, e, statuses) : act === 'edit' ? await enquiryForm(ctx, e) : act === 'admit' ? await admitForm(ctx, e) : false;
    if (done) { toast(act === 'admit' ? 'Admitted: the child is in Children & families' : 'Saved'); ctx.rerender(); }
  });
}

export async function render(ctx) {
  if (ctx.query.id) {
    const r = await attempt(() => detail(ctx));
    if (!r.ok) ctx.el.innerHTML = empty('Enquiry not found', 'It may have been deleted under the data-retention rule.');
    return;
  }
  if (ctx.query.view === 'waitlist') return waitlistView(ctx);
  return list(ctx);
}
