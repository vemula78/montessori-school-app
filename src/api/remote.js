// Real-app (Supabase) mode of the api: identical signatures and ApiError codes to the demo (index.js).
//   reads   the persona-scoped surface from index.js over the RLS-built snapshot (public.my_snapshot)
//   writes  every registry command through the `command` Edge Function, then a snapshot refetch
//   live    realtime postgres_changes (trip feed + nudges), refetch on tab focus
// Loaded only when app/index.html defined window.__APP_CONFIG__; the demo never loads this file.
// It receives createSurface/ApiError from index.js as arguments (no import back: index.js awaits this module).
// Business dates ("today") are the school's (IST) on every device: setBusinessZone below.
// Every write carries a request id; a retry of the same write (network failure) can never record it twice, and a
// write that was saved is never reported as failed because the refetch afterwards failed.
// A snapshot response is applied only if it is the newest and the signed-in user has not changed meanwhile.
// Photos: the upload goes to the one path the command function signed; a photo is viewed by asking the function for a
// 120-second signed path and fetching it here at once — the URL never leaves this file (only the Blob does).
// Offline register (offline-queue.js): an attendance.mark that cannot reach the server (OFFLINE twice) is kept in this
// page's IndexedDB and sent later with the same request id, in queue order; nothing else is ever queued.

import { todayISO, nowISO, addDays, setBusinessZone, IST_OFFSET_MIN } from '../domain/dates.js';
import * as T from '../domain/transport.js';
import { auditMatches } from '../domain/audit.js';
import { tripOut, consentStatus, allow, mustRoute, visibleRoutes, STAFF_SEES_ALL } from '../domain/commands.js';
import { makeClient, functionCaller } from './supabase/client.js';
import { fetchSnapshot } from './supabase/snapshot.js';
import { subscribeNudges, subscribeTripFeed } from './supabase/realtime.js';
import { createRemoteAdmin } from './remote-admin.js';
import { PRIVILEGED_ROLES } from '../domain/admin.js';
import { evaluationPrintView } from '../domain/evaluations.js';
import { fileProblem } from '../domain/files.js';
import { SIGNATURE_MIMES, SIGNATURE_MAX_BYTES, SIGNATURE_MAX_EDGE } from '../domain/signatures.js';
import { NOTICE_FILE_MIMES, NOTICE_FILE_MAX_BYTES } from '../domain/notice-files.js';
import { createOfflineQueue, indexedDbQueueStore, memoryQueueStore, queueableArgs, QUEUED_COMMANDS } from './offline-queue.js';

