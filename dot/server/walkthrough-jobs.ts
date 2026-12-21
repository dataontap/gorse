import { sessionPool } from "@shared/db";
import { expectedRepositoryRevision } from "./git-activity-provenance";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { snapshot } from "./walkthrough-contract";
import { notifyWalkthroughRequester } from "./notification-targeting";
export async function transaction<T>(fn: (db: PoolClient) => Promise<T>) {
  const db = await sessionPool.connect();
  try {
    await db.query("BEGIN");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
export const configured = () =>
  (process.env.WALKTHROUGH_RECORDER_TOKEN?.length ?? 0) >= 32;
function servingRevision() {
  if (
    process.env.WALKTHROUGH_APP_REVISION &&
    /^[a-f0-9]{40}$/.test(process.env.WALKTHROUGH_APP_REVISION)
  )
    return process.env.WALKTHROUGH_APP_REVISION;
  if (process.env.NODE_ENV === "production")
    return expectedRepositoryRevision();
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}
export async function recorderAvailability(
  db: Pick<PoolClient, "query"> = sessionPool,
) {
  if (!configured())
    return {
      available: false,
      reason:
        "No isolated demo recorder configured. Existing recordings can still be played.",
    };
  const revision = servingRevision();
  if (!revision)
    return {
      available: false,
      reason:
        "Serving app revision is unknown. Configure the verified build revision before recording.",
    };
  const { rows } = await db.query(
    `SELECT revision FROM walkthrough_recorder_presence WHERE revision=$1 AND seen_at>now()-interval '90 seconds' LIMIT 1`,
    [revision],
  );
  return rows.length
    ? { available: true, revision: rows[0].revision }
    : {
        available: false,
        reason:
          "No online demo recorder matches this app revision. Start the matching recorder and retry; existing recordings are unchanged.",
      };
}
export async function enqueueCaptureRun(opts: {
  scenarioId: string;
  requestedByUserId: string | null;
  key?: string;
}) {
  return transaction(async (db) => {
    const { rows } = await db.query(
      `SELECT slug,steps,role FROM walkthrough_scenarios WHERE id=$1 AND is_active FOR UPDATE`,
      [opts.scenarioId],
    );
    if (!rows.length)
      return { error: "Scenario missing or inactive", status: 404 };
    const actor = opts.requestedByUserId;
    if (
      !actor ||
      !(
        await db.query(
          `SELECT 1 FROM users WHERE id=$1 AND enabled AND role IN ('owner','admin')`,
          [actor],
        )
      ).rowCount
    )
      return { error: "Not authorized", status: 403 };
    const same = await db.query(
      `SELECT id,status FROM walkthrough_runs WHERE scenario_id=$1 AND requested_by_user_id=$2 AND request_key=$3`,
      [opts.scenarioId, actor, opts.key ?? null],
    );
    if (same.rowCount)
      return { runId: same.rows[0].id, status: same.rows[0].status };
    const active = await db.query(
      `SELECT id,status FROM walkthrough_runs WHERE scenario_id=$1 AND status IN ('queued','recording','transcoding')`,
      [opts.scenarioId],
    );
    if (active.rowCount)
      return {
        error: "A request is already in progress for this scenario.",
        status: 409,
      };
    let spec;
    try {
      spec = snapshot(rows[0]);
    } catch {
      return {
        error:
          "Scenario contains an unsupported step. Edit it to use reviewed routes for this role.",
        status: 400,
      };
    }
    const capacity = await recorderAvailability(db);
    if (!capacity.available) return { error: capacity.reason!, status: 409 };
    const rr = await db.query(
      `INSERT INTO walkthrough_runs(scenario_id,version,status,requested_by_user_id,request_key,scenario_snapshot,recorder_revision,routes,lease_until) SELECT $1::varchar,coalesce(max(version),0)+1,'queued',$2,$3,$4,$5,$6,now()+interval '10 minutes' FROM walkthrough_runs WHERE scenario_id=$1::varchar RETURNING id`,
      [
        opts.scenarioId,
        actor,
        opts.key ?? null,
        spec,
        capacity.revision,
        JSON.stringify(spec.steps.map((s) => s.path)),
      ],
    );
    return { runId: rr.rows[0].id, status: "queued" };
  });
}
export async function claim(revision: string) {
  return transaction(async (db) => {
    await db.query(
      `INSERT INTO walkthrough_recorder_presence(revision,seen_at) VALUES($1,now()) ON CONFLICT(revision) DO UPDATE SET seen_at=now()`,
      [revision],
    );
    const rr = await db.query(
      `UPDATE walkthrough_runs SET status='recording',started_at=now(),claim_id=$2,lease_until=now()+interval '2 minutes' WHERE id=(SELECT id FROM walkthrough_runs WHERE status='queued' AND lease_until>now() AND recorder_revision=$1 ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id,claim_id AS claim,scenario_snapshot AS scenario`,
      [revision, randomUUID()],
    );
    return rr.rows[0] ?? null;
  });
}
export async function failRun(db: PoolClient, row: any, message: string) {
  await db.query(
    `UPDATE walkthrough_runs SET status='failed',error_message=$2,finished_at=now(),lease_until=NULL WHERE id=$1`,
    [row.id, message],
  );
  await notifyWalkthroughRequester(db, row, false);
}
export async function expireWalkthroughClaims() {
  await transaction(async (db) => {
    const r = await db.query(
      `SELECT id,scenario_id,requested_by_user_id FROM walkthrough_runs WHERE status IN ('queued','recording','transcoding') AND coalesce(lease_until,created_at+interval '1 hour')<now() LIMIT 25 FOR UPDATE SKIP LOCKED`,
    );
    for (const row of r.rows)
      await failRun(
        db,
        row,
        "Recorder did not finish in time. Check recorder availability and retry.",
      );
  });
}
