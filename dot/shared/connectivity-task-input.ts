import { z } from "zod";

export const taskKinds = ["scheduled_call", "data_priority", "network_preference", "call_handling"] as const;
export const taskTriggers = ["time", "location", "both"] as const;
export const taskSchedules = ["one_time", "recurring", "until_target"] as const;
export const taskRecurrences = ["daily", "weekly", "monthly"] as const;

const date = z.preprocess(
  value => value === "" || value == null ? null : value,
  z.coerce.date().nullable(),
);
export const connectivityTaskSchema = z.object({
  kind: z.enum(taskKinds),
  triggerType: z.enum(taskTriggers),
  scheduleMode: z.enum(taskSchedules),
  title: z.string().trim().min(1).max(200),
  status: z.enum(["draft", "scheduled"]).optional(),
  scheduleStart: date.optional(),
  scheduleEnd: date.optional(),
  recurrence: z.enum(taskRecurrences).nullable().optional(),
  locationLabel: z.string().trim().max(200).nullable().optional(),
  targetDefinition: z.record(z.any()).nullable().optional(),
  targetProgress: z.number().int().min(0).optional(),
  details: z.record(z.any()).nullable().optional(),
});

/** Used before confirmation AND at persistence. Nothing here executes a task. */
export function normalizeConnectivityTask(raw: unknown, now = Date.now()) {
  if (!raw || typeof raw !== "object" || !taskKinds.includes((raw as any).kind)) {
    throw new Error("Unsupported task kind. Use scheduled_call for personal-assistance simulations, or data_priority, network_preference, call_handling.");
  }
  const input = connectivityTaskSchema.parse(raw);
  const status = input.status ?? (input.scheduleStart ? "scheduled" : "draft");
  if (status === "scheduled" && (!input.scheduleStart || input.scheduleStart.getTime() < now)) {
    throw new Error("Choose a future schedule start, or save an undated draft.");
  }
  if (input.scheduleEnd && (!input.scheduleStart || input.scheduleEnd <= input.scheduleStart)) {
    throw new Error("The schedule end must be after the start.");
  }
  if (input.triggerType !== "time" && !input.locationLabel) throw new Error("A location label is required.");
  if (input.scheduleMode === "recurring" && !input.recurrence) throw new Error("Choose daily, weekly, or monthly recurrence.");
  if (input.scheduleMode === "until_target" &&
      (!Number.isInteger(input.targetDefinition?.target) || input.targetDefinition!.target < 1)) {
    throw new Error("Until-target tasks need a positive integer target.");
  }
  // Only user-authored preferences are accepted. Simulation provenance, reports,
  // research evidence and execution results cannot be supplied by callers.
  const source = input.details || {};
  const details: Record<string, unknown> = { simulation: true };
  for (const field of ["recipient", "purpose", "country", "carrier", "mode"]) {
    if (typeof source[field] === "string") details[field] = source[field].trim().slice(0, 2000);
  }
  if (typeof source.useClonedVoice === "boolean") details.useClonedVoice = source.useClonedVoice;
  if ([8, 9].includes(Number(source.qciPriority))) details.qciPriority = Number(source.qciPriority);
  return {
    ...input, status,
    scheduleStart: status === "draft" ? null : input.scheduleStart!,
    scheduleEnd: status === "draft" ? null : input.scheduleEnd ?? null,
    details,
  };
}
