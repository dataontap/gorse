import { applicationPool } from "@shared/db";
import { normalizeConnectivityTask } from "@shared/connectivity-task-input";

/** Deliberately has no call, voice, carrier or routing adapter dependencies. */
export async function saveSimulationTask(userId: string, raw: unknown, origin: "agent" | "manual", id?: number) {
  const q = await applicationPool.connect();
  try {
    await q.query("BEGIN");
    let previous: any;
    if (id !== undefined) {
      previous = (await q.query("SELECT * FROM connectivity_events WHERE id=$1 AND user_id=$2 FOR UPDATE", [id, userId])).rows[0];
      if (!previous) { await q.query("ROLLBACK"); return null; }
      if (previous.details?.simulation !== true || previous.scheduled_call_id || previous.acr_rule_key) {
        throw new Error("This is a legacy event. Create a new simulation draft instead; its existing scheduling links are unchanged.");
      }
      if (!["draft", "scheduled", "upcoming"].includes(previous.status)) throw new Error("Only drafts and scheduled tasks can be edited.");
      const changes = raw as any;
      if (changes.kind && changes.kind !== previous.kind) throw new Error("Create a new task to change its kind.");
      raw = {
        kind: previous.kind, triggerType: previous.trigger_type, scheduleMode: previous.schedule_mode,
        title: previous.title, scheduleStart: previous.schedule_start, scheduleEnd: previous.schedule_end,
        recurrence: previous.recurrence, locationLabel: previous.location_label,
        targetDefinition: previous.target_definition, targetProgress: previous.target_progress,
        status: previous.status === "upcoming" ? "scheduled" : previous.status,
        ...changes, details: { ...previous.details, ...changes.details },
      };
    }
    const value = normalizeConnectivityTask(raw);
    const args = [
      userId, value.kind, value.triggerType, value.scheduleMode, value.title,
      value.scheduleStart, value.scheduleEnd, value.recurrence ?? null, value.locationLabel ?? null,
      value.targetDefinition ? JSON.stringify(value.targetDefinition) : null, value.targetProgress ?? 0,
      value.status, previous?.origin ?? origin, JSON.stringify(value.details),
    ];
    const result = id === undefined
      ? await q.query(`INSERT INTO connectivity_events
          (user_id,kind,trigger_type,schedule_mode,title,schedule_start,schedule_end,recurrence,
           location_label,target_definition,target_progress,status,origin,details)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14::jsonb) RETURNING id`, args)
      : await q.query(`UPDATE connectivity_events SET
          user_id=$1,kind=$2,trigger_type=$3,schedule_mode=$4,title=$5,schedule_start=$6,schedule_end=$7,
          recurrence=$8,location_label=$9,target_definition=$10::jsonb,target_progress=$11,status=$12,
          origin=$13,details=$14::jsonb,updated_at=now() WHERE id=$15 RETURNING id`, [...args, id]);
    if (!result.rows[0]) throw new Error("Task was not saved.");
    await q.query("COMMIT");
    return Number(result.rows[0].id);
  } catch (error) {
    await q.query("ROLLBACK");
    throw error;
  } finally { q.release(); }
}
