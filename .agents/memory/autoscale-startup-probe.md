---
name: Autoscale startup probe / "build failed" with no install error
description: How to diagnose and avoid Cloud Run autoscale promote/health-check timeouts caused by heavy import-time work
---

# Autoscale "build failed" that is really a startup-probe timeout

**Symptom:** A publish/deploy reports "build failed" but the pip/install logs are
clean. The build log stops at `Creating Autoscale service` (it never reaches
`upsertCloudRunService completed → Deployment successful`). The `openai 1.99.9
incompatible (litellm/instructor need >=2.x)` pip line is a NON-FATAL warning that
also appears in successful builds — it is a red herring, not the cause.

**Real cause:** The container is created but never returns 200 on `GET /` within the
Cloud Run startup-probe deadline (~2 min observed: container killed exactly 2 min
after boot). That is a PROMOTE / health-check failure, not a build/dependency failure.

**Why it happens here:** gunicorn workers cannot answer ANY request (not even a
template-only `GET /`) until `main.py` finishes importing. `main.py` did a lot of
slow, blocking I/O at module/import time, in EACH of the `-w 4` workers:
- ~28s of heavy library imports (web3, firebase_admin, google-genai, etc.) — this is
  the bulk and is unavoidable per worker (don't use `--preload` if you start daemon
  threads at import, they don't survive fork).
- `create_stripe_products()` = ~15 sequential Stripe API calls (prod log hung right
  here, immediately after "Stripe API key loaded").
- DB data-scan backfills + the activation worker's first pass.

**Fix that worked:** Keep imports + the fast idempotent table/`IF NOT EXISTS` DDL +
`lines_service.init()` (fast small-table schema) synchronous, but move the SLOW
deferrable work (Stripe product setup, `backfill_from_history`,
`backfill_stuck_user`, `start_worker`) into a `_deferred_startup()` daemon thread
started at import. Import then completes fast → workers ready → `GET /` 200 →
probe passes. The slow work finishes in the background while the app already serves.

**Gotchas:**
- Do NOT set psycopg2 `SimpleConnectionPool(minconn=0)` to "skip connecting at
  import": with minconn=0 every `putconn` CLOSES the connection (no pooling/reuse) —
  a runtime regression. The import slowness was library imports, not the 1 DB
  connect. Keep `minconn=1`.
- Keep `lines_service.init()` (or any module whose functions routes call at request
  time) synchronous, so there's no cold-start window where a worker is "ready" but
  its dependencies aren't wired. Only defer the genuinely slow, non-critical work.

**How to confirm:** `fetch_deployment_logs` for the failed window — look for the
boot timeline (gunicorn start → DB pool → "Stripe API key loaded") and where it
goes silent, then the kill ~2 min after boot. Compare build-log tails of a known
SUCCESS vs the failures (success ends "Deployment successful"; failures stop at
"Creating Autoscale service").

## Second cause: concurrent multi-worker startup DDL (advisory lock)

After deferring the slow network work above, a later deploy still failed the probe.
**Cause:** with `gunicorn -w 4`, every worker imports `main.py` concurrently and each
ran the heavy startup DDL — the big table-creation block PLUS `ALTER`/`DROP`
migrations (e.g. dropping stray UNIQUE constraints/indexes off an audit table).
Concurrent `ALTER`/`DROP` take Postgres `ACCESS EXCLUSIVE` locks, so the 4 workers
serialize on each other; total time blew past the ~2-min startup probe and the
container was killed. Prod logs hung in all 4 workers right after the last
synchronous log line, before any "creating tables" log.

**Fix:** gate ALL schema DDL behind a session-level Postgres advisory lock
(`pg_try_advisory_lock` on a dedicated held pool connection). Exactly ONE worker
wins and runs the DDL; the others skip it and boot immediately, then the winner
releases (`pg_advisory_unlock`) and returns the connection before the deferred
thread starts.

**Why / rule:** Per-worker startup DDL across N workers is fragile — any `ALTER`/`DROP`
turns into N-way `ACCESS EXCLUSIVE` serialization. Run schema changes in one worker
only. **Critical:** separate per-worker WIRING (module globals like a service's
`_get_db_connection`/`_oxio_service`) from one-time DDL — the wiring must still run in
EVERY worker, only the DDL is gated (e.g. `init(..., run_schema=bool)`: always wire
globals, run `_ensure_schema()` only when the flag is set).

**Tradeoff accepted:** non-winners skip DDL and may serve before the winner finishes
migrating. Safe in prod because the schema already exists; a brand-new/empty DB could
briefly hit missing-table errors. Don't add a blocking schema-readiness wait — it
reintroduces the very startup stall this fixes.

## Third cause: gunicorn default 30s --timeout kills slow-booting workers

After the deferred-startup + advisory-lock fixes, publishing regressed again to a
promote/health-check timeout (build log stops at "Creating Autoscale service";
prod runtime logs boot 4 workers, log "Database connection pool initialized" ~50s
later, then go SILENT; container killed ~2 min after boot).

**Cause:** the deploy run command was `gunicorn ... -w 4 main:app` with NO
`--timeout`, so gunicorn's default 30s applies. A gunicorn worker does NOT send
heartbeats while it is still importing the app (before its run loop). main.py's
per-worker cold import (huge bloated .pythonlibs + web3/firebase_admin/google-genai/
openai/flask-restx/socketio) takes well over 30s, so the arbiter treated each
booting worker as hung, SIGKILLed it, and restarted it — an endless boot loop that
never produced a serving worker, so GET / never returned 200 and the probe failed.
Running `-w 4` made it worse: 4 cold imports thrash the container disk in parallel,
inflating each worker's import time.

**Fix:** set a generous startup grace and cut cold-start parallelism via the
deployment run command (deployConfig, NOT direct .replit edits — those are blocked):
`gunicorn --bind=0.0.0.0:5000 --reuse-port --workers 2 --threads 4 --timeout 120
--graceful-timeout 30 main:app`. `--timeout 120` lets the slow import finish without
being killed; fewer workers + threads keeps request concurrency for this I/O-bound
app while halving cold-import disk thrash. Autoscale scales out by INSTANCES, so
fewer workers/instance is the right pattern (1-2 workers/instance).

**Rule:** for heavy-import Python apps on autoscale, always set gunicorn `--timeout`
well above the real cold-import time and prefer few workers + threads over many
sync workers. A worker killed mid-import never serves, so the probe can never pass.

**Outstanding (not yet done, risky):** .pythonlibs is bloated with packages that no
code imports (litellm, instructor, transformers, llama-index*, livekit*,
opentelemetry-instrumentation-openai, sift-stack-py, cognee). The deploy image
carries .pythonlibs as-is (build log shows "Requirement already satisfied" for them),
so they inflate both the ~14-min build and cold-start disk reads. Uninstalling them
(and dropping the unused requirements.txt lines 7-9, 33) would speed both, but risks
the working dev env, so it was left as a follow-up rather than done blindly.
