---
name: Startup table-creation loop is fragile
description: The big startup table loop runs in ONE transaction that aborts partway; new tables/migrations must be self-contained.
---

# Startup table-creation loop is fragile

`main.py`'s big startup table-creation block (the `tables_to_create` dict + loop)
runs every table create/alter inside **one shared transaction with a single commit
at the end**. If any statement errors, Postgres aborts the whole transaction and
every later statement fails with "current transaction is aborted, commands ignored
until end of transaction block" — so all tables/migrations *after* the failing one
are silently skipped.

There is a long-standing failure early in that loop: the `beta_testers` migration
tries to `DROP COLUMN user_id` but view `current_beta_testers` depends on it, which
aborts the transaction. Everything ordered after `beta_testers` in the dict never
runs on a fresh-ish DB.

**Why:** adding a new table to the dict (e.g. `purchase_token_rewards`) appeared to
do nothing — the table was never created because the transaction had already aborted.

**How to apply:** do NOT rely on the shared loop for new tables or one-off
migrations. Add them as a **self-contained block right after the loop** using its own
`get_db_connection()` and per-statement `commit()`/`rollback()`, so one failure can't
poison the rest. See the "DOTM reward integrity migrations" block in `main.py`.
