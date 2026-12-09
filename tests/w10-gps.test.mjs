// Phase 10: bus positions from the school's GPS tracking server. Route config (setup.saveRoute gps), the system-only
// transport.recordGpsPositions command (stale fixes dropped and counted, merged with the phone's fixes, stop events as a
// phone fix derives them, the gps status stamped), what the principal and the driver see (gpsLine), and the provider
// adapter's checks (supabase/functions/_shared/gps-providers.js) against a fake fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyDb } from '../src/store/schema.js';
import * as T from '../src/domain/transport.js';
import * as SU from '../src/domain/setup.js';
import { COMMANDS, execute, systemPersona, personaFor, ctxFor, tripOut } from '../src/domain/commands.js';
import { buildSeed } from '../src/seed/seed-data.js';
import { readLatest, cleanFixes, gpsBaseUrl, gpsConfigProblem, GPS_MAX_BYTES } from '../supabase/functions/_shared/gps-providers.js';
import { pushMessages } from '../supabase/functions/_shared/notify.js';

const BASE_MS = Date.UTC(2026, 9, 2, 2, 0, 0); // 07:30 IST
const iso = ms => new Date(ms).toISOString();
const sysCtx = (ms = BASE_MS) => ({ actor: { role: 'system', id: 'cron-gps' }, now: iso(ms), today: '2026-10-02' });
const drvCtx = (ms = BASE_MS) => ({ actor: { role: 'driver', id: 'DRV' }, now: iso(ms), today: '2026-10-02' });

function fixture({ gps = { key: 'BUS1', deviceRef: null } } = {}) {
  const db = createEmptyDb();
  db.programs.push({ id: 'PA', name: 'Primary A', ageRange: '3-6', teacherIds: [] });
  db.staff.push({ id: 'DRV', firstName: 'Dev', lastName: 'Testwala', role: 'driver', programIds: [], phone: '+91-90000-00009' });
  db.routes.push({ id: 'R1', name: 'Line', busNo: 'DEMO-1', driverId: 'DRV', attendantId: null, transportFeePaise: 100000, path: null, ...(gps ? { gps } : {}), stops: [
    { id: 'S1', name: 'First', lat: 12.970, lng: 77.750, seq: 1, scheduledPickup: '07:30', scheduledDrop: '15:10' },
    { id: 'S2', name: 'Second', lat: 12.980, lng: 77.750, seq: 2, scheduledPickup: '07:35', scheduledDrop: '15:15' },
  ] });
  db.guardians.push({ id: 'G1', firstName: 'G', lastName: 'Demoson', relation: 'mother', phone: '+91-90000-00100', email: 'g1@example.com', studentIds: ['K1'] });
  db.students.push({ id: 'K1', firstName: 'Kiran', lastName: 'Demoson', dob: '2022-01-01', programId: 'PA', admissionNo: 'K1', status: 'active', guardianIds: ['G1'], routeId: 'R1', stopId: 'S1', feeCategory: 'regular', healthNotes: null });
  return db;
}
const fixAt = (ms, lat = 12.970, lng = 77.750, accuracy = 8) => ({ lat, lng, accuracy, ts: iso(ms) });
const run = (db, args, ms) => execute('transport.recordGpsPositions', db, args, sysCtx(ms), systemPersona('cron-gps'));

