// The real app's offline register queue (Phase 6A). A register saved on patchy classroom data that the server could
// not be reached for (OFFLINE twice) is kept in this page's IndexedDB (database montessori.offline.v1) and sent later
// with the SAME request id, so the server records it once even if the first attempt did arrive.
// Only attendance.mark is ever queued (QUEUED_COMMANDS): never money, never anything else. Each item holds
// {requestId, name, args, queuedAt, by}: args are a date and {studentId, status} pairs — no names, no free text
// (queueableArgs drops anything else). The service worker never sees it. Where IndexedDB is missing or blocked a
// memory store stands in (the marks then last only until the page is closed).
// Not imported by the demo: demo writes are local and never offline.

export const QUEUED_COMMANDS = ['attendance.mark'];
export const QUEUE_DB = 'montessori.offline.v1';
const STORE = 'queue';
const KEY = 'items';
const EMPTY = () => ({ pending: [], failed: [] });

/** attendance.mark args reduced to what the command reads: [date, [{studentId, status}]]; any other field is dropped. */
export function queueableArgs(name, args) {
  if (!QUEUED_COMMANDS.includes(name)) throw new Error(`${name} is not queued`);
  const [date, entries] = args;
  return [date, Array.isArray(entries) ? entries.map(e => ({ studentId: e && e.studentId, status: e && e.status })) : entries];
}

/** In-memory store with the same shape (tests, and the fallback when IndexedDB cannot be used). */
export function memoryQueueStore() {
  let v = EMPTY();
  return {
    persistent: false,
    load: async () => structuredClone(v),
    save: async x => { v = structuredClone(x); },
  };
}

const wrap = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

/** IndexedDB-backed store (one record); rejects at open time when IndexedDB is unavailable. */
export async function indexedDbQueueStore(idb = globalThis.indexedDB) {
  if (!idb) throw new Error('IndexedDB is not available in this browser');
  const db = await new Promise((resolve, reject) => {
    const open = idb.open(QUEUE_DB, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore(STORE); };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('IndexedDB is blocked'));
  });
  const run = (mode, fn) => { const tx = db.transaction(STORE, mode); return wrap(fn(tx.objectStore(STORE))); };
  return {
    persistent: true,
    load: () => run('readonly', s => s.get(KEY)).then(v => (v && Array.isArray(v.pending) && Array.isArray(v.failed) ? v : EMPTY())),
    save: x => run('readwrite', s => s.put(x, KEY)).then(() => undefined),
  };
}

const marksOf = items => items.reduce((n, x) => n + (Array.isArray(x.args[1]) ? x.args[1].length : 0), 0);
const view = x => ({ id: x.requestId, date: x.args[0], marks: x.args[1], queuedAt: x.queuedAt,
  ...(x.failedAt ? { failedAt: x.failedAt, code: x.code, reason: x.reason } : {}) });

/**
 * The queue over a store. send(item) posts one item (throws ApiError); userId() → the signed-in user's id or null.
 * Items are read from the store before every step (another tab may share it); a flush runs one at a time per page.
 */
/** Errors that say "not now" rather than "no": the mark stays waiting (an expired sign-in is sent after the next one). */
export const KEEP_WAITING = ['OFFLINE', 'UNAUTHENTICATED', 'CONFLICT', 'RATE_LIMITED'];

// One writer at a time: every read-modify-write of the queue runs under a lock, so two tabs (or a flush and a new mark)
// never overwrite each other's change. In browsers the Web Locks API serialises across this site's tabs; where it is
// missing, a chain in this module serialises this page. Nothing is sent to the server while the lock is held.
let chain = Promise.resolve();
function locked(fn) {
  const locks = globalThis.navigator && globalThis.navigator.locks;
  if (locks && typeof locks.request === 'function') return locks.request(QUEUE_DB, () => fn());
  const p = chain.then(() => fn());
  chain = p.catch(() => {});
  return p;
}

