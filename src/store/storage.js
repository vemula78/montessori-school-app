// Storage adapter: the whole Db as one JSON document under one key.
// Every write goes through commit(fn): re-read the stored blob, apply fn to that fresh copy
// (so another tab's newer rev is never overwritten), bump rev, write, notify. A write that the
// browser refuses (quota) is NOT applied: memory stays equal to storage and the caller gets
// STORAGE_QUOTA, so a retry cannot record the same thing twice.
// A corrupt or unknown-version blob is copied aside before anything else and never silently wiped.
// Subscribers are called as fn(db, info); when info.status !== 'ok' db is null and the UI must
// show recovery (reset to demo data / import a backup).
// Known limit: two tabs committing at the same instant are not serialised (no lock in Web Storage);
// the backend replaces this with a database transaction and sequence.
// The backend is injected ({getItem, setItem}) so tests use a Map; the browser passes localStorage.

import { SCHEMA_VERSION, RETENTION_KEYS, V5_COLLECTIONS, V5_SCHOOL_KEYS, V6_COLLECTIONS, V7_COLLECTIONS, V8_COLLECTIONS, V9_COLLECTIONS, V10_COLLECTIONS, V11_COLLECTIONS } from './schema.js';
import { DomainError } from '../domain/ids.js';
import { appendAudit } from '../domain/audit.js';
import { validateDb, checkStructure } from '../domain/validate.js';

// v2: the school was renamed (03-Oct-2026). v3: Phase 3 added Learning (04-Oct-2026); migrate() would give a returning
// visitor empty Learning lists, so a fresh key gives every demo visitor the full sample data instead.
// v4: absences and pick-up (11-Oct-2026), for the same reason. v5: wave 2 (progress reports, signatures, school settings;
// 24-Oct-2026).
// v13: Phase 10 (09-Dec-2026): Bus Route 1 carries its bus GPS name (route.gps) and the sample data is current again.
export const DB_KEY = 'montessori.db.v13';
export const OLD_DB_KEYS = ['montessori.db.v1', 'montessori.db.v2', 'montessori.db.v3', 'montessori.db.v4', 'montessori.db.v5', 'montessori.db.v6', 'montessori.db.v7', 'montessori.db.v8', 'montessori.db.v9', 'montessori.db.v10', 'montessori.db.v11', 'montessori.db.v12'];
export const CORRUPT_PREFIX = 'montessori.db.corrupt.';
export const APPROX_QUOTA_BYTES = 5 * 1024 * 1024;

/** In-memory backend with the localStorage shape (tests, and fallback when localStorage is unavailable). */
export function memoryBackend(map = new Map()) {
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    keys: () => [...map.keys()],
    map,
  };
}

/**
 * Versioned migration hook (runs on load, commit and import of an older document).
 * v1 -> v2 (Phase 3): the six new collections as empty arrays, students.leftOn = null (unknown), school.retention all
 * null (not decided). v2 -> v3 (administration): dataRequests = [], school.announcement = null.
 * v3 -> v4 (care): leaveRequests, pickupContacts, pickups = []. v4 -> v5 (wave 2): the v5 collections = [], the v5 school
 * settings null (students keep no level until the principal sets one). v5 -> v6 (staff leave): leaveTypes,
 * staffLeaveRequests, leaveAdjustments = []. v6 -> v7 (batch 2): medAuthorisations, medDoses, staffDocuments = []. v7 -> v8 (Phase 4): enquiries, inventoryItems,
 * inventoryMovements = []. v8 -> v9 (Phase 5): incidents, slips, slipReplies, menuWeeks, staffAttendance, coverAssignments = []. v9 -> v10 (Phase 6B): noticeStaffReceipts, contactRequests = []. v10 -> v11 (Phase 7A): pickupChanges, lessonPlans = []. Nothing is dropped or rewritten. Never throws on a malformed document: checkStructure reports it.
 * Newer versions are refused by parse().
 */