// ---------------------------------------------------------------- route config
test('saveRoute gps: key format, device length, duplicate key on another open route refused, null clears; audit names the field only', () => {
  const db = buildSeed();
  const ctx = { actor: { role: 'admin', id: 'stf-principal' }, now: iso(BASE_MS), today: '2026-10-02' };
  assert.deepEqual(db.routes.find(r => r.id === 'route-1').gps, { key: 'BUS1', deviceRef: null }, 'the seed tracks route 1');
  assert.equal('gps' in db.routes.find(r => r.id === 'route-2'), false, 'route 2 has no bus GPS');
  for (const key of ['bus1', 'BUS-1', '', 'B'.repeat(21), ' ', 12]) assert.throws(() => SU.saveRoute(db, { id: 'route-2', gps: { key } }, ctx), { code: 'VALIDATION' }, String(key));
  assert.throws(() => SU.saveRoute(db, { id: 'route-2', gps: { key: 'BUS2', deviceRef: 'x'.repeat(65) } }, ctx), { code: 'VALIDATION' });
  assert.throws(() => SU.saveRoute(db, { id: 'route-2', gps: { key: 'BUS2', deviceRef: 7 } }, ctx), { code: 'VALIDATION' });
  assert.throws(() => SU.saveRoute(db, { id: 'route-2', gps: { key: 'BUS2', password: 'x' } }, ctx), { code: 'VALIDATION' }, 'no other field: a login never goes in the data');
  assert.throws(() => SU.saveRoute(db, { id: 'route-2', gps: 'BUS2' }, ctx), { code: 'VALIDATION' });
  assert.throws(() => SU.saveRoute(db, { id: 'route-2', gps: { key: 'BUS1' } }, ctx), /Another open route already uses the bus GPS name BUS1/);
  const r = SU.saveRoute(db, { id: 'route-2', gps: { key: 'BUS2', deviceRef: '  dev 22 ' } }, ctx);
  assert.deepEqual(r.gps, { key: 'BUS2', deviceRef: 'dev 22' });
  const audit = db.auditLog.at(-1);
  assert.equal(audit.summary, 'gps');
  assert.ok(!JSON.stringify(audit).includes('dev 22'), 'the audit row names the field, not the value');
  SU.saveRoute(db, { id: 'route-2', name: db.routes.find(x => x.id === 'route-2').name }, ctx);
  assert.deepEqual(db.routes.find(x => x.id === 'route-2').gps, { key: 'BUS2', deviceRef: 'dev 22' }, 'an edit without gps keeps it');
  SU.saveRoute(db, { id: 'route-2', gps: null }, ctx);
  assert.equal('gps' in db.routes.find(x => x.id === 'route-2'), false, 'null clears it');
  // a closed route's key may be reused, but the closed route cannot reopen while another open route has it
  const r3 = SU.saveRoute(db, { name: 'Route 3 - Test', busNo: 'KA-00-DEMO-03', driverId: 'stf-driver-2', transportFeePaise: 0, gps: { key: 'BUS3' } }, ctx);
  assert.deepEqual(r3.gps, { key: 'BUS3', deviceRef: null });
  SU.setRouteActive(db, { routeId: r3.id, active: false }, ctx);
  SU.saveRoute(db, { id: 'route-2', gps: { key: 'BUS3' } }, ctx);
  assert.throws(() => SU.setRouteActive(db, { routeId: r3.id, active: true }, ctx), /now uses the bus GPS name BUS3/);
});

// ---------------------------------------------------------------- the command
test('recordGpsPositions: system only, cron-daily only (POST /command refuses functionOnly), never in the demo', () => {
  const c = COMMANDS['transport.recordGpsPositions'];
  assert.equal(c.functionOnly, 'cron-daily');
  assert.equal(c.serverOnly, true);
  assert.equal(c.slice, 'transport');
  const db = buildSeed();
  const trip = T.startTrip(db, { routeId: 'route-1', direction: 'pickup' }, drvCtx());
  for (const link of [{ role: 'admin', staffId: 'stf-principal' }, { role: 'driver', staffId: 'stf-driver-1' }, { role: 'teacher', staffId: 'stf-teacher-pa' },
    { role: 'accountant', staffId: 'stf-accountant' }, { role: 'parent', guardianId: 'grd-02' }]) {
    const p = personaFor(db, link);
    assert.ok(p, JSON.stringify(link));
    assert.throws(() => execute('transport.recordGpsPositions', db, [trip.id, [fixAt(BASE_MS + 5000)], null], ctxFor(p, iso(BASE_MS + 6000), '2026-10-02'), p), { code: 'NOT_ALLOWED' }, link.role);
  }
  assert.equal(trip.positions.length, 0);
});