/** base64 of bytes (browser: btoa over binary chunks). */
function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** deps.sb / deps.call / deps.queueStore: test doubles for the supabase client, the function caller and the offline queue's store (tests only). */
export async function createRemoteApi(config, { createSurface, ApiError, toApiError, op, inspectUpload, sb: sbTest = null, call: callTest = null, queueStore = null }) {
  setBusinessZone(IST_OFFSET_MIN);
  const sb = sbTest || await makeClient(config);
  const call = callTest || functionCaller(sb, config, ApiError);
  const clock = () => new Date();
  const listeners = new Set();
  const SIGNED_OUT = () => ({ status: 'signedOut', db: null, persona: null, me: null, twoStep: null });
  let snap = SIGNED_OUT();
  let email = null;
  let readyPromise = null;
  let stopNudges = null;
  let gen = 0;        // bumped whenever the signed-in user changes: older snapshot responses are dropped
  let seq = 0, applied = 0; // refresh order: an older response never overwrites a newer one
  let shownUserId = null;   // whose data the snapshot holds
  const newRequestId = () => (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

  const info = () => ({
    status: snap.db ? 'ok' : 'missing', mode: 'supabase', authState: snap.status, unsaved: false, writeFailed: false,
    persistent: true, persistenceNote: null, corruptKey: null, lastError: null, rev: snap.db ? snap.db.rev : null,
    bytesUsed: 0, approxQuotaBytes: 0,
  });
  const emit = () => { const i = info(); for (const fn of listeners) { try { fn(snap.db, i); } catch (e) { console.error(e); } } };
  // is what is on screen current? at = when the snapshot last loaded; stale = the latest attempt failed (patchy data)
  let fresh = { stale: false, at: null };
  const freshListeners = new Set();
  const setFresh = (next) => {
    const changed = next.stale !== fresh.stale;
    fresh = next;
    if (changed) for (const fn of freshListeners) { try { fn({ ...fresh }); } catch (e) { console.error(e); } }
  };

  const sessionUser = async () => { const { data } = await sb.auth.getSession(); return data && data.session ? data.session.user : null; };
  async function refresh() {
    const myGen = gen, mySeq = ++seq;
    const user = await sessionUser();
    if (!user) {
      if (myGen === gen && mySeq > applied) { applied = mySeq; email = null; snap = SIGNED_OUT(); emit(); }
      return snap;
    }
    let next;
    try { next = await fetchSnapshot(sb, ApiError); } catch (e) { if (myGen === gen) setFresh({ stale: true, at: fresh.at }); throw e; }
    if (myGen === gen) setFresh({ stale: false, at: Date.now() });
    // drop a response that started under another sign-in, or that a newer refresh has already overtaken
    const still = await sessionUser();
    if (myGen !== gen || !still || still.id !== user.id || mySeq < applied) return snap;
    applied = mySeq;
    // "sign out everywhere" (or a block, an email change, a two-step reset) ended this session on the server: this tab
    // signs out too and shows the sign-in page
    if (next.status === 'session_ended') {
      gen++; shownUserId = null; email = null;
      if (stopNudges) { stopNudges(); stopNudges = null; }
      snap = SIGNED_OUT();
      try { await sb.auth.signOut({ scope: 'local' }); } catch (e) { console.error(e); }
      emit();
      return snap;
    }
    email = user.email || null;
    shownUserId = user.id;
    snap = next;
    if (snap.status === 'active' && !stopNudges) stopNudges = subscribeNudges(sb, () => refresh().catch(e => console.error(e)));
    emit();
    return snap;
  }

  function db() {
    if (!snap.db) throw new ApiError('NOT_ALLOWED', snap.status === 'signedOut' ? 'Please sign in' : `Your access is ${snap.status}`);
    return snap.db;
  }
  function me() {
    if (!snap.persona) throw new ApiError('NOT_ALLOWED', snap.status === 'signedOut' ? 'Please sign in' : 'This sign-in is not linked to the school yet');
    return snap.persona;
  }

  // ---------------- collections the snapshot left out (0019: the principal's and the accountant's) ----------------
  // snap.deferred: sent as [] — fetched whole on first use; snap.windows {name: firstDate}: a dated collection sent from
  // that date on — older dates fetched when a read asks for them. Both through rpc my_collection (RLS-scoped, the rows
  // and shape my_snapshot would have sent). What is loaded belongs to that one snapshot: a refresh (a write, a realtime
  // nudge, tab focus) or a sign-out replaces the snapshot and with it everything fetched, so the next read fetches again
  // and a merged copy older than the snapshot is never served.
  const DATED = { diaryEntries: 'date', attendance: 'date', pickups: 'date', staffAttendance: 'date' };
  const lazyState = new WeakMap(); // snapshot → {loaded: Map(name → 'all' | [[from, to|null]]), inflight: Map(key → Promise)}
  const lazyOf = s => {
    let lz = lazyState.get(s);
    if (!lz) {
      lz = { loaded: new Map(Object.entries(s.windows || {}).map(([name, from]) => [name, [[from, null]]])), inflight: new Map() };
      lazyState.set(s, lz);
    }
    return lz;
  };
  const leftOut = (s, name) => (s.deferred || []).includes(name) || Boolean(s.windows && name in s.windows);
  const covers = ([a, b], from, to) => a <= from && (b === null || (to !== null && to <= b));
  function isLoaded(s, name, from, to) {
    if (!leftOut(s, name)) return true;
    const st = lazyOf(s).loaded.get(name);
    if (st === 'all') return true;
    return Boolean(st) && from !== null && st.some(iv => covers(iv, from, to));
  }
  function addInterval(list, from, to) {
    const all = [...list, [from, to]].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
    const out = [];
    for (const [a, b] of all) {
      const last = out[out.length - 1];
      if (last && (last[1] === null || a <= addDays(last[1], 1))) { if (last[1] !== null && (b === null || b > last[1])) last[1] = b; } else out.push([a, b]);
    }
    return out;
  }
  function fetchCollection(s, name, from, to) {
    const lz = lazyOf(s);
    const key = `${name}|${from}|${to}`;
    if (lz.inflight.has(key)) return lz.inflight.get(key);
    const p = (async () => {
      const { data, error } = await sb.rpc('my_collection', { p_name: name, ...(from !== null ? { p_from: from } : {}), ...(to !== null ? { p_to: to } : {}) });
      if (error) throw new ApiError('OFFLINE', `Could not load the school data (${error.message || error.code || 'network'})`);
      if (snap !== s || !s.db) return; // a newer snapshot (or a sign-out) replaced this one meanwhile: dropped
      const rows = Array.isArray(data) ? data : [];
      if (from === null) { s.db[name] = rows; lz.loaded.set(name, 'all'); return; }
      const k = DATED[name], inRange = r => r[k] >= from && (to === null || r[k] <= to);
      s.db[name] = [...(s.db[name] || []).filter(r => !inRange(r)), ...rows];
      const st = lz.loaded.get(name);
      if (st !== 'all') lz.loaded.set(name, addInterval(st || [], from, to));
    })().finally(() => lz.inflight.delete(key));
    lz.inflight.set(key, p);
    return p;
  }
  /**
   * ensure(names, {from?, to?}?) — resolves when db() holds those collections (dated ones: those dates; no dates = all the
   * server sends). Nothing to do for a snapshot that left nothing out (teacher, parent, driver) — no call is made.
   */
  async function ensure(names, range) {
    const dated = range && (range.from || range.to) ? range : null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const s = snap;
      if (!s.db) return; // signed out: db() says so
      const jobs = [];
      for (const name of names) {
        const from = dated && name in DATED ? (dated.from || '0000-01-01') : null;
        const to = dated && name in DATED ? (dated.to || null) : null;
        if (!isLoaded(s, name, from, to)) jobs.push(fetchCollection(s, name, from, to));
      }
      if (!jobs.length) return;
      await Promise.all(jobs);
      if (snap === s) return;
      // the snapshot was replaced while loading: what was fetched went with it; load again for the new one
    }
    throw new ApiError('OFFLINE', 'The school data kept changing while loading; please try again');
  }
  const summary = key => (snap.db && snap.summary && snap.summary[key]) || null;
  // ---------------- offline register queue ----------------
  const queue = createOfflineQueue({
    store: queueStore || (() => indexedDbQueueStore().catch(e => { console.error('offline register kept in memory only:', e && e.message); return memoryQueueStore(); })),
    send: item => call('command', { name: item.name, args: item.args, requestId: item.requestId }),
    userId: async () => { const u = await sessionUser(); return u ? u.id : null; },
    now: () => nowISO(clock()),
  });
  const reloadAfter = async () => { try { await refresh(); } catch (e) { console.error('saved, but the refetch failed:', toApiError(e)); } };
  /** Send what waits; the snapshot is reloaded when something was recorded (or parked as could-not-send). */
  const flushQueue = async ({ reload = true } = {}) => {
    const r = await queue.flush();
    if (reload && (r.sent || r.refused || r.droppedOtherUser)) await reloadAfter();
    return r;
  };
  // the args are reduced before the first attempt, so a later resend is byte-for-byte the same request (the server
  // replays a committed request id only for the same args)
  const queuedCommand = async (name, args, reload) => {
    const body = { name, args: queueableArgs(name, args), requestId: newRequestId() };
    const user = await sessionUser();
    const waiting = { queued: true, requestId: body.requestId, input: Array.isArray(body.args[1]) ? body.args[1].length : 0 };
    const behind = async () => {
      await queue.enqueue({ ...body, by: user.id });
      const r = await flushQueue({ reload });
      const o = r.outcomes.get(body.requestId);
      if (!o) return waiting;
      if (o.ok) return o.value.result;
      await queue.forget(body.requestId); // refused while the teacher is looking: reported now, not parked
      throw o.error;
    };
    // older marks still wait: this one goes behind them, so a later mark never overtakes an earlier one
    if (user && await queue.hasPending()) return behind();
    let r;
    try { r = await call('command', body); } catch (e) {
      if (!e || e.code !== 'OFFLINE') throw e;
      try { r = await call('command', body); } catch (e2) {
        if (!e2 || e2.code !== 'OFFLINE' || !user) throw e2;
        await queue.enqueue({ ...body, by: user.id }); // sent on the next online / visible / Send now
        return waiting;
      }
    }
    if (reload) await reloadAfter();
    return r.result;
  };

  const command = async (name, args, { reload = true } = {}) => {
    if (QUEUED_COMMANDS.includes(name)) return queuedCommand(name, args, reload);
    const body = { name, args, requestId: newRequestId() };
    let r;
    try { r = await call('command', body); } catch (e) {
      // no answer (offline/timeout): the server may or may not have saved it; the same request id makes the retry safe
      if (!e || e.code !== 'OFFLINE') throw e;
      r = await call('command', body);
    }
    if (reload) {
      try { await refresh(); } catch (e) { console.error('saved, but the refetch failed:', toApiError(e)); }
    }
    return r.result;
  };
  const cmd = name => op((...args) => command(name, args));
  /** A command whose file (base64 of the checked bytes) travels beside it; the server checks the bytes again and stores them. */
  const commandWithFile = async (name, args, data) => {
    const body = { name, args, requestId: newRequestId(), file: { base64: toBase64(data) } };
    let r;
    try { r = await call('command', body); } catch (e) {
      if (!e || e.code !== 'OFFLINE') throw e;
      r = await call('command', body); // the same request id: the server stores the file once
    }
    try { await refresh(); } catch (e) { console.error('saved, but the refetch failed:', toApiError(e)); }
    return r.result;
  };
  const read = name => op((...args) => command(name, args, { reload: false }));

  // the administration module (remote-admin.js): appUsers for who-can-see come from the account desk; parents see a child
  // only with live app_account consent, as the server authorizes them
  let adminRemote = null;
  const surface = createSurface({ db, me, clock, cmd, appUsers: () => adminRemote.appUsers(), requireConsent: true, need: ensure, summary });
  const { people, notices, threads, calendar, transport, fees, attendance, diary, audit, importHelpers, curriculum, observations, progress, reports, rights, announcement } = surface;
  const oversight = surface.oversight;
  // a day's diary read receipts go together, followed by ONE snapshot reload instead of one per entry
  diary.markReadMany = op(async ids => {
    await Promise.all(ids.map(id => command('diary.markRead', [id], { reload: false })));
    try { await refresh(); } catch (e) { console.error('saved, but the refetch failed:', toApiError(e)); }
  });

  // ---------------- audit: read from audit_log (RLS: principal, accountant), never from the snapshot ----------------
  // from/to/actor/q filter on the server before the row cap (ts is UTC; the dates are the school's, IST), then again here
  const istStart = d => new Date(`${d}T00:00:00.000+05:30`).toISOString();
  audit.list = op(async ({ entity, entityId, from, to, actor, q: text, limit = 100 } = {}) => {
    allow(me(), 'admin', 'accountant');
    let q = sb.from('audit_log').select('doc').order('ts', { ascending: false }).limit(Math.max(1, Math.min(Number(limit) || 100, 1000)));
    if (entity) q = q.eq('entity', entity);
    if (entityId) q = q.eq('doc->>entityId', entityId);
    if (from) q = q.gte('ts', istStart(from));
    if (to) q = q.lt('ts', istStart(addDays(to, 1)));
    if (actor === 'system') q = q.eq('doc->>actorRole', 'system'); else if (actor) q = q.eq('doc->>actorId', actor);
    if (text) q = q.ilike('doc->>summary', `%${String(text).replace(/[\\%_]/g, c => `\\${c}`)}%`);
    const { data, error } = await q;
    if (error) throw new ApiError('OFFLINE', `Could not load the audit log (${error.message})`);
    return (data || []).map(r => r.doc).filter(r => auditMatches(r, { entity, entityId, from, to, actor, q: text }));
  });

  // ---------------- transport: positions come from trip_positions, never from the snapshot ----------------
  const tripOfRoute = (d, routeId) => T.activeTripFor(d, routeId)
    || d.trips.filter(t => t.routeId === routeId && t.date === todayISO(clock())).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0] || null;
  /** The route's trips of yesterday and today as the server has them now (RLS-scoped), with their child events. */
  async function freshTrips(routeId) {
    const { data, error } = await sb.from('trips').select('doc').eq('route_id', routeId).gte('date', addDays(todayISO(clock()), -1));
    if (error) throw new ApiError('OFFLINE', `Could not load the bus status (${error.message})`);
    const ids = (data || []).map(r => r.doc.id);
    let evs = [];
    if (ids.length) {
      const r = await sb.from('trip_child_events').select('trip_id,seq,doc').in('trip_id', ids).order('seq');
      if (r.error) throw new ApiError('OFFLINE', `Could not load the bus status (${r.error.message})`);
      evs = r.data || [];
    }
    return (data || []).map(r => ({ ...r.doc, positions: [], childEvents: evs.filter(e => e.trip_id === r.doc.id).map(e => e.doc) }));
  }
  async function positionsTail(tripId, n = 50) {
    const { data, error } = await sb.from('trip_positions').select('lat,lng,accuracy,ts').eq('trip_id', tripId).order('ts', { ascending: false }).limit(n);
    if (error) throw new ApiError('OFFLINE', `Could not load bus positions (${error.message})`);
    return (data || []).reverse().map(r => ({ lat: r.lat, lng: r.lng, accuracy: r.accuracy, ts: new Date(r.ts).toISOString() }));
  }
  // re-reads the route's trips every call, so the bus screen's periodic reload notices a trip that started or
  // ended even when the live feed missed it
  transport.parentView = op(async studentId => {
    const p = me(); const d = db();
    if (!STAFF_SEES_ALL.includes(p.role) && !p.studentIds.includes(studentId)) throw new ApiError('NOT_ALLOWED', 'Not your student');
    const s = d.students.find(x => x.id === studentId);
    if (!s) throw new ApiError('NOT_FOUND', 'Student not found');
    if (s.routeId) {
      const fresh = await freshTrips(s.routeId);
      const ids = new Set(fresh.map(t => t.id));
      d.trips = [...d.trips.filter(t => !(t.routeId === s.routeId && (ids.has(t.id) || t.date >= addDays(todayISO(clock()), -1)))), ...fresh];
    }
    const trip = s.routeId ? tripOfRoute(d, s.routeId) : null;
    const positions = trip ? await positionsTail(trip.id) : [];
    const d2 = trip ? { ...d, trips: d.trips.map(t => (t.id === trip.id ? { ...t, positions } : t)) } : d;
    const now = clock();
    return T.parentView(d2, studentId, nowISO(now), todayISO(now));
  });
  // the route's running trip as the server has it now, stop and child events included: trips are not a snapshot nudge
  // (a stop event would make every signed-in user re-download it), so the snapshot's copy can be behind
  transport.activeTrip = op(async routeId => {
    const p = me(); const d = db();
    mustRoute(p, d, routeId);
    const t = (await freshTrips(routeId)).find(x => x.status === 'active');
    if (!t) return null;
    return { ...tripOut(d, t, p), positions: await positionsTail(t.id) };
  });
  // a GPS fix (or a backlog of them) changes nothing the driver's screens read from the snapshot: no snapshot download
  // per fix; stop events reach the screens through the trip feed
  transport.recordPosition = op((...args) => command('transport.recordPosition', args, { reload: false }));
  // trip history: the trip rows as the server has them now (a trip that ended shows as ended), the last 7 days as in
  // the snapshot; child events from the snapshot's copy (one more query here could exceed the API's row cap)
  transport.trips = op(async ({ routeId, date } = {}) => {
    const p = me(); const d = db();
    if (p.role === 'parent') throw new ApiError('NOT_ALLOWED', 'Use the bus view for your child');
    const routeIds = new Set(visibleRoutes(p, d).map(r => r.id));
    let q = sb.from('trips').select('doc');
    if (routeId) q = q.eq('route_id', routeId);
    const { data, error } = await q.gte('date', addDays(todayISO(clock()), -7));
    if (error) throw new ApiError('OFFLINE', `Could not load the trips (${error.message})`);
    const known = new Map(d.trips.map(t => [t.id, t]));
    // one day's trips (the register's "Came by bus", Going home): their marks as the server has them now, since the
    // snapshot may be older than this morning's boarding; a handful of trips, so the extra query stays small
    const ids = date ? (data || []).filter(r => r.doc.date === date).map(r => r.doc.id) : [];
    if (ids.length) {
      const ev = await sb.from('trip_child_events').select('trip_id,seq,doc').in('trip_id', ids).order('seq');
      if (ev.error) throw new ApiError('OFFLINE', `Could not load the trips (${ev.error.message})`);
      for (const id of ids) known.set(id, { childEvents: (ev.data || []).filter(e => e.trip_id === id).map(e => e.doc) });
    }
    return (data || []).map(r => ({ ...r.doc, positions: [], childEvents: known.get(r.doc.id)?.childEvents || [] }))
      .filter(t => routeIds.has(t.routeId) && (!date || t.date === date))
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)).map(t => tripOut(d, t, p));
  });
  transport.recordPositions = op((...args) => command('transport.recordPositions', args, { reload: false }));
  transport.subscribeTrip = (routeId, fn) => {
    const p = me(); const d = db();
    mustRoute(p, d, routeId);
    return subscribeTripFeed(sb, routeId, () => tripOfRoute(db(), routeId)?.id ?? null, doc => tripOut(db(), { positions: [], stopEvents: [], childEvents: [], ...doc }, me()), fn);
  };

  // ---------------- fees: gateway (Razorpay) and settlements ----------------
  Object.assign(fees, {
    createGatewayOrder: op(args => call('pay-create-order', args || {})),
    verifyGatewayPayment: op(async args => { const pay = await call('pay-verify', args || {}); await refresh(); return pay; }),
    gatewayOrderStatus: op(async orderId => { const r = await call('pay-status', { orderId }); if (r.payment) await refresh(); return r; }),
    importSettlementCsv: cmd('fees.importSettlementCsv'),
    settlementReport: read('fees.settlementReport'),
  });

  // ---------------- progress history: progress_events (RLS: staff of the child), the snapshot holds the latest only ----------------
  progress.history = op(async (studentId, presentationId) => {
    const p = allow(me(), 'admin', 'teacher');
    if (p.role !== 'admin' && !p.studentIds.includes(studentId)) throw new ApiError('NOT_ALLOWED', 'Not your student');
    const { data, error } = await sb.from('progress_events').select('doc').eq('student_id', studentId).eq('presentation_id', presentationId).order('seq', { ascending: true });
    if (error) throw new ApiError('OFFLINE', `Could not load the progress history (${error.message})`);
    return (data || []).map(r => r.doc);
  });

  // ---------------- photos: Storage through signed paths only ----------------
  const storageBase = `${String(config.supabaseUrl).replace(/\/+$/, '')}/storage/v1`;
  // Blobs are returned as they are (no structured clone); errors are still ApiErrors
  const raw = fn => async (...args) => { try { return await fn(...args); } catch (e) { throw toApiError(e); } };
  const photos = {
    ...surface.photos,
    /** register({observationId, soloConfirmed:true}) → {photo, path, upload:{bucket, path, token, signedPath, expiresAt}} — pass it to upload(). */
    register: cmd('photos.register'),
    /** upload(blob, grant) — the prepared JPEG to the grant's one path (retry with the same grant until it expires). */
    upload: raw(async (blob, grant) => {
      me();
      const g = grant && grant.upload;
      if (!g || !g.token || !g.path) throw new ApiError('VALIDATION', grant && grant.uploadError ? grant.uploadError : 'This photo has no upload permission; add it again');
      if (typeof Blob !== 'undefined' && !(blob instanceof Blob)) throw new ApiError('VALIDATION', 'Nothing to upload');
      if (blob.type !== 'image/jpeg') throw new ApiError('VALIDATION', 'Only a prepared JPEG can be uploaded');
      let r;
      try { r = await sb.storage.from(g.bucket).uploadToSignedUrl(g.path, g.token, blob, { contentType: 'image/jpeg' }); } catch {
        throw new ApiError('OFFLINE', 'Cannot reach the school server; try the upload again');
      }
      const err = r && r.error;
      if (!err) return { uploaded: true };
      const status = Number(err.statusCode || err.status || 0), text = String(err.message || err.error || '');
      if (status === 409 || /exists|duplicate/i.test(text)) return { uploaded: true, already: true }; // a retry after a lost answer
      if (status === 413 || /too large|exceeded/i.test(text)) throw new ApiError('VALIDATION', 'The photo is larger than 400 KiB');
      if (status === 415 || /mime/i.test(text)) throw new ApiError('VALIDATION', 'Only JPEG photos can be uploaded');
      if (status === 400 || status === 401 || status === 403) throw new ApiError('VALIDATION', 'The upload permission has expired; add the photo again');
      throw new ApiError('OFFLINE', 'The upload did not finish; try again');
    }),
    /**
     * consentStatus({programId} | {studentIds}) → {studentId: boolean}: may photos of these children be taken. Computed by
     * the server over every guardian's consents (staff never receive consent rows; audit C2).
     */
    consentStatus: read('photos.consentStatus'),
    /** consent(studentId) → boolean (one child; same server answer). */
    consent: op(async studentId => Boolean((await command('photos.consentStatus', [{ studentIds: [studentId] }], { reload: false }))[studentId])),
    /** complete(photoId) → {photo} once the server has checked the file (refused: VALIDATION, and the file is deleted). */
    complete: cmd('photos.complete'),
    remove: cmd('photos.remove'),
    /** blob(photoId) → Blob. Show it with URL.createObjectURL and revoke it when done; no URL is ever returned. */
    blob: raw(async photoId => {
      const r = await command('photos.viewUrl', [photoId], { reload: false });
      let res;
      try { res = await fetch(`${storageBase}${r.signedPath}`, { cache: 'no-store', referrerPolicy: 'no-referrer' }); } catch {
        throw new ApiError('OFFLINE', 'Cannot reach the school server to load the photo');
      }
      if (!res.ok) throw new ApiError(res.status === 400 || res.status === 404 ? 'NOT_FOUND' : 'OFFLINE', 'The photo could not be loaded');
      return res.blob();
    }),
  };

  // ---------------- signatures and the Progress Report print (signed paths fetched here at once; only Blobs leave) ----------------
  const fetchSigned = async (signedPath, what) => {
    let res;
    try { res = await fetch(`${storageBase}${signedPath}`, { cache: 'no-store', referrerPolicy: 'no-referrer' }); } catch {
      throw new ApiError('OFFLINE', `Cannot reach the school server to load the ${what}`);
    }
    if (!res.ok) throw new ApiError(res.status === 400 || res.status === 404 ? 'NOT_FOUND' : 'OFFLINE', `The ${what} could not be loaded`);
    return res.blob();
  };
  const signatures = {
    ...surface.signatures,
    /** upload(owner, blob) → {signature, replaced}: PNG or JPEG (no camera/location data), at most 200 KB and 2000 px. */
    upload: raw(async (owner, blob) => {
      me();
      const info = await inspectUpload(blob);
      const problem = fileProblem(info, { mimes: SIGNATURE_MIMES, maxBytes: SIGNATURE_MAX_BYTES, maxEdge: SIGNATURE_MAX_EDGE });
      if (problem) throw new ApiError('VALIDATION', `This signature cannot be used: ${problem}`);
      return structuredClone(await commandWithFile('signatures.upload', [{ owner }], info.data));
    }),
    /** blob(signatureId) → Blob (the principal, or the signature's owner). */
    blob: raw(async signatureId => {
      const r = await command('signatures.viewUrl', [signatureId], { reload: false });
      return fetchSigned(r.signedPath, 'signature');
    }),
    remove: op(owner => command('signatures.remove', [{ owner }])),
  };
  Object.assign(notices, {
    /** uploadFile(blob, name) → staged file {id, name, mime, bytes, status}; attach it with notices.send/correct attachmentIds. */
    uploadFile: raw(async (blob, name) => {
      me();
      const info = await inspectUpload(blob);
      const problem = fileProblem(info, { mimes: NOTICE_FILE_MIMES, maxBytes: NOTICE_FILE_MAX_BYTES });
      if (problem) throw new ApiError('VALIDATION', `This file cannot be attached: ${problem}`);
      return structuredClone(await commandWithFile('notices.uploadFile', [{ name }], info.data));
    }),
    /** fileBlob(fileId) → Blob of an attachment you may read. */
    fileBlob: raw(async fileId => {
      const r = await command('notices.fileUrl', [fileId], { reload: false });
      return fetchSigned(r.signedPath, 'file');
    }),
  });
  const evaluations = {
    ...surface.evaluations,
    /** printData(id) → the print page's data with signers[].blob (Blob|null). Parents: published reports of their own children. */
    printData: raw(async id => {
      const view = (() => { try { return evaluationPrintView(db(), me(), id); } catch (e) { throw toApiError(e); } })();
      const signed = await command('evaluations.signatures', [id], { reload: false });
      const signers = [];
      for (const x of view.signers) {
        const hit = (signed || []).find(y => y.role === x.role && (y.staffId ?? null) === (x.staffId ?? null));
        let blob = null;
        if (hit) { try { blob = await fetchSigned(hit.signedPath, 'signature'); } catch (e) { console.error(toApiError(e)); } }
        signers.push({ ...x, blob });
      }
      return { ...structuredClone(view), signers };
    }),
  };

  // ---------------- auth ----------------
  // state: 'signedOut' | 'unlinked' | 'active' | 'revoked' | 'withdrawn' | 'pending' | 'blocked' | 'two_step_required';
  // twoStep {enrolled, verified, required} for the principal and the accountant (verified: this session did the second step)
  let aalNow = null; // the session's assurance level as last read by auth.status()
  const statusNow = () => {
    if (snap.status === 'signedOut') return { state: 'signedOut', email: null };
    const role = (snap.persona && snap.persona.role) || (snap.me && snap.me.role) || null;
    const t = snap.twoStep;
    return { state: snap.status, email, ...(t && PRIVILEGED_ROLES.includes(role) ? { twoStep: { enrolled: Boolean(t.enrolled), verified: snap.status === 'active' && Boolean(t.enrolled) && aalNow === 'aal2', required: Boolean(t.required) } } : {}) };
  };
  const signedOut = () => {
    gen++;
    shownUserId = null;
    if (stopNudges) { stopNudges(); stopNudges = null; }
    snap = SIGNED_OUT();
    emit();
  };
  const auth = {
    status: op(async () => {
      if (!readyPromise) await api.ready();
      if (snap.status !== 'signedOut') {
        try { const { data } = await sb.auth.mfa.getAuthenticatorAssuranceLevel(); aalNow = data ? data.currentLevel : null; } catch { aalNow = null; }
      }
      return statusNow();
    }),
    signInWithOtp: op(async address => {
      const e = String(address || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new ApiError('VALIDATION', 'Enter a valid email address');
      const { error } = await sb.auth.signInWithOtp({ email: e, options: { shouldCreateUser: true } });
      if (error) throw new ApiError(error.status === 429 ? 'RATE_LIMITED' : 'VALIDATION', error.status === 429 ? 'Too many sign-in codes have been sent. Try again in an hour, or ask the school office.' : error.message);
    }),
    verifyOtp: op(async (address, code) => {
      const { error } = await sb.auth.verifyOtp({ email: String(address || '').trim().toLowerCase(), token: String(code || '').trim(), type: 'email' });
      if (error) throw new ApiError('VALIDATION', 'That code is not right or has expired; request a new one');
      await refresh();
      return statusNow();
    }),
    /** → {discardedMarks}: register marks on this device that had not reached the school are deleted with the sign-in. */
    signOut: op(async () => {
      const discardedMarks = await queue.clear();
      gen++;
      shownUserId = null;
      if (stopNudges) { stopNudges(); stopNudges = null; }
      await sb.auth.signOut();
      snap = SIGNED_OUT();
      emit();
      return { discardedMarks };
    }),
    // optional password (the email code stays the default), sign out everywhere, two-step sign-in: remote-admin.js
    signInWithPassword: (...a) => adminRemote.passwords.signInWithPassword(...a),
    requestPasswordReset: (...a) => adminRemote.passwords.requestPasswordReset(...a),
    verifyRecoveryCode: (...a) => adminRemote.passwords.verifyRecoveryCode(...a),
    setPassword: (...a) => adminRemote.passwords.setPassword(...a),
    signOutEverywhere: (...a) => adminRemote.passwords.signOutEverywhere(...a),
    redeemInvite: op(async (code, childDob) => {
      const r = await command('auth.redeemInvite', [code, childDob]);
      return { guardianId: r.guardianId, children: r.children };
    }),
  };

  adminRemote = createRemoteAdmin({ sb, call, ApiError, op, me, snap: () => snap, refresh, newRequestId, statusNow, signedOut, command });
  auth.twoStep = adminRemote.twoStep;
  oversight.signInActivity = adminRemote.signInActivity;

  // ---------------- consent (DPDP) ----------------
  const consent = {
    status: op(() => consentStatus(db(), me())),
    give: cmd('consent.give'),
    withdraw: cmd('consent.withdraw'),
  };

  // ---------------- push subscriptions (the one direct table write; RLS: own rows) ----------------
  const push = {
    vapidPublicKey: op(() => config.vapidPublicKey || null),
    subscribe: op(async sub => {
      const p = me();
      const s = typeof sub === 'string' ? JSON.parse(sub) : sub;
      if (!s || !s.endpoint || !s.keys || !s.keys.p256dh || !s.keys.auth) throw new ApiError('VALIDATION', 'Not a push subscription');
      await sb.from('push_subscriptions').delete().eq('endpoint', s.endpoint);
      const { error } = await sb.from('push_subscriptions').insert({ endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth });
      if (error) throw new ApiError(error.code === '23505' ? 'VALIDATION' : 'OFFLINE', error.code === '23505' ? 'This device already receives notifications for another sign-in' : `Could not save the subscription (${error.message})`);
      return { endpoint: s.endpoint, role: p.role };
    }),
    unsubscribe: op(async endpoint => {
      const { error } = await sb.from('push_subscriptions').delete().eq('endpoint', endpoint);
      if (error) throw new ApiError('OFFLINE', `Could not remove the subscription (${error.message})`);
    }),
    list: op(async () => {
      me();
      const { data, error } = await sb.from('push_subscriptions').select('endpoint,created_at,failures').order('created_at');
      if (error) throw new ApiError('OFFLINE', error.message);
      return (data || []).map(r => ({ endpoint: r.endpoint, createdAt: r.created_at, failures: r.failures }));
    }),
  };

  // ---------------- data import ----------------
  const imports = {
    ...importHelpers,
    stage: cmd('import.stage'),
    preview: read('import.preview'),
    commit: cmd('import.commit'),
    batches: op(async () => {
      allow(me(), 'admin', 'accountant');
      const data = [];
      for (let from = 0; ; from += 1000) { // the API answers at most 1000 rows per request: read every page
        const r = await sb.from('import_batches').select('doc').order('id').range(from, from + 999);
        if (r.error) throw new ApiError('OFFLINE', r.error.message);
        data.push(...(r.data || []));
        if ((r.data || []).length < 1000) break;
      }
      return data.map(r => r.doc).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .map(b => ({ id: b.id, kind: b.kind, status: b.status, inputRows: b.inputRows, createdAt: b.createdAt, createdBy: b.createdBy, result: b.result }));
    }),
  };

  // ---------------- reminders (written by cron-daily into reminders_sent; RLS-scoped in the snapshot) ----------------
  const reminders = {
    list: op(() => { allow(me(), 'admin', 'accountant', 'parent'); return (db().remindersSent || []).map(r => ({ invoiceId: r.invoiceId, kind: r.kind, sentOn: r.sentOn, text: r.text })); }),
  };

  // ---------------- admin ----------------
  const demoOnly = what => op(() => { throw new ApiError('NOT_ALLOWED', `${what} exists only in the demo; the real app's data lives on the server`); });
  const admin = {
    inviteCode: cmd('admin.inviteCode'),
    invites: read('admin.invites'),
    revokeInvite: cmd('admin.revokeInvite'),
    users: read('admin.users'),
    revokeUser: cmd('admin.revokeUser'),
    dataExport: read('admin.dataExport'),
    erasureRequests: read('admin.erasureRequests'),
    anonymiseGuardian: cmd('people.anonymiseGuardian'),
    setStaffRole: cmd('people.setStaffRole'),
    setRetention: cmd('admin.setRetention'),
    /** {asOf, leftWithoutDate:[studentId], categories:{photos:{months, students, due}, …}} computed by the server over all records. */
    retentionPreview: read('retention.preview'),
    storageInfo: op(() => info()),
    validate: op(() => { throw new ApiError('NOT_ALLOWED', 'Integrity is enforced by the server (constraints, revision checks) in the real app'); }),
    resetToSeed: demoOnly('Reset to demo data'),
    exportJson: demoOnly('Export of the whole database'),
    importJson: demoOnly('Import of a whole database'),
    /** The account desk (admin-accounts function; the principal with two-step done this session). */
    accounts: adminRemote.accounts,
    /** set({text, tone, until}) / clear() → school.announcement */
    announcement,
  };

  // ---------------- session: the signed-in user only ----------------
  const session = {
    personas() { return snap.persona ? [structuredClone(snap.persona)] : []; },
    current() { return snap.persona ? structuredClone(snap.persona) : null; },
    set() { throw new ApiError('NOT_ALLOWED', 'In the real app you are the person you signed in as'); },
    clear() { auth.signOut().catch(e => console.error(e)); },
  };

  // ---------------- offline register: what the register screen reads (UI reaches the queue only through api.sync) ----------------
  const sync = {
    /** [{id, date, marks:[{studentId, status}], queuedAt}] waiting on this phone, oldest first (this sign-in's only). */
    pending: op(() => queue.pending()),
    /** [{id, date, marks, queuedAt, failedAt, code, reason}] the server refused; never retried automatically. */
    failed: op(() => queue.failed()),
    /** → {sent, refused, waiting, droppedOtherUser} */
    sendNow: op(async () => { const { sent, refused, waiting, droppedOtherUser } = await flushQueue(); return { sent, refused, waiting, droppedOtherUser }; }),
    /** discard(id) → true when that could-not-send item was removed. */
    discard: op(id => queue.discard(id)),
    /** child marks on this phone not recorded by the school (waiting + could not send): what a sign-out would delete. */
    unsent: op(() => queue.unsent()),
  };

  // the tab is visible again or the connection is back: send what waits, then reload what is on screen
  const onFocus = () => {
    if (document.visibilityState !== 'visible' || snap.status !== 'active') return;
    flushQueue({ reload: false }).catch(e => console.error(toApiError(e))).finally(() => refresh().catch(e => console.error(toApiError(e))));
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onFocus);
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('online', onFocus); // the connection is back
  // a sign-out, or a session that now belongs to another user (SIGNED_IN / USER_UPDATED from another tab or client),
  // drops the snapshot at once; another user's data is then loaded fresh
  sb.auth.onAuthStateChange((event, session) => {
    const uid = session && session.user ? session.user.id : null;
    const switched = uid && shownUserId && uid !== shownUserId;
    if (event !== 'SIGNED_OUT' && !switched) return;
    gen++;
    if (stopNudges) { stopNudges(); stopNudges = null; }
    shownUserId = null; email = null;
    snap = SIGNED_OUT();
    emit();
    if (switched) refresh().catch(e => console.error(toApiError(e)));
  });

  const api = {
    mode: 'supabase',
    ready() {
      if (!readyPromise) {
        readyPromise = refresh().then(() => {
          // marks left on this phone from an earlier visit go out as soon as the app opens signed in
          if (snap.status === 'active') flushQueue().catch(e => console.error(toApiError(e)));
        });
        readyPromise.catch(() => { readyPromise = null; });
      }
      return readyPromise;
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getDb() { return snap.db; },
    /** {stale, at}: stale when the latest snapshot load failed; at = epoch ms of the last good one. */
    freshness() { return { ...fresh }; },
    onFreshness(fn) { freshListeners.add(fn); return () => freshListeners.delete(fn); },
    /** Refetch the snapshot now (after a payment window closes, etc.). */
    refresh: op(() => refresh().then(() => undefined)),
    session, people, setup: surface.setup, notices, threads, calendar, transport, fees, attendance, diary, care: surface.care, audit, admin,
    auth, consent, push, import: imports, reminders, curriculum, observations, progress, reports, photos, rights, oversight,
    school: surface.school, evaluations, signatures, health: surface.health, ptm: surface.ptm, learning: surface.learning, hr: surface.hr,
    medication: surface.medication, staffDocs: surface.staffDocs, analytics: surface.analytics, admissions: surface.admissions, inventory: surface.inventory,
    sync,
    incidents: surface.incidents, slips: surface.slips, menu: surface.menu, staffAttendance: surface.staffAttendance, cover: surface.cover, contacts: surface.contacts, ratios: surface.ratios,
    planner: surface.planner,
    _supabase: sb,
  };
  return api;
}