export function migrate(db) {
  if (db.schemaVersion === 1) {
    for (const c of ['presentations', 'observations', 'photos', 'progressEvents', 'reports', 'consents']) if (!Array.isArray(db[c])) db[c] = [];
    if (Array.isArray(db.students)) for (const s of db.students) if (s && typeof s === 'object' && s.leftOn === undefined) s.leftOn = null;
    if (db.school && typeof db.school === 'object' && !db.school.retention) db.school.retention = Object.fromEntries(RETENTION_KEYS.map(k => [k, null]));
    db.schemaVersion = 2;
  }
  if (db.schemaVersion === 2) {
    if (!Array.isArray(db.dataRequests)) db.dataRequests = [];
    if (db.school && typeof db.school === 'object' && db.school.announcement === undefined) db.school.announcement = null;
    db.schemaVersion = 3;
  }
  if (db.schemaVersion === 3) {
    for (const c of ['leaveRequests', 'pickupContacts', 'pickups']) if (!Array.isArray(db[c])) db[c] = [];
    db.schemaVersion = 4;
  }
  if (db.schemaVersion === 4) {
    for (const c of V5_COLLECTIONS) if (!Array.isArray(db[c])) db[c] = [];
    if (db.school && typeof db.school === 'object') for (const k of V5_SCHOOL_KEYS) if (db.school[k] === undefined) db.school[k] = null;
    db.schemaVersion = 5;
  }
  if (db.schemaVersion === 5) {
    for (const c of V6_COLLECTIONS) if (!Array.isArray(db[c])) db[c] = [];
    db.schemaVersion = 6;
  }
  if (db.schemaVersion === 6) {
    for (const c of V7_COLLECTIONS) if (!Array.isArray(db[c])) db[c] = [];
    db.schemaVersion = 7;
  }
  if (db.schemaVersion === 7) {
    for (const c of V8_COLLECTIONS) if (!Array.isArray(db[c])) db[c] = [];
    db.schemaVersion = 8;
  }
  if (db.schemaVersion === 8) {
    for (const c of V9_COLLECTIONS) if (!Array.isArray(db[c])) db[c] = [];
    db.schemaVersion = 9;
  }
  if (db.schemaVersion === 9) {
    for (const c of V10_COLLECTIONS) if (!Array.isArray(db[c])) db[c] = [];
    db.schemaVersion = 10;
  }
  if (db.schemaVersion === 10) {
    for (const c of V11_COLLECTIONS) if (!Array.isArray(db[c])) db[c] = [];
    db.schemaVersion = 11;
  }
  if (db.schemaVersion === SCHEMA_VERSION) return db;
  throw new DomainError('STORAGE_CORRUPT', `No migration from schemaVersion ${db.schemaVersion}`);
}