export function createOfflineQueue({ store, send, userId, now }) {
  let storeP = null;
  const st = () => (storeP ||= Promise.resolve(typeof store === 'function' ? store() : store));
  const load = async () => (await st()).load();
  const save = async q => (await st()).save(q);
  /** load → fn(q) changes q in place → save, under the lock; → fn's result */
  const mutate = fn => locked(async () => { const q = await load(); const r = await fn(q); await save(q); return r; });
  let running = null;

  async function enqueue({ requestId, name, args, by }) {
    if (!QUEUED_COMMANDS.includes(name)) throw new Error(`${name} is not queued`);
    const item = { requestId, name, args: queueableArgs(name, args), queuedAt: now(), by };
    await mutate(q => { q.pending.push(item); });
  }

  /** Send in queue order until the network fails. → {sent, refused, waiting, droppedOtherUser, outcomes: Map(id → {ok:true, value} | {ok:false, error})} */
  function flush() {
    if (running) return running;
    running = (async () => {
      const out = { sent: 0, refused: 0, waiting: 0, droppedOtherUser: 0, outcomes: new Map() };
      const uid = await userId();
      if (!uid) { out.waiting = (await load()).pending.length; return out; }
      {
        // another user's items are never sent under this one: dropped, counted
        const keep = x => x.by === uid;
        out.droppedOtherUser = await mutate(q => {
          const n = q.pending.filter(x => !keep(x)).length + q.failed.filter(x => !keep(x)).length;
          q.pending = q.pending.filter(keep); q.failed = q.failed.filter(keep);
          return n;
        });
        if (out.droppedOtherUser) console.warn(`offline queue: ${out.droppedOtherUser} item(s) of another sign-in dropped`);
      }
      for (;;) {
        const item = (await load()).pending[0];
        if (!item) break;
        if (item.by !== (await userId())) break; // the sign-in changed mid-way: the next flush drops them
        let result;
        try { result = await send(item); } catch (e) {
          if (e && KEEP_WAITING.includes(e.code)) break; // no answer, or a short-lived failure: try again later
          await mutate(q => {
            q.pending = q.pending.filter(x => x.requestId !== item.requestId);
            q.failed.push({ ...item, failedAt: now(), code: (e && e.code) || 'INTERNAL', reason: (e && e.message) || 'Refused by the server' });
          });
          out.refused++; out.outcomes.set(item.requestId, { ok: false, error: e });
          continue;
        }
        await mutate(q => { q.pending = q.pending.filter(x => x.requestId !== item.requestId); });
        out.sent++; out.outcomes.set(item.requestId, { ok: true, value: result });
      }
      out.waiting = (await load()).pending.filter(x => x.by === uid).length;
      return out;
    })().finally(() => { running = null; });
    return running;
  }

  const mine = async () => { const uid = await userId(); const q = await load(); return { pending: q.pending.filter(x => x.by === uid), failed: q.failed.filter(x => x.by === uid) }; };
  return {
    enqueue, flush,
    /** this user's waiting items (oldest first) and could-not-send items, as {id, date, marks, queuedAt[, failedAt, code, reason]} */
    pending: async () => (await mine()).pending.map(view),
    failed: async () => (await mine()).failed.map(view),
    hasPending: async () => (await mine()).pending.length > 0,
    /** removes one of this user's could-not-send items → true when it was there */
    async discard(id) {
      const uid = await userId();
      return mutate(q => {
        const n = q.failed.length;
        q.failed = q.failed.filter(x => !(x.requestId === id && x.by === uid));
        return q.failed.length !== n;
      });
    },
    /** the number of child marks on this device not recorded by the school (waiting + could not send, any sign-in) */
    unsent: async () => { const q = await load(); return marksOf(q.pending) + marksOf(q.failed); },
    /** deletes everything → the number of child marks deleted */
    clear: () => mutate(q => { const n = marksOf(q.pending) + marksOf(q.failed); q.pending = []; q.failed = []; return n; }),
    /** drops a could-not-send item again (a refusal the teacher already saw on screen) */
    forget: id => mutate(q => { q.failed = q.failed.filter(x => x.requestId !== id); }),
  };
}
