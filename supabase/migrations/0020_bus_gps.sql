-- Phase 10: bus positions from the school's own GPS tracking server (forward-only: 0001–0019 are never edited).
-- Each bus carries a GPS device that reports to the school's tracking server. The cron-daily function's `gps` step reads
-- every tracked bus's latest positions server-side (the login for each bus is a function secret, GPS_<KEY>_USER and
-- GPS_<KEY>_PASSWORD, never a database row) and records them into the running trip through the same rules as the
-- driver's phone (transport.recordGpsPositions). No table, policy, snapshot or load_slice change: a route's `gps`
-- ({key, deviceRef}) and a trip's `gps` status ({lastAt, checkedAt, error}) are fields of the existing JSONB documents,
-- read by exactly the roles that read those rows today.
--
-- cron-gps: every minute, the same call as 0016's cron-trips (functions address and cron secret from Vault), asking only
-- for the gps step. One call reads up to 4 rounds 15 s apart and stops early when no tracked trip is running, so the
-- function returns within about 50 s, before the next minute's call; the 60 s pg_net timeout covers it.

select cron.schedule(
  'cron-gps',
  '* * * * *',
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'functions_url') || '/cron-daily',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Cron-Secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{"steps":["gps"]}'::jsonb,
    timeout_milliseconds := 60000
  )
  $job$
);
