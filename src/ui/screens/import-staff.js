// Route /import/staff - staff from a CSV (principal): choose or paste a file -> check (nothing saved) -> import.
// Each row is added exactly as Setup > Staff adds one. No passwords: each person signs in with the email in the file and
// an emailed code; the first sign-in links them to their staff record and role.
import { esc, badge, empty, pageHead, readFileText, downloadText, confirmDialog, attempt, toast, errMessage, DASH } from '../components.js';

const STATUS = { ok: ['Will import', 'ok'], duplicate: ['Duplicate - skipped', 'mute'], quarantined: ['Quarantined', 'bad'] };
const ROLE = { admin: 'Principal', teacher: 'Teacher', accountant: 'Accountant', driver: 'Driver' };

export async function render(ctx) {
  const { api } = ctx;
  const real = api.mode !== 'demo';
  let text = '';
  let fileName = '';
  let preview = null;
  let result = null;
  let filter = 'all';

  // the import tabs of the real app (children and fees exist only there); the demo goes back to Setup
  const tabs = () => (real ? `<div class="seg" style="margin-bottom:14px"><a href="#/import">Children and families</a><a href="#/import/fees">Outstanding fees</a><a href="#/import/staff" aria-current="page">Staff</a></div>` : '');
  const className = (id) => ctx.db.programs.find((p) => p.id === id)?.name || id;

  function draw() {
    ctx.el.innerHTML = `${pageHead('Import staff', 'Upload a CSV, review the preview, then confirm. Nothing is saved until you confirm.', '<a class="btn" href="#/setup?tab=staff">Back to staff</a>')}${tabs()}
      <div class="card stack">
        <p class="muted" style="margin:0">Each row adds one staff member, exactly as <strong>Add a staff member</strong> does. There are no passwords to hand out: each person opens the app, types the email from this file and the 6-digit code that arrives, and is signed in with their role. They can then set their own password under Account.</p>
        <label class="field"><span class="lbl">CSV file</span><input type="file" id="is-file" accept=".csv,text/csv,text/plain"></label>
        <details><summary class="muted" style="cursor:pointer;font-weight:700">Or paste CSV text</summary><textarea id="is-text" style="margin-top:8px;font-family:monospace" placeholder="First name,Last name,Role,Email,Phone,Classes">${esc(text)}</textarea><div class="row" style="margin-top:8px"><button class="btn" id="is-paste">Use pasted text</button></div></details>
        <div class="help"><strong>Columns:</strong> First name, Last name, Role, Email, Phone, Classes (a single Name column also works). Role is principal, teacher, accountant or driver. Everyone except a driver needs the email they will sign in with, and no two people may share one. Phone is a 10-digit Indian mobile (optional). Classes are for teachers only, by class name; separate several with ; or |. <strong>From Excel:</strong> File &gt; Save As &gt; CSV UTF-8. At most 500 rows.</div>
        <div class="row"><button class="btn sm ghost" id="is-template">Download a blank file</button></div>
        <div class="err" id="is-err" role="alert"></div>
      </div>
      ${preview ? previewHtml() : ''}${result ? resultHtml() : ''}`;
    ctx.el.querySelector('#is-file').addEventListener('change', async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try { text = await readFileText(f); } catch (err) { ctx.el.querySelector('#is-err').textContent = `Could not read the file: ${errMessage(err)}`; return; }
      fileName = f.name; await check();
    });
    ctx.el.querySelector('#is-paste').addEventListener('click', async () => { text = ctx.el.querySelector('#is-text').value; fileName = 'pasted text'; await check(); });
    ctx.el.querySelector('#is-template').addEventListener('click', async () => {
      const r = await attempt(() => api.setup.staffCsvTemplate());
      if (r.ok) downloadText('staff-import.csv', `${r.value}\r\n`, 'text/csv');
    });
    ctx.el.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.f; draw(); }));
    ctx.el.querySelector('#is-go')?.addEventListener('click', doImport);
  }

  async function check() {
    result = null; preview = null; filter = 'all';
    if (!String(text).trim()) { draw(); ctx.el.querySelector('#is-err').textContent = 'The file is empty.'; return; }
    try { preview = await api.setup.previewStaffCsv(text); } catch (e) { draw(); ctx.el.querySelector('#is-err').textContent = errMessage(e); return; }
    draw();
  }

  async function doImport() {
    const n = preview.counts.ok;
    if (!(await confirmDialog('Import staff', `Add ${n} staff member${n === 1 ? '' : 's'} now? Duplicates and quarantined rows are skipped.`, { okLabel: `Add ${n}` }))) return;
    const r = await attempt(() => api.setup.importStaff(text));
    if (!r.ok) return;
    result = r.value; preview = null; text = '';
    toast(`${result.created} staff member${result.created === 1 ? '' : 's'} added`);
    draw();
  }

  function person(r) {
    const t = r.target;
    if (!t) return DASH;
    const classes = t.programIds.length ? ` &middot; ${t.programIds.map((id) => esc(className(id))).join(', ')}` : '';
    return `${esc(`${t.firstName} ${t.lastName}`.trim())}<br><small>${esc(ROLE[t.role] || t.role)} &middot; ${esc(t.email || 'no email (cannot sign in)')}${classes}</small>`;
  }

  function previewHtml() {
    const c = preview.counts;
    const shown = preview.rows.filter((r) => filter === 'all' || r.status === filter);
    return `<h2 style="margin-top:18px">Check: ${esc(fileName)}</h2>
      <div class="grid cols-4" style="margin-bottom:12px">
        <div class="kpi"><div class="v">${esc(c.inputRows)}</div><div class="l">rows in file</div></div>
        <div class="kpi good"><div class="v">${esc(c.ok)}</div><div class="l">will import</div></div>
        <div class="kpi"><div class="v">${esc(c.duplicate)}</div><div class="l">duplicates (skipped)</div></div>
        <div class="kpi ${c.quarantined ? 'bad' : ''}"><div class="v">${esc(c.quarantined)}</div><div class="l">quarantined (not imported)</div></div>
      </div>
      <p class="muted">Rows in file ${esc(c.inputRows)} = will import ${esc(c.ok)} + duplicates ${esc(c.duplicate)} + quarantined ${esc(c.quarantined)}.</p>
      ${c.quarantined ? '<div class="banner warn">Quarantined rows are <strong>not</strong> imported. Fix them in your file and check it again - people already added are recognised and skipped, so this is safe.</div>' : ''}
      <div class="row" style="margin-bottom:10px"><div class="seg">${[['all', 'All'], ['ok', 'Will import'], ['duplicate', 'Duplicates'], ['quarantined', 'Quarantined']].map(([v, l]) => `<button data-f="${v}" aria-pressed="${filter === v}">${l}</button>`).join('')}</div></div>
      ${shown.length ? `<div class="tablewrap"><table><thead><tr><th>Line</th><th>Staff member</th><th>Status</th><th>Reason</th></tr></thead><tbody>
        ${shown.map((r) => `<tr class="${r.status === 'quarantined' ? 'row-bad' : ''}"><td class="num">${esc(r.line)}</td><td>${person(r)}</td><td>${badge(STATUS[r.status][0], STATUS[r.status][1])}</td><td>${esc(r.reason || DASH)}</td></tr>`).join('')}
      </tbody></table></div>` : empty('No rows in this view')}
      <div class="sticky-actions row"><button class="btn primary" id="is-go"${c.ok ? '' : ' disabled'}>Add ${esc(c.ok)} staff member${c.ok === 1 ? '' : 's'}</button><small>This only adds people; nobody already on the staff is changed.</small></div>`;
  }

  function resultHtml() {
    const r = result;
    const ties = r.inputRows === r.ok + r.duplicate + r.quarantined && r.created === r.ok;
    return `<div class="banner ${ties ? 'ok' : 'bad'}" style="margin-top:18px"><strong>Import finished.</strong>
      Rows in file ${esc(r.inputRows)} = added ${esc(r.created)} + duplicates ${esc(r.duplicate)} + quarantined ${esc(r.quarantined)}${ties ? '.' : ' - <strong>these do not add up; tell the developer.</strong>'}</div>
      ${r.rows.some((x) => x.status === 'quarantined') ? `<ul class="list card-list">${r.rows.filter((x) => x.status === 'quarantined').map((x) => `<li>Line ${esc(x.line)}: ${esc(x.reason)}</li>`).join('')}</ul>` : ''}
      <p>Next: tell each person to open the app and sign in with their email. ${real ? 'If you want the app to email them as well, use <strong>Invite</strong> on <a href="#/admin">Administration &gt; Accounts</a>.' : ''}</p>
      <div class="row"><a class="btn primary" href="#/setup?tab=staff">See the staff list</a></div>`;
  }

  draw();
}