test('recordGpsPositions: refused on an ended, simulated or untracked trip; unknown status or positions with an error refused', () => {
  const db = fixture();
  const sim = T.startTrip(db, { routeId: 'R1', direction: 'pickup', simulated: true }, drvCtx());
  assert.throws(() => run(db, [sim.id, [fixAt(BASE_MS + 5000)], null], BASE_MS + 6000), /simulated trip/);
  T.endTrip(db, sim.id, drvCtx(BASE_MS + 1000), { auto: true });
  assert.throws(() => run(db, [sim.id, [], 'auth'], BASE_MS + 6000), /Trip has ended/);
  const real = T.startTrip(db, { routeId: 'R1', direction: 'pickup' }, drvCtx(BASE_MS + 2000));
  assert.throws(() => run(db, [real.id, [], 'nope'], BASE_MS + 6000), /Unknown bus GPS status/);
  assert.throws(() => run(db, [real.id, [fixAt(BASE_MS + 5000)], 'auth'], BASE_MS + 6000), /carries no positions/);
  assert.throws(() => run(db, [real.id, Array(101).fill(fixAt(BASE_MS + 5000)), null], BASE_MS + 6000), { code: 'VALIDATION' });
  const plain = fixture({ gps: null });
  const t = T.startTrip(plain, { routeId: 'R1', direction: 'pickup' }, drvCtx());
  assert.throws(() => run(plain, [t.id, [fixAt(BASE_MS + 5000)], null], BASE_MS + 6000), /no bus GPS/);
});

test('recordGpsPositions: accepted fixes derive stop events exactly as recordPosition does, and push like a phone fix', () => {
  const walk = [12.9735, 12.9725, 12.9715, 12.9705, 12.9701, 12.9700, 12.9700, 12.9706, 12.9715, 12.9725];
  const fixes = walk.map((lat, i) => fixAt(BASE_MS + 10000 + i * 6000, lat));
  const a = fixture(), b = fixture();
  const ta = T.startTrip(a, { routeId: 'R1', direction: 'pickup' }, drvCtx());
  const tb = T.startTrip(b, { routeId: 'R1', direction: 'pickup' }, drvCtx());
  const nowMs = BASE_MS + 10000 + walk.length * 6000;
  const first = run(a, [ta.id, fixes.slice(0, 3), null], nowMs);
  assert.deepEqual(first.newEvents.map(e => `${e.stopId}:${e.type}`), ['S1:nearing']);
  const msgs = pushMessages('transport.recordGpsPositions', a, a, first);
  assert.deepEqual(msgs.map(m => [m.payload.body, m.guardianIds, m.purposes]), [['Bus is nearing First', ['G1'], ['push', 'bus_live']]], 'pushed like a phone fix');
  const r = run(a, [ta.id, fixes.slice(3), null], nowMs);
  for (const f of fixes) T.recordPosition(b, tb.id, f, drvCtx(nowMs));
  assert.deepEqual(ta.stopEvents, tb.stopEvents, 'same stop events as phone fixes');
  assert.deepEqual(ta.stopEvents.map(e => `${e.stopId}:${e.type}`), ['S1:nearing', 'S1:arrived', 'S1:departed']);
  assert.deepEqual(ta.positions, tb.positions, 'same track');
  assert.equal(first.accepted + r.accepted, walk.length);
  assert.equal(r.rejected, 0);
  assert.equal(r.stale, 0);
  assert.deepEqual(r.gps, { lastAt: fixes.at(-1).ts, checkedAt: iso(nowMs), error: null });
  assert.equal('positions' in r.trip, false, 'the answer leaves the positions out');
});

