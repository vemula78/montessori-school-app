// Phase 6A (no schema): "How to help at home" tips under a shared observation, by classroom area. Pure domain checks,
// then the parent's Today and Learning pages and the staff Learning page (helpers as tests/w5-ui.test.mjs; clock pinned).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api/index.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { memoryBackend } from '../src/store/storage.js';
import { href } from '../src/ui/router.js';
import { OBSERVATION_AREAS } from '../src/domain/diary.js';
import { homeTips, homeTip, HOME_TIP_AREAS } from '../src/domain/home-tips.js';

const NOW = new Date(2026, 9, 2, 10, 0, 0);
{
  const RealDate = Date, offset = NOW.getTime() - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  };
}
const TODAY = '2026-10-02';
const TEACHER = 'persona-stf-teacher-float', PARENT = 'persona-grd-01', NEEL = 'stu-01';

function fake() {
  const children = new Map();
  let html = '';
  const el = {
    value: '', checked: false, disabled: false, textContent: '', className: '', files: [], dataset: {}, handlers: {}, children,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(t, f) { (el.handlers[t] ||= []).push(f); },
    querySelector(sel) { if (!children.has(sel)) children.set(sel, fake()); return children.get(sel); },
    querySelectorAll() { return []; },
    closest: () => null, appendChild() {}, remove() {}, insertAdjacentHTML() {}, close() {},
  };
  Object.defineProperty(el, 'innerHTML', { get: () => html, set: (v) => { html = v; children.clear(); } });
  return el;
}
globalThis.document ??= { createElement: () => fake(), body: { appendChild() {} }, head: { appendChild() {} }, getElementById: () => null, addEventListener() {}, visibilityState: 'visible' };
globalThis.location ??= { hash: '', reload() {} };

async function mkApi() {
  const api = createApi({ backend: memoryBackend(), sessionBackend: memoryBackend(), seedFn: () => buildSeed(NOW), clock: () => NOW });
  await api.ready();
  return api;
}
async function draw(api, who, mod, query = {}) {
  api.session.set(who);
  const ctx = { api, persona: api.session.current(), query, params: {}, el: fake(), get db() { return api.getDb(); },
    go() {}, setQuery() {}, href, toast() {}, onChange() {}, cleanup() {}, rerender() {} };
  await mod.render(ctx);
  return ctx.el.innerHTML;
}
const Today = await import('../src/ui/screens/today.js');
const Learning = await import('../src/ui/screens/learning.js');

async function observe(api, area, text, share) {
  api.session.set(TEACHER);
  const o = await api.observations.add({ studentId: NEEL, date: TODAY, area, presentationId: null, text });
  if (share) await api.observations.share(o.id);
  return o;
}
const escQuotes = (s) => s.replace(/"/g, '&quot;');

test('home tips: every classroom area has 3 to 5 distinct plain-text tips', () => {
  assert.deepEqual([...HOME_TIP_AREAS].sort(), [...OBSERVATION_AREAS].sort());
  for (const a of OBSERVATION_AREAS) {
    const t = homeTips(a);
    assert.ok(t.length >= 3 && t.length <= 5, `${a} has ${t.length} tips`);
    assert.equal(new Set(t).size, t.length, `${a} tips are distinct`);
    for (const s of t) assert.ok(s.length > 20 && s.length < 200 && !/https?:|<|>|www\./i.test(s), s);
  }
});

test('home tips: the pick is deterministic, stays inside the area list, and varies with the seed', () => {
  for (const a of OBSERVATION_AREAS) {
    const seen = new Set();
    for (let i = 0; i < 60; i++) {
      const t = homeTip(a, `obs-${i}`);
      assert.equal(t, homeTip(a, `obs-${i}`));
      assert.ok(homeTips(a).includes(t));
      seen.add(t);
    }
    assert.ok(seen.size > 1, `${a} varies by seed`);
  }
});

test('home tips: an unknown or missing area gives no tip and does not throw; the returned list is a copy', () => {
  for (const a of ['', null, undefined, 'astronomy', '__proto__', 'constructor', 'toString']) {
    assert.equal(homeTip(a, 'x'), null);
    assert.deepEqual(homeTips(a), []);
  }
  assert.ok(homeTip('math', undefined));
  homeTips('math').push('x');
  assert.ok(!homeTips('math').includes('x'));
});

test('api: learning.homeTip agrees with the domain and answers null for an unknown area', async () => {
  const api = await mkApi();
  api.session.set(PARENT);
  assert.equal(await api.learning.homeTip('language', 'obs-1'), homeTip('language', 'obs-1'));
  assert.equal(await api.learning.homeTip('nope', 'obs-1'), null);
});

test('Today: a parent sees the tip under a shared observation, the same on every load, and none for a staff-only one', async () => {
  const api = await mkApi();
  const shared = await observe(api, 'practicalLife', 'Poured water without spilling', true);
  await observe(api, 'math', 'HIDDEN-STAFF-ONLY-NOTE', false);
  const a = await draw(api, PARENT, Today, { student: NEEL, date: TODAY });
  const b = await draw(api, PARENT, Today, { student: NEEL, date: TODAY });
  assert.match(a, /Poured water without spilling/);
  assert.equal((a.match(/How to help at home/g) || []).length, 1, 'one tip, for the one shared observation');
  assert.ok(!a.includes('HIDDEN-STAFF-ONLY-NOTE'));
  assert.ok(a.includes(escQuotes(homeTip('practicalLife', shared.id))), 'the tip belongs to the observation\'s area');
  assert.equal(a, b);
});

test('Learning: the parent page shows the tip on shared cards; the staff page never does', async () => {
  const api = await mkApi();
  const shared = await observe(api, 'language', 'Traced sandpaper letters', true);
  await observe(api, 'sensorial', 'STAFF-ONLY-TEXT', false);
  const parent = await draw(api, PARENT, Learning, { student: NEEL });
  assert.match(parent, /Traced sandpaper letters/);
  const cards = (parent.match(/data-obs="/g) || []).length; // the seed already has shared observations for this child
  assert.ok(cards >= 1);
  assert.equal((parent.match(/How to help at home/g) || []).length, cards, 'one tip per shared card');
  assert.ok(parent.includes(escQuotes(homeTip('language', shared.id))));
  assert.ok(!parent.includes('STAFF-ONLY-TEXT'));
  const staff = await draw(api, TEACHER, Learning, { student: NEEL });
  assert.ok(!staff.includes('How to help at home'), 'staff screens are unchanged');
});

test('Today: tip text is HTML-escaped and hostile observation text stays escaped', async () => {
  const api = await mkApi();
  await observe(api, 'language', '"><img src=x onerror=alert(1)>', true);
  const html = await draw(api, PARENT, Today, { student: NEEL, date: TODAY });
  assert.ok(!html.includes('<img src=x'));
  const tip = html.match(/How to help at home:<\/strong> ([^<]*)</)[1];
  assert.ok(!/["<>]/.test(tip), 'no raw quote or angle bracket inside the tip');
});
