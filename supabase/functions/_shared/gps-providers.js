// Bus GPS (Phase 10): reading one bus's latest positions from the school's GPS tracking server. Hand-written (not a
// synced domain copy) and pure apart from the fetch it is given, so node tests run it with a fake fetch; cron-daily
// (step gps) passes the real one. Which software the school's tracking server runs is not known yet, so the only provider
// is 'mock' (scripts/mock-gps.mjs); the real server becomes one more entry of PROVIDERS once it is identified.
//
// Every provider answers {fixes:[{lat, lng, accuracy, ts}]} (oldest first, at most GPS_MAX_FIXES, every field checked)
// or {error, reason}: error is one of the short codes of the trip's gps status (domain/transport.js GPS_ERRORS), reason a
// fixed word for the job's report. Never a server's message, a URL or a credential: the login is used for the request
// only and appears in no answer, error or log line.
//
// Rules for every provider: https only (plain http only to 127.0.0.1, localhost or host.lima.internal, for local
// tests); no user name or password inside the address; a redirect is an error (redirect: 'manual'); 10 s timeout for
// the whole read; at most 256 KB of answer; 401/403 → auth; a network failure, timeout or 5xx → unreachable; anything
// else unexpected → bad_response.
//
// mock: GET <baseUrl>/positions[?device=<deviceRef>] with HTTP Basic auth; the answer is a JSON array of
// {lat, lng, accuracy?, ts} (ts an ISO 8601 time with a zone; accuracy in metres, 20 when absent).

import { tsToMs } from './domain/dates.js';

export const GPS_TIMEOUT_MS = 10000;
export const GPS_MAX_BYTES = 256 * 1024;
export const GPS_DEFAULT_ACCURACY_M = 20;
export const GPS_MAX_FIXES = 100;
export const LOCAL_HTTP_HOSTS = ['127.0.0.1', 'localhost', 'host.lima.internal'];

/** The tracking server's base address, or null when it may not be used (not https, or credentials inside it). */
export function gpsBaseUrl(raw) {
  let u;
  try { u = new URL(String(raw ?? '')); } catch { return null; }
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && LOCAL_HTTP_HOSTS.includes(u.hostname)) return u;
  return null;
}

/**
 * Is the job's configuration usable? null when it is; otherwise {code, message}: code is the status every tracked
 * trip gets, message (no values, only the secret names) goes in the job's report.
 */
export function gpsConfigProblem({ provider, baseUrl }) {
  if (!provider || !baseUrl) return { code: 'no_login', message: null }; // not set up yet: like a missing login
  if (!Object.hasOwn(PROVIDERS, provider)) return { code: 'bad_response', message: 'GPS_PROVIDER is not a known provider (only mock exists until the real server is identified)' };
  if (!gpsBaseUrl(baseUrl)) return { code: 'unreachable', message: 'GPS_SERVER_URL must be an https address without a user name or password in it' };
  return null;
}

/** Checked positions from a parsed answer: {fixes (oldest first, the newest GPS_MAX_FIXES), invalid} or null if not a list. */
export function cleanFixes(data) {
  if (!Array.isArray(data)) return null;
  const fixes = [];
  let invalid = 0;
  for (const x of data) {
    const ok = x && typeof x === 'object' && typeof x.lat === 'number' && typeof x.lng === 'number' && Number.isFinite(x.lat) && Number.isFinite(x.lng)
      && Math.abs(x.lat) <= 90 && Math.abs(x.lng) <= 180 && typeof x.ts === 'string' && tsToMs(x.ts) !== null
      && (x.accuracy === undefined || x.accuracy === null || (typeof x.accuracy === 'number' && Number.isFinite(x.accuracy)));
    if (!ok) { invalid += 1; continue; }
    const accuracy = x.accuracy === undefined || x.accuracy === null ? GPS_DEFAULT_ACCURACY_M : Math.max(0, x.accuracy);
    fixes.push({ lat: x.lat, lng: x.lng, accuracy, ts: new Date(tsToMs(x.ts)).toISOString() });
  }
  fixes.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  return { fixes: fixes.slice(-GPS_MAX_FIXES), invalid };
}

function basic(user, password) {
  const bytes = new TextEncoder().encode(`${user}:${password}`);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return `Basic ${btoa(s)}`;
}

/** The body as text, or null when it is larger than max bytes (the read stops there). */
async function boundedText(res, max) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > max) { try { await res.body?.cancel(); } catch { /* already closed */ } return null; }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const t = await res.text();
    return new TextEncoder().encode(t).length > max ? null : t;
  }
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { try { await reader.cancel(); } catch { /* already closed */ } return null; }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return new TextDecoder().decode(all);
}

/** GET a JSON answer under the common rules: {data} or {error, reason}. */
async function getJson(url, headers, fetchFn, timeoutMs) {
  let res;
  try {
    res = await fetchFn(url, { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    return { error: 'unreachable', reason: e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : 'network' };
  }
  const drop = async () => { try { await res.body?.cancel(); } catch { /* already closed */ } };
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) { await drop(); return { error: 'bad_response', reason: 'redirect' }; }
  if (res.status === 401 || res.status === 403) { await drop(); return { error: 'auth', reason: `http_${res.status}` }; }
  if (res.status >= 500) { await drop(); return { error: 'unreachable', reason: 'server_error' }; }
  if (res.status !== 200) { await drop(); return { error: 'bad_response', reason: 'http_status' }; }
  let text;
  try { text = await boundedText(res, GPS_MAX_BYTES); } catch (e) {
    return { error: 'unreachable', reason: e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : 'network' };
  }
  if (text === null) return { error: 'bad_response', reason: 'too_large' };
  try { return { data: JSON.parse(text) }; } catch { return { error: 'bad_response', reason: 'not_json' }; }
}

const PROVIDERS = {
  /** The documented stand-in (scripts/mock-gps.mjs) until the school's real tracking server is identified. */
  async mock({ base, user, password, deviceRef }, fetchFn, timeoutMs) {
    const url = new URL(`${base.pathname.replace(/\/+$/, '')}/positions`, base);
    if (deviceRef) url.searchParams.set('device', deviceRef);
    const r = await getJson(url.toString(), { Authorization: basic(user, password), Accept: 'application/json' }, fetchFn, timeoutMs);
    if (r.error) return r;
    const c = cleanFixes(r.data);
    if (!c) return { error: 'bad_response', reason: 'not_a_list' };
    if (!c.fixes.length && c.invalid) return { error: 'bad_response', reason: 'no_valid_position' };
    return { fixes: c.fixes, invalid: c.invalid };
  },
};

/**
 * One bus's latest positions. {provider, baseUrl, user, password, deviceRef} → {fixes, invalid} | {error, reason}.
 * opts.fetch: the fetch to use (tests pass a fake); opts.timeoutMs: at most GPS_TIMEOUT_MS.
 */
export async function readLatest({ provider, baseUrl, user, password, deviceRef = null }, { fetch: fetchFn = globalThis.fetch, timeoutMs = GPS_TIMEOUT_MS } = {}) {
  const problem = gpsConfigProblem({ provider, baseUrl });
  if (problem) return { error: problem.code, reason: 'config' };
  if (!user || !password) return { error: 'no_login', reason: 'no_login' };
  const ms = Math.max(1, Math.min(GPS_TIMEOUT_MS, Number(timeoutMs) || GPS_TIMEOUT_MS));
  try {
    return await PROVIDERS[provider]({ base: gpsBaseUrl(baseUrl), user, password, deviceRef }, fetchFn, ms);
  } catch {
    return { error: 'bad_response', reason: 'provider_failed' };
  }
}