test('recordGpsPositions: fixes older than 5 minutes are dropped and counted; only stale ones → error stale; empty answer → stale', () => {
  const db = fixture();
  const trip = T.startTrip(db, { routeId: 'R1', direction: 'pickup' }, drvCtx());
  const now = BASE_MS + 20 * 60000;
  const r1 = run(db, [trip.id, [fixAt(now - 7 * 60000), fixAt(now - 6 * 60000)], null], now);
  assert.deepEqual([r1.accepted, r1.stale, r1.gps.error, r1.gps.lastAt], [0, 2, 'stale', null]);
  assert.equal(trip.positions.length, 0, 'a stale fix is never recorded');
  const r2 = run(db, [trip.id, [fixAt(now - 6 * 60000), fixAt(now - 30000)], null], now);
  assert.deepEqual([r2.accepted, r2.stale, r2.gps.error, r2.gps.lastAt], [1, 1, null, iso(now - 30000)]);
  const r3 = run(db, [trip.id, [], null], now + 60000);
  assert.deepEqual([r3.gps.error, r3.gps.lastAt], [null, iso(now - 30000)], 'an empty answer a minute after a position is not yet silence');
  const r4 = run(db, [trip.id, [], null], now + 6 * 60000);
  assert.equal(r4.gps.error, 'stale', 'no position for 5 minutes');
});

test('recordGpsPositions: merges with the phone (not newer than the last fix is skipped); lastAt still shows the device is working', () => {
  const db = fixture();
  const trip = T.startTrip(db, { routeId: 'R1', direction: 'pickup' }, drvCtx());
  T.recordPosition(db, trip.id, fixAt(BASE_MS + 60000, 12.975), drvCtx(BASE_MS + 61000)); // the phone is ahead
  const r = run(db, [trip.id, [fixAt(BASE_MS + 50000, 12.976), fixAt(BASE_MS + 70000, 12.974)], null], BASE_MS + 75000);
  assert.deepEqual([r.accepted, r.rejected], [1, 1]);
  assert.deepEqual(trip.positions.map(p => p.lat), [12.975, 12.974], 'one track, in time order');
  assert.equal(r.gps.lastAt, iso(BASE_MS + 70000));
  // the device repeats its last position: nothing new, no error
  const again = run(db, [trip.id, [fixAt(BASE_MS + 70000, 12.974)], null], BASE_MS + 90000);
  assert.deepEqual([again.accepted, again.rejected, again.gps.error], [0, 1, null]);
  // the phone sends after the device: still merged by time
  const p = T.recordPosition(db, trip.id, fixAt(BASE_MS + 65000, 12.9745), drvCtx(BASE_MS + 91000));
  assert.equal(p.rejected, 'not newer than the last fix');
});

test('recordGpsPositions: an error status is stored as its short code only and keeps lastAt; every code is accepted', () => {
  const db = fixture();
  const trip = T.startTrip(db, { routeId: 'R1', direction: 'pickup' }, drvCtx());
  run(db, [trip.id, [fixAt(BASE_MS + 5000)], null], BASE_MS + 6000);
  for (const code of T.GPS_ERRORS) {
    const r = run(db, [trip.id, [], code], BASE_MS + 7000);
    assert.deepEqual(trip.gps, { lastAt: iso(BASE_MS + 5000), checkedAt: iso(BASE_MS + 7000), error: code });
    assert.equal(r.accepted, 0);
  }
  assert.equal(trip.positions.length, 1, 'an error records nothing');
});

