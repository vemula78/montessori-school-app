#!/usr/bin/env node
// Local stand-in for the school's GPS tracking server (stdlib http only), Phase 10. It speaks the documented 'mock'
// provider of supabase/functions/_shared/gps-providers.js; the real server's software is not identified yet. NEVER used
// outside local development, and its logins are invented.
//
//   node scripts/mock-gps.mjs                 serve on 0.0.0.0 port 54398 (the payment mock has 54399)
//   node scripts/mock-gps.mjs --write-env     add GPS_SERVER_URL, GPS_PROVIDER=mock and an invented login for each bus of
//                                             BUSES to supabase/.env.local, each only if absent (values are never printed)
//
// API (HTTP Basic auth: each bus's own login; a login sees its own bus only, or the device named by ?device=):
//   GET /positions[?device=<ref>]   → 200 JSON array [{lat, lng, accuracy?, ts}], oldest first; 401 for a wrong login
// Test controls (no auth; local only):
//   POST /__mock/positions {bus, fixes}       replace that bus's positions
//   POST /__mock/password {bus, password}     change the password the mock expects (a "wrong" login for the functions)
//   POST /__mock/reset                        every bus back to its login from the env file and no positions
//   GET  /__mock/log                          requests seen [{bus|null, device, status}] (never a password)
// Edge functions reach this server from Docker (Colima) at http://host.lima.internal:54398 (GPS_SERVER_URL).

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ENV_FILE, readEnvFile } from './mock-razorpay.mjs';

export const MOCK_GPS_PORT = Number(process.env.MOCK_GPS_PORT || 54398);
/** The buses this mock knows: the bus GPS name of a route (route.gps.key) → its device id on the mock server. */
export const BUSES = { BUS1: 'dev-bus1' };

const alnum = n => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; return Array.from(randomBytes(n), b => A[b % A.length]).join(''); };

/** Append the GPS settings that are missing to supabase/.env.local (never overwrites, never prints a value). */
export function writeGpsEnv({ host = 'host.lima.internal' } = {}) {
  if (!existsSync(ENV_FILE)) throw new Error('supabase/.env.local is missing: run node scripts/mock-razorpay.mjs --write-env first');
  const env = readEnvFile();
  const want = [['GPS_SERVER_URL', `http://${host}:${MOCK_GPS_PORT}`], ['GPS_PROVIDER', 'mock']];
  for (const key of Object.keys(BUSES)) want.push([`GPS_${key}_USER`, `${key.toLowerCase()}-${alnum(6)}`], [`GPS_${key}_PASSWORD`, alnum(24)]);
  const add = want.filter(([k]) => !(k in env));
  if (add.length) {
    const text = readFileSync(ENV_FILE, 'utf8');
    appendFileSync(ENV_FILE, `${text.endsWith('\n') || !text ? '' : '\n'}${add.map(([k, v]) => `${k}=${v}`).join('\n')}\n`);
  }
  return { added: add.map(([k]) => k), file: ENV_FILE };
}

export function startMockGps({ port = MOCK_GPS_PORT, env = readEnvFile() } = {}) {
  if (!env) throw new Error('supabase/.env.local is missing: run node scripts/mock-razorpay.mjs --write-env, then node scripts/mock-gps.mjs --write-env');
  const logins = new Map(), positions = new Map(), log = [];
  const reset = () => {
    logins.clear(); positions.clear(); log.length = 0;
    for (const key of Object.keys(BUSES)) {
      if (env[`GPS_${key}_USER`] && env[`GPS_${key}_PASSWORD`]) logins.set(key, { user: env[`GPS_${key}_USER`], password: env[`GPS_${key}_PASSWORD`] });
      positions.set(key, []);
    }
  };
  reset();
  const send = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
  const busOf = (header) => {
    const m = /^Basic\s+(.+)$/i.exec(header || '');
    if (!m) return null;
    const plain = Buffer.from(m[1], 'base64').toString('utf8');
    const i = plain.indexOf(':');
    if (i < 0) return null;
    const user = plain.slice(0, i), password = plain.slice(i + 1);
    for (const [key, l] of logins) if (l.user === user && l.password === password) return key;
    return null;
  };

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return send(res, 400, { error: 'bad json' }); }
      const url = new URL(req.url, 'http://mock');
      const path = url.pathname;
      if (path === '/__mock/positions' && req.method === 'POST') {
        if (!positions.has(body.bus) || !Array.isArray(body.fixes)) return send(res, 400, { error: 'bus and fixes' });
        positions.set(body.bus, body.fixes);
        return send(res, 200, { ok: true });
      }
      if (path === '/__mock/password' && req.method === 'POST') {
        const l = logins.get(body.bus);
        if (!l || typeof body.password !== 'string') return send(res, 400, { error: 'bus and password' });
        l.password = body.password;
        return send(res, 200, { ok: true });
      }
      if (path === '/__mock/reset' && req.method === 'POST') { reset(); return send(res, 200, { ok: true }); }
      if (path === '/__mock/log' && req.method === 'GET') return send(res, 200, log);
      if (path === '/positions' && req.method === 'GET') {
        const bus = busOf(req.headers.authorization);
        const device = url.searchParams.get('device');
        if (!bus) { log.push({ bus: null, device, status: 401 }); return send(res, 401, { error: 'unauthorised' }); }
        // a login sees only its own bus; ?device= must name that bus's device when given
        if (device && device !== BUSES[bus]) { log.push({ bus, device, status: 404 }); return send(res, 404, { error: 'no such device for this login' }); }
        log.push({ bus, device, status: 200 });
        return send(res, 200, positions.get(bus));
      }
      return send(res, 404, { error: `no mock route for ${req.method} ${path}` });
    });
  });
  return new Promise((resolve, reject) => server.once('error', reject).listen(port, '0.0.0.0', () => resolve({
    server, port, log, positions, logins,
    close: () => new Promise(r => { server.close(r); server.closeAllConnections(); }),
  })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--write-env')) {
    const r = writeGpsEnv();
    console.log(r.added.length ? `added ${r.added.join(', ')} to ${r.file} (local test values, gitignored)` : `${r.file} already has every GPS setting; left unchanged`);
  } else {
    const m = await startMockGps();
    console.log(`mock GPS tracking server listening on 0.0.0.0:${m.port} (functions reach it at the GPS_SERVER_URL in supabase/.env.local)`);
  }
}
