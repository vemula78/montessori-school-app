// The accountant's audit view: the demo api's principal-only entity list must match what the newest SQL audit policy
// hides from the accountant (they drifted once: 0016 hid scheduledNotice and contactRequest, the demo did not).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

test('demo PRINCIPAL_ONLY_AUDIT equals the entities the newest audit_log policy hides from the accountant', () => {
  const migs = readdirSync(new URL('supabase/migrations/', root)).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  let sqlList = null;
  for (const f of migs) {
    const s = read(`supabase/migrations/${f}`);
    const m = s.match(/create policy read_scoped on public\.audit_log[\s\S]*?when 'accountant' then ([\s\S]*?)\n\s*else/);
    if (m) sqlList = [...m[1].matchAll(/entity is distinct from '([A-Za-z]+)'/g)].map((x) => x[1]);
  }
  assert.ok(sqlList && sqlList.length, 'found the audit policy');
  const js = read('src/api/index.js').match(/const PRINCIPAL_ONLY_AUDIT = \[([^\]]*)\]/)[1];
  const demoList = [...js.matchAll(/'([A-Za-z]+)'/g)].map((x) => x[1]);
  assert.deepEqual([...demoList].sort(), [...sqlList].sort());
});
