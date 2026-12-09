// Phase 10 through the real cron-daily function (local stack, fake data, migration 0020): the driver starts a real trip on
// route-1 (bus GPS BUS1 in the seed); the mock GPS tracking server (started here on 54398) serves positions along the route;
// one cron-daily run {"steps":["gps"],"gpsRounds":1} records them into the trip with a stop event, a parent of route-1 sees
// the trip move and a parent of route-2 sees nothing; a wrong login stamps 'auth' and records nothing; an untracked trip and
// an ended trip are never read; no response, audit row, trip document or route holds the bus login.
// Needs: supabase start; node scripts/mock-gps.mjs --write-env once (before `npm run functions`, which reads the env file);
// supabase functions serve --env-file supabase/.env.local. The Razorpay mock is not used here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { local, signIn, fn, command, rest, restAs, http } from './helpers.mjs';
import { startMockGps, MOCK_GPS_PORT } from '../scripts/mock-gps.mjs';
import { CONSENT_VERSION } from '../src/domain/commands.js';

const MOCK = `http://127.0.0.1:${MOCK_GPS_PORT}`;
let mock, driver, admin, parentBus, parentOther;
const seen = []; // every response body of this file, searched for the bus login at the end
const keep = r => { seen.push(JSON.stringify(r.data)); return r; };
const env = () => local().env;
const ok = (r, what = '') => { keep(r); assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data)}`); return r.data.result ?? r.data; };
const cron = async body => keep(await fn('cron-daily', body, null, { 'X-Cron-Secret': env().CRON_SECRET }));
const serve = fixes => http('POST', `${MOCK}/__mock/positions`, { body: { bus: 'BUS1', fixes } });
const tripDoc = async id => (await rest('GET', `trips?id=eq.${id}&select=doc`)).data[0].doc;
const positionsOf = async id => (await rest('GET', `trip_positions?trip_id=eq.${id}&select=ts&order=ts`)).data.length;
const iso = ms => new Date(ms).toISOString();

async function endActive(routeId, who) {
  const active = (await rest('GET', `trips?route_id=eq.${routeId}&status=eq.active&select=id`)).data;
  for (const t of active) await command(who.token, 'transport.endTrip', t.id);
}

before(async () => {
  assert.ok(env().GPS_BUS1_USER && env().GPS_BUS1_PASSWORD && env().GPS_SERVER_URL, 'run node scripts/mock-gps.mjs --write-env, then restart npm run functions');
  mock = await startMockGps();
  [driver, admin, parentBus] = await Promise.all(['driver1@example.com', 'principal@example.com', 'parent-bus@example.com'].map(signIn));
  // a parent of route 2 only (grd-05, stu-09), linked as a redeemed invite would be, with live-bus consent
  parentOther = await signIn(`gps-route2-${randomBytes(3).toString('hex')}@example.com`);
  await rest('POST', 'app_users', { user_id: parentOther.userId, role: 'parent', guardian_id: 'grd-05', status: 'active' }, 'return=minimal');
  for (const purpose of ['app_account', 'bus_live']) await rest('POST', 'consents?on_conflict=id', { id: `cns-gps-grd-05-${purpose}`, doc: { id: `cns-gps-grd-05-${purpose}`, guardianId: 'grd-05', studentId: 'stu-09', purpose, version: CONSENT_VERSION, withdrawnAt: null } }, 'resolution=merge-duplicates,return=minimal');
  ok(await command(parentBus.token, 'consent.give', { purposes: ['app_account', 'push', 'bus_live'], version: CONSENT_VERSION }), 'parent-bus consent');
});
after(async () => {
  if (mock) { await http('POST', `${MOCK}/__mock/reset`); await mock.close(); }
});

test('one gps run records the bus positions with a stop event; the route\'s parent sees them, another route\'s parent nothing', async () => {
  const route = (await rest('GET', 'routes?id=eq.route-1&select=doc')).data[0].doc;
  assert.deepEqual(route.gps, { key: 'BUS1', deviceRef: null }, 'the seed tracks route 1');
  await endActive('route-1', driver);
  const trip = ok(await command(driver.token, 'transport.startTrip', { routeId: 'route-1', direction: 'pickup' }), 'startTrip (real GPS)');
  assert.equal(trip.simulated, false);
  // three positions walking towards stop 1 (Banyan Circle 12.8935, 77.6040), all within 400 m of it
  const t0 = Date.parse(trip.startedAt);
  await serve([[12.8962, 1000], [12.8957, 2000], [12.8952, 3000]].map(([lat, d]) => ({ lat, lng: 77.6040, accuracy: 10, ts: iso(t0 + d) })));
  const r = await cron({ steps: ['gps'], gpsRounds: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const round = r.data.report.gps.rounds[0];
  assert.equal(r.data.report.gps.configured, true);
  assert.deepEqual([round.trips, round.accepted, round.rejected, round.stale, round.stopEvents], [1, 3, 0, 0, 1], JSON.stringify(round));
  assert.deepEqual(Object.keys(r.data.report), ['today', 'steps', 'gps'], 'only the gps step ran (no nightly record)');
  assert.equal(await positionsOf(trip.id), 3);
  const doc = await tripDoc(trip.id);
  assert.deepEqual(doc.stopEvents.map(e => `${e.stopId}:${e.type}`), ['route-1-stop-1:nearing'], 'derived as a phone fix would');
  assert.deepEqual([doc.gps.error, doc.gps.lastAt], [null, iso(t0 + 3000)]);
  // the route's parent (RLS + live bus consent) sees the trip and its positions; a parent of route 2 sees neither
  assert.equal((await restAs(parentBus.token, `trips?id=eq.${trip.id}&select=id`)).data.length, 1);
  assert.equal((await restAs(parentBus.token, `trip_positions?trip_id=eq.${trip.id}&select=ts`)).data.length, 3);
  assert.deepEqual((await restAs(parentOther.token, `trips?id=eq.${trip.id}&select=id`)).data, []);
  assert.deepEqual((await restAs(parentOther.token, `trip_positions?trip_id=eq.${trip.id}&select=ts`)).data, []);
  // the mock was asked once, with the bus's own login
  assert.deepEqual(mock.log.map(x => [x.bus, x.status]), [['BUS1', 200]]);
  // nobody may post GPS positions through /command
  for (const who of [driver, admin]) {
    const x = keep(await command(who.token, 'transport.recordGpsPositions', trip.id, [{ lat: 12.89, lng: 77.6, accuracy: 5, ts: iso(Date.now()) }], null));
    assert.equal(x.status, 403, JSON.stringify(x.data));
    assert.equal(x.data.error.code, 'NOT_ALLOWED');
  }
  assert.equal(await positionsOf(trip.id), 3, 'nothing recorded by the refused calls');
  ok(await command(driver.token, 'transport.endTrip', trip.id), 'endTrip');
});

test('a wrong login stamps auth and records nothing; untracked and ended trips are never read; the login is nowhere', async () => {
  await endActive('route-1', driver);
  await endActive('route-2', admin);
  mock.log.length = 0;
  const trip = ok(await command(driver.token, 'transport.startTrip', { routeId: 'route-1', direction: 'pickup' }), 'startTrip');
  const untracked = ok(await command(admin.token, 'transport.startTrip', { routeId: 'route-2', direction: 'pickup' }), 'route-2 trip (no bus GPS)');
  await serve([{ lat: 12.8962, lng: 77.6040, accuracy: 10, ts: iso(Date.parse(trip.startedAt) + 1000) }]);
  await http('POST', `${MOCK}/__mock/password`, { body: { bus: 'BUS1', password: `changed-${randomBytes(6).toString('hex')}` } });
  const r = await cron({ steps: ['gps'], gpsRounds: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.report.gps.rounds[0].errors, { auth: 1 });
  assert.equal(r.data.report.gps.rounds[0].trips, 1, 'the route-2 trip is not tracked');
  assert.equal((await tripDoc(trip.id)).gps.error, 'auth');
  assert.equal(await positionsOf(trip.id), 0);
  assert.equal('gps' in (await tripDoc(untracked.id)), false);
  assert.deepEqual(mock.log.map(x => [x.bus, x.status]), [[null, 401]], 'one request, refused; none for route 2');

  // the trip ends: the next run reads nothing
  await http('POST', `${MOCK}/__mock/reset`);
  ok(await command(driver.token, 'transport.endTrip', trip.id), 'endTrip');
  ok(await command(admin.token, 'transport.endTrip', untracked.id), 'endTrip route 2');
  const quiet = await cron({ steps: ['gps'], gpsRounds: 2 });
  assert.equal(quiet.status, 200, JSON.stringify(quiet.data));
  assert.deepEqual(quiet.data.report.gps.rounds.map(x => x.trips), [0], 'one look, no second round');
  assert.equal(mock.log.length, 0, 'an ended trip is never read');

  // a bad request to the job is refused before anything runs
  const bad = await cron({ steps: ['gps'], gpsRounds: 9 });
  assert.equal(bad.status, 422, JSON.stringify(bad.data));

  // the bus login appears in no response, audit row, trip document, trip state or route
  const secrets = [env().GPS_BUS1_USER, env().GPS_BUS1_PASSWORD];
  const stored = [
    ...(await rest('GET', 'audit_log?select=doc&order=ts.desc&limit=500')).data.map(x => JSON.stringify(x.doc)),
    ...(await rest('GET', 'trips?route_id=eq.route-1&select=doc')).data.map(x => JSON.stringify(x.doc)),
    ...(await rest('GET', 'trip_state?select=state')).data.map(x => JSON.stringify(x.state)),
    ...(await rest('GET', 'routes?select=doc')).data.map(x => JSON.stringify(x.doc)),
  ];
  for (const s of secrets) {
    assert.ok(!seen.some(t => t.includes(s)), 'no response holds the bus login');
    assert.ok(!stored.some(t => t.includes(s)), 'no stored row holds the bus login');
  }
});