test('gpsLine: what the principal and the driver read; parents and teachers never get the gps status', () => {
  const db = fixture();
  const route = db.routes[0];
  const trip = T.startTrip(db, { routeId: 'R1', direction: 'pickup' }, drvCtx());
  assert.deepEqual(T.gpsLine(route, trip, iso(BASE_MS + 60000)), { ok: false, attention: false, text: 'Bus GPS: waiting for the first position' });
  assert.equal(T.gpsLine(route, trip, iso(BASE_MS + 6 * 60000)).attention, true, 'nothing for 5 minutes since the start');
  run(db, [trip.id, [fixAt(BASE_MS + 70000)], null], BASE_MS + 75000);
  const ok = T.gpsLine(route, trip, iso(BASE_MS + 80000));
  assert.equal(ok.ok, true);
  assert.match(ok.text, /^Bus GPS: last position \d\d:\d\d$/);
  assert.equal(T.gpsLine(route, trip, iso(BASE_MS + 70000 + 5 * 60000 + 1000)).text, 'Bus GPS has no recent position');
  const texts = { no_login: 'Bus GPS login not set', auth: 'Bus GPS login refused', stale: 'Bus GPS has no recent position' };
  for (const [code, text] of Object.entries(texts)) {
    run(db, [trip.id, [], code], BASE_MS + 90000);
    assert.deepEqual(T.gpsLine(route, trip, iso(BASE_MS + 91000)), { ok: false, attention: true, text });
  }
  assert.equal(T.gpsLine({ ...route, gps: undefined }, trip, iso(BASE_MS)), null, 'no bus GPS on the route');
  const view = T.parentView(db, 'K1', iso(BASE_MS + 91000), '2026-10-02');
  assert.equal('gps' in view.trip, false, 'the parent view leaves the gps status out');
  for (const role of ['parent', 'teacher']) assert.equal('gps' in tripOut(db, trip, { role, studentIds: ['K1'] }), false, `${role}: no gps status`);
  for (const role of ['admin', 'driver']) assert.deepEqual(tripOut(db, trip, { role, studentIds: [] }).gps, trip.gps, `${role}: the gps status`);
});

// ---------------------------------------------------------------- the adapter
const LOGIN = { provider: 'mock', baseUrl: 'http://127.0.0.1:54398', user: 'bus1-test', password: 'pw-not-real-123', deviceRef: null };
function fakeFetch(respond) {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init }); return respond(url, init); };
  f.calls = calls;
  return f;
}
const json = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

test('adapter: mock provider GET /positions with Basic auth, device query, manual redirects, a timeout; fixes cleaned and sorted', async () => {
  const f = fakeFetch(() => json([{ lat: 12.97, lng: 77.75, ts: '2026-10-02T07:31:00+05:30' }, { lat: 12.96, lng: 77.74, accuracy: -3, ts: '2026-10-02T02:00:30Z' }]));
  const r = await readLatest({ ...LOGIN, deviceRef: 'dev 1' }, { fetch: f });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'http://127.0.0.1:54398/positions?device=dev+1');
  assert.equal(f.calls[0].init.redirect, 'manual');
  assert.ok(f.calls[0].init.signal, 'a timeout signal');
  assert.equal(f.calls[0].init.headers.Authorization, `Basic ${Buffer.from('bus1-test:pw-not-real-123').toString('base64')}`);
  assert.deepEqual(r, { fixes: [{ lat: 12.96, lng: 77.74, accuracy: 0, ts: '2026-10-02T02:00:30.000Z' }, { lat: 12.97, lng: 77.75, accuracy: 20, ts: '2026-10-02T02:01:00.000Z' }], invalid: 0 });
  assert.ok(!JSON.stringify(r).includes('pw-not-real'), 'the answer carries no credential');
});