export class Storage {
  /**
   * @param {{backend:{getItem:Function,setItem:Function}, seedFn:()=>any, key?:string, clock?:()=>Date}} opts
   */
  constructor({ backend, seedFn, key = DB_KEY, clock = () => new Date(), persistent = true, persistenceNote = null }) {
    this.backend = backend;
    this.seedFn = seedFn;
    this.key = key;
    this.clock = clock;
    this.persistent = persistent;           // false = in-memory fallback: nothing survives a reload
    this.persistenceNote = persistenceNote; // why browser storage could not be used
    this.db = null;
    this.status = 'empty'; // 'ok' | 'corrupt' | 'unsupportedVersion' | 'missing'
    this.writeFailed = false; // last write was refused (that change was not applied)
    this.corruptKey = null;
    this.lastError = null;
    this.listeners = new Set();
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  notify() { const info = this.info(); for (const fn of this.listeners) fn(this.db, info); }

  /** Parse and check a raw blob. Returns {db} or {status, error}. */
  parse(raw) {
    let obj;
    try { obj = JSON.parse(raw); } catch (e) { return { status: 'corrupt', error: `Stored data is not valid JSON (${e.message})` }; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { status: 'corrupt', error: 'Stored data is not an object' };
    if (obj.schemaVersion !== SCHEMA_VERSION) {
      if (Number.isInteger(obj.schemaVersion) && obj.schemaVersion > 0 && obj.schemaVersion < SCHEMA_VERSION) {
        try { obj = migrate(obj); } catch (e) { return { status: 'unsupportedVersion', error: e.message }; }
      } else {
        return { status: 'unsupportedVersion', error: `Unknown schemaVersion ${obj.schemaVersion} (this app reads ${SCHEMA_VERSION})` };
      }
    }
    const bad = checkStructure(obj).violations;
    if (bad.length) return { status: 'corrupt', error: `Stored data is structurally invalid: ${bad.slice(0, 3).map(x => `${x.entity} ${x.message}`).join('; ')}${bad.length > 3 ? ` (+${bad.length - 3} more)` : ''}` };
    return { db: obj };
  }

  /** Copy a bad blob aside before anything else touches it. */
  preserve(raw, status, error) {
    const base = `${CORRUPT_PREFIX}${this.clock().toISOString()}`;
    let k = base;
    for (let n = 2; this.backend.getItem(k) !== null && this.backend.getItem(k) !== raw; n++) k = `${base}-${n}`;
    try { this.backend.setItem(k, raw); this.corruptKey = k; } catch (e) {
      this.corruptKey = null;
      error = `${error}; could not save a copy (${e.name || e.message}) — the original is left untouched under ${this.key}`;
    }
    this.status = status;
    this.lastError = error;
    this.db = null;
  }

  /** @returns {{status:'seeded'|'ok'|'corrupt'|'unsupportedVersion', error?:string, corruptKey?:string|null}} */
  load() {
    const raw = this.backend.getItem(this.key);
    if (raw === null || raw === undefined) {
      for (const k of this.key === DB_KEY ? OLD_DB_KEYS : []) { try { this.backend.removeItem?.(k); } catch { /* best effort */ } }
      const db = this.seedFn();
      db.rev = 0;
      this.write(db);
      this.db = db;
      this.status = 'ok';
      return { status: 'seeded' };
    }
    const p = this.parse(raw);
    if (!p.db) {
      this.preserve(raw, p.status, p.error);
      return { status: p.status, error: this.lastError, corruptKey: this.corruptKey };
    }
    this.db = p.db;
    this.status = 'ok';
    this.lastError = null;
    return { status: 'ok' };
  }

  /** Write db or throw STORAGE_QUOTA. The caller installs db in memory only after this succeeds. */
  write(db) {
    try {
      this.backend.setItem(this.key, JSON.stringify(db));
      this.writeFailed = false;
    } catch (e) {
      this.writeFailed = true;
      this.lastError = `Browser storage refused the write (${e.name || e.message}). That change was NOT saved. Export a backup (Settings) and free space before continuing.`;
      throw new DomainError('STORAGE_QUOTA', this.lastError);
    }
  }

  /** Highest rev known (stored blob or memory), for writes that replace the whole document. */
  latestRev() {
    let stored = -1;
    try { const r = JSON.parse(this.backend.getItem(this.key)).rev; if (Number.isInteger(r)) stored = r; } catch { /* unreadable: ignore */ }
    return Math.max(stored, this.db ? this.db.rev : -1);
  }

  markMissing() {
    this.db = null;
    this.status = 'missing';
    this.lastError = 'Stored data was removed (another tab or browser settings). Reset to demo data or import a backup.';
  }

  /** Write a replacement document; install and notify only if the write succeeds. */
  replaceWith(db) {
    db.rev = this.latestRev() + 1;
    this.write(db);
    this.db = db;
    this.status = 'ok';
    this.lastError = null;
    this.notify();
  }

  /**
   * Apply fn to a fresh copy of the stored document and persist it. If fn throws, nothing changes.
   * Returns fn's result.
   */
  commit(fn) {
    if (this.status !== 'ok' || !this.db) throw new DomainError('STORAGE_CORRUPT', this.lastError || 'Data is not loaded');
    const raw = this.backend.getItem(this.key);
    if (raw === null || raw === undefined) {
      // Cleared elsewhere: never resurrect it from this tab's memory.
      this.markMissing();
      this.notify();
      throw new DomainError('STORAGE_CORRUPT', this.lastError);
    }
    const p = this.parse(raw);
    if (!p.db) {
      this.preserve(raw, p.status, p.error);
      this.notify();
      throw new DomainError('STORAGE_CORRUPT', this.lastError);
    }
    const base = p.db; // includes any newer rev written by another tab
    const result = fn(base);
    base.rev = (base.rev || 0) + 1;
    this.write(base); // throws STORAGE_QUOTA → nothing installed, nothing applied
    this.db = base;
    this.notify();
    return result;
  }

  /**
   * Called for the browser `storage` event on our key (another tab wrote). The event's value may be
   * stale (events can arrive late), so the current blob is re-read and only a newer rev is accepted.
   */
  handleExternalChange() {
    const raw = this.backend.getItem(this.key);
    if (raw === null || raw === undefined) { this.markMissing(); this.notify(); return; }
    const p = this.parse(raw);
    if (!p.db) { this.preserve(raw, p.status, p.error); this.notify(); return; }
    if (!this.db || this.status !== 'ok' || p.db.rev > this.db.rev) {
      this.db = p.db;
      this.status = 'ok';
      this.lastError = null;
      this.notify();
    }
  }

  /** Replace everything with fresh seed data. Idempotent apart from rev and the audit row. */
  resetToSeed(ctx) {
    const fresh = this.seedFn();
    appendAudit(fresh, ctx, { entity: 'db', entityId: '-', action: 'resetToSeed', summary: 'all data replaced with demo seed' });
    this.replaceWith(fresh);
    return { status: 'ok' };
  }

  exportJson() {
    if (!this.db) throw new DomainError('STORAGE_CORRUPT', 'Nothing loaded to export');
    return JSON.stringify(this.db, null, 2);
  }

  /**
   * Import a previously exported document. Refused (VALIDATION, details = violations) if it is
   * unreadable, the wrong version, or has any integrity error; warnings are returned.
   */
  importJson(text, ctx) {
    const p = this.parse(text);
    if (!p.db) throw new DomainError('VALIDATION', `Import refused: ${p.error}`);
    const violations = validateDb(p.db);
    const errors = violations.filter(x => x.severity !== 'warning');
    if (errors.length) {
      throw new DomainError('VALIDATION', `Import refused: ${errors.length} integrity error(s), e.g. ${errors.slice(0, 3).map(x => `${x.code} ${x.entity} ${x.id}`).join('; ')}`, errors);
    }
    const db = p.db;
    appendAudit(db, ctx, { entity: 'db', entityId: '-', action: 'importJson', summary: `imported document, ${violations.length} warnings` });
    this.replaceWith(db);
    return { violations };
  }

  info() {
    const raw = this.backend.getItem(this.key);
    return {
      bytesUsed: raw ? raw.length : 0, // characters of the stored JSON (≈ bytes for ASCII)
      approxQuotaBytes: APPROX_QUOTA_BYTES,
      status: this.status,
      unsaved: false, // failed writes are never applied, so memory never holds unsaved changes
      writeFailed: this.writeFailed,
      persistent: this.persistent,
      persistenceNote: this.persistenceNote,
      corruptKey: this.corruptKey,
      lastError: this.lastError,
      rev: this.db ? this.db.rev : null,
    };
  }
}
