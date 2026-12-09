// The cron-daily `gps` step (Phase 10) with every outside effect passed in (node-testable; cron-daily gives it the
// database reads, the command runner, the clock, the secrets and fetch). Each round lists the active, real trips on
// routes with bus GPS, reads every bus at once from the tracking server (gps-providers.js) and records each trip on its
// own through transport.recordGpsPositions, so one bus's failure never stops the others. Rounds are 15 s apart (at
// most 4), stop early when no tracked trip is running, and no round starts after 46 s or reads past 50 s from the
// start, so a run ends before the next minute's. The report counts only: never a key, an address or a credential.

import { readLatest, gpsConfigProblem, GPS_TIMEOUT_MS } from './gps-providers.js';

export const GPS_ROUND_GAP_MS = 15000, GPS_LAST_START_MS = 46000, GPS_BUDGET_MS = 50000, GPS_ROUNDS_MAX = 4;

/**
 * opts: {rounds (1–GPS_ROUNDS_MAX), startedMs (when the request began)}
 * io: {env(name) → string; tracked() → [{tripId, gps:{key, deviceRef}}]; record(tripId, fixes, status) → the command's
 *      result (throws on refusal; a refusal with code VALIDATION, e.g. a trip that ended since it was listed, is skipped);
 *      now() → ms; sleep(ms); fetch; log?(text)}
 * → {configured, rounds:[…]} or, for a configuration the job cannot use, {error, rounds} (the step then counts as failed).
 */
export async function gpsStep({ rounds = GPS_ROUNDS_MAX, startedMs }, io) {
  const cfg = { provider: io.env('GPS_PROVIDER') || '', baseUrl: io.env('GPS_SERVER_URL') || '' };
  const problem = gpsConfigProblem(cfg);
  const out = [];
  for (let i = 0; i < rounds; i++) {
    if (i) {
      if (io.now() + GPS_ROUND_GAP_MS - startedMs > GPS_LAST_START_MS) break;
      await io.sleep(GPS_ROUND_GAP_MS);
    }
    const tracked = await io.tracked();
    const round = { trips: tracked.length, accepted: 0, rejected: 0, stale: 0, invalid: 0, stopEvents: 0, skipped: 0, errors: {} };
    out.push(round);
    if (!tracked.length) break;
    const timeoutMs = Math.max(1000, Math.min(GPS_TIMEOUT_MS, GPS_BUDGET_MS - (io.now() - startedMs)));
    const reads = await Promise.all(tracked.map(t => {
      if (problem) return { error: problem.code };
      const user = io.env(`GPS_${t.gps.key}_USER`) || '', password = io.env(`GPS_${t.gps.key}_PASSWORD`) || '';
      if (!user || !password) return { error: 'no_login' }; // no request without a login
      return readLatest({ ...cfg, user, password, deviceRef: t.gps.deviceRef ?? null }, { fetch: io.fetch, timeoutMs });
    }));
    for (let k = 0; k < tracked.length; k++) {
      const read = reads[k];
      round.invalid += read.invalid || 0;
      try {
        const r = await io.record(tracked[k].tripId, read.error ? [] : read.fixes, read.error ?? null);
        round.accepted += r.accepted; round.rejected += r.rejected; round.stale += r.stale; round.stopEvents += r.newEvents.length;
        if (r.gps.error) round.errors[r.gps.error] = (round.errors[r.gps.error] || 0) + 1;
      } catch (e) {
        if (e && e.code === 'VALIDATION') round.skipped += 1;
        else {
          round.errors.failed = (round.errors.failed || 0) + 1;
          if (io.log) io.log(`cron-daily gps: one trip failed (${String((e && e.code) || 'error').slice(0, 40)})`);
        }
      }
    }
  }
  return problem && problem.message ? { error: problem.message, rounds: out } : { configured: !problem, rounds: out };
}