test('adapter: bad JSON, not a list, out-of-range lat, redirect, oversize, 401/403, 5xx, network failure', async () => {
  const cases = [
    [() => json('{not json'), 'bad_response'],
    [() => json({ positions: [] }), 'bad_response'],
    [() => json([{ lat: 91, lng: 77.7, ts: '2026-10-02T02:00:00Z' }]), 'bad_response'],
    [() => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example.com/' } }), 'bad_response'],
    [() => json(`[${'1,'.repeat(GPS_MAX_BYTES)}1]`), 'bad_response'],
    [() => json([], 200, { 'Content-Length': String(GPS_MAX_BYTES + 1) }), 'bad_response'],
    [() => json({ error: 'secret server text' }, 401), 'auth'],
    [() => json({}, 403), 'auth'],
    [() => json({}, 503), 'unreachable'],
    [() => json({}, 404), 'bad_response'],
    [() => { throw new TypeError('fetch failed'); }, 'unreachable'],
    [() => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; }, 'unreachable'],
  ];
  for (const [respond, code] of cases) {
    const r = await readLatest(LOGIN, { fetch: fakeFetch(respond) });
    assert.equal(r.error, code, `${respond} → ${JSON.stringify(r)}`);
    assert.ok(!('fixes' in r));
    assert.ok(!JSON.stringify(r).includes('secret server text') && !JSON.stringify(r).includes('pw-not-real'), 'never the server message or a credential');
  }
  // one bad element among good ones is dropped and counted, not fatal
  const mixed = await readLatest(LOGIN, { fetch: fakeFetch(() => json([{ lat: 12.9, lng: 77.7, ts: '2026-10-02T02:00:00Z' }, { lat: 'x', lng: 77.7, ts: '2026-10-02T02:00:05Z' }, { lat: 12.9, lng: 77.7, ts: 'yesterday' }])) });
  assert.deepEqual([mixed.fixes.length, mixed.invalid], [1, 2]);
  assert.deepEqual(await readLatest(LOGIN, { fetch: fakeFetch(() => json([])) }), { fixes: [], invalid: 0 }, 'an empty list is an answer (the trip records stale)');
  const many = Array.from({ length: 130 }, (_, i) => ({ lat: 12.9, lng: 77.7, ts: iso(BASE_MS + i * 1000) }));
  const capped = await readLatest(LOGIN, { fetch: fakeFetch(() => json(many.reverse())) });
  assert.equal(capped.fixes.length, 100);
  assert.equal(capped.fixes.at(-1).ts, iso(BASE_MS + 129000), 'the newest 100, oldest first');
});

test('adapter: https only (http only to local test hosts), no credentials in the address, unknown provider, missing login → no request', async () => {
  for (const baseUrl of ['http://gps.example.com', 'http://10.0.0.5:8080', 'ftp://127.0.0.1', 'https://user:pw@gps.example.com', 'https://gps.example.com/?token=x', 'not a url']) {
    const f = fakeFetch(() => json([]));
    const r = await readLatest({ ...LOGIN, baseUrl }, { fetch: f });
    assert.equal(r.error, 'unreachable', baseUrl);
    assert.equal(f.calls.length, 0, `${baseUrl}: never fetched`);
  }
  for (const baseUrl of ['https://gps.example.com', 'https://gps.example.com/api/', 'http://localhost:54398', 'http://host.lima.internal:54398']) assert.ok(gpsBaseUrl(baseUrl), baseUrl);
  const f = fakeFetch(() => json([]));
  await readLatest({ ...LOGIN, baseUrl: 'https://gps.example.com/api/' }, { fetch: f });
  assert.equal(f.calls[0].url, 'https://gps.example.com/api/positions');
  const unknown = fakeFetch(() => json([]));
  assert.equal((await readLatest({ ...LOGIN, provider: 'something-else' }, { fetch: unknown })).error, 'bad_response');
  assert.equal(unknown.calls.length, 0);
  assert.match(gpsConfigProblem({ provider: 'something-else', baseUrl: LOGIN.baseUrl }).message, /GPS_PROVIDER/);
  assert.deepEqual(gpsConfigProblem({ provider: '', baseUrl: '' }), { code: 'no_login', message: null });
  assert.equal(gpsConfigProblem({ provider: 'mock', baseUrl: LOGIN.baseUrl }), null);
  const noLogin = fakeFetch(() => json([]));
  assert.equal((await readLatest({ ...LOGIN, password: '' }, { fetch: noLogin })).error, 'no_login');
  assert.equal(noLogin.calls.length, 0);
  assert.equal(cleanFixes('x'), null);
});
