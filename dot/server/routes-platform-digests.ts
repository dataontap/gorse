// Task #764 — StandUps & Meetings: Platform Change Digest routes.
//
// Admin/Owner-gated API for listing, viewing, generating, backfilling, and
// downloading (Markdown / CSV / statement-style PDF) platform change digests.

import { Router } from "express";
import { z } from "zod";
import { requireAdmin } from "./middleware/auth";
import {
  listDigests,
  getDigest,
  generateDigest,
  backfillYear,
  weeklyPeriodContaining,
  monthlyPeriod,
  etParts,
  getMirrorStatus,
  isMirrorStaleDigest,
  regenerationWouldHelp,
  regenerateStaleDigests,
  type DigestRecord,
  type DigestPeriod,
} from "./platform-digest";
import { isGitlabConfigured } from "./gitlab-activity";
import { sessionPool } from "@shared/db";
import { audioStatus, digestRevision, generateAudio } from "./digest-audio";
import { resolveDigestVoice } from "./elevenlabs";

export const platformDigestsRouter = Router();
platformDigestsRouter.use(requireAdmin);

platformDigestsRouter.get("/audio-voices", async (_req, res) => {
  try { res.json({ voices: [await resolveDigestVoice()] }); }
  catch (e: any) { res.json({ voices: [], issue: e.message }); }
});

platformDigestsRouter.get("/refresh-preview", async (_req, res) => {
  try {
    const source = await sourceSnapshot();
    const records = (await listDigests()).filter(d => d.status === "complete" && Date.parse(d.periodEnd) <= Date.now());
    const periods = [];
    for (const record of records) {
      const d = await getDigest(record.id);
      if (d) periods.push({ id: d.id, periodLabel: d.periodLabel, revision: digestRevision(d) });
    }
    res.json({ source, periods });
  } catch { res.status(503).json({ error: "Refresh preview unavailable. Retry before replacing any report." }); }
});

platformDigestsRouter.post("/:id/refresh", async (req, res) => {
  const client = await sessionPool.connect();
  let locked = false;
  try {
    const lock = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [`digest-refresh:${req.params.id}`]);
    locked = lock.rows[0].locked;
    if (!locked) return res.status(409).json({ error: "This period is already refreshing. Reload its status." });
    const d = await getDigest(req.params.id);
    if (!d) return res.status(404).json({ error: "Summary not found." });
    if (d.status !== "complete" || Date.parse(d.periodEnd) > Date.now()) return res.status(400).json({ error: "Only completed reports can be refreshed." });
    if (digestRevision(d) !== req.body?.revision) return res.status(409).json({ error: "Summary changed since preview. Preview again." });
    if (!isGitlabConfigured()) return res.status(409).json({ error: "Verified GitLab reporting source is required for this refresh." });
    const refreshed = await generateDigest({
      periodType: d.periodType, start: new Date(d.periodStart), end: new Date(d.periodEnd), label: d.periodLabel,
    }, { generatedBy: "manual", preserveOperationalInputs: true, freshGitlab: true });
    res.json({ id: refreshed.id, periodLabel: refreshed.periodLabel, action: "refreshed" });
  } catch {
    res.status(503).json({ error: "Refresh failed. Check GitLab period coverage and retry from a new preview." });
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [`digest-refresh:${req.params.id}`]);
    client.release();
  }
});

platformDigestsRouter.get("/:id/audio", async (req, res) => {
  try {
    const d = await getDigest(req.params.id);
    if (!d) return res.status(404).json({ error: "Summary not found." });
    res.set("Cache-Control", "private, no-store").json(await audioStatus(d));
  } catch { res.status(503).json({ error: "Saved audio unavailable. Retry loading." }); }
});

platformDigestsRouter.post("/:id/audio", async (req, res) => {
  try {
    if (req.body?.consent !== true || typeof req.body?.revision !== "string" || req.body?.voice !== "AA_Voice2" || typeof req.body?.voiceId !== "string") {
      return res.status(400).json({ error: "Select AA_Voice2 and acknowledge sending the summary to ElevenLabs." });
    }
    const d = await getDigest(req.params.id);
    if (!d || d.status !== "complete") return res.status(404).json({ error: "Completed summary not found." });
    res.json(await generateAudio(d, req.body.revision, req.body.voiceId));
  } catch (e: any) { res.status(409).json({ error: e.message || "Audio generation failed. Reload and retry." }); }
});

platformDigestsRouter.get("/:id/audio/:audioId.mp3", async (req, res) => {
  try {
    if (!await getDigest(req.params.id)) return res.sendStatus(404);
    const result = await sessionPool.query(`SELECT audio FROM platform_digest_audio
      WHERE id=$1 AND digest_id=$2 AND status='ready'`, [req.params.audioId, req.params.id]);
    if (!result.rows[0]) return res.sendStatus(404);
    res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "private, no-store",
      "Content-Disposition": `${req.query.download === "1" ? "attachment" : "inline"}; filename="summary-audio.mp3"`,
      "X-Content-Type-Options": "nosniff" }).send(result.rows[0].audio);
  } catch { res.sendStatus(503); }
});

type JsonObject = Record<string, any>;

/**
 * Digest rows pre-date the provenance fields.  Keep the route backwards
 * compatible, but never turn an absent field into a reassuring "complete"
 * value.  The generator is the source of truth for these fields; this helper
 * only presents a stable, read-only evidence envelope to clients/exports.
 */
function objectValue(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

function firstBoolean(...values: unknown[]): boolean | null {
  for (const value of values) {
    if (typeof value === "boolean") return value;
  }
  return null;
}

type CoverageState = "complete" | "partial" | "unknown";

interface SourceSnapshot {
  configured: boolean | null;
  latestCommitDate: string | null;
  checkedAt: string | null;
  error?: string;
}

interface DigestEvidence {
  source: {
    kind: "gitlab-mirror" | "local-git" | "unknown";
    label: string;
    configured: boolean | null;
    latestCommitAt: string | null;
    checkedAt: string | null;
    error?: string;
  };
  commits: CoverageEvidence;
  deploymentCoverage: CoverageEvidence;
  deployments: DeploymentEvidence;
  operationalInputs: {
    trustworthy: boolean;
    capturedForPeriod: boolean | null;
    reason: string;
  };
}

interface CoverageEvidence {
  coverage: CoverageState;
  trustworthy: boolean;
  coverageThrough: string | null;
  expectedThrough: string;
  reason: string;
}

interface DeploymentEvidence {
  inferredCount: number;
  releaseTagCount: number;
  unknownProvenanceCount: number;
  label: "inferred" | "unknown";
  disclaimer: string;
}

function sourceDataOf(d: DigestRecord | JsonObject): JsonObject {
  return objectValue((d as JsonObject).sourceData);
}

function coverageInfo(d: DigestRecord | JsonObject): {
  coverage: CoverageState;
  through: string | null;
  reason: string;
  source: string | null;
} {
  const sd = sourceDataOf(d);
  const root = d as JsonObject;
  // Current rows expose this contract directly. Legacy scalar source fields
  // are retained only as a source hint; they cannot establish coverage.
  const coverage = objectValue(
    objectValue(sd.coverage).commits || objectValue(root.coverage).commits,
  );
  const provenance = objectValue(
    objectValue(sd.provenance).commits || objectValue(root.provenance).commits,
  );
  const source = firstString(
    provenance.source,
    sd.commitDataFrom,
    root.commitDataFrom,
  );
  const through = firstString(coverage.through);
  const bounded = coverage.bounded === true;
  const explicitComplete = firstBoolean(coverage.complete);
  const expectedThrough = firstString(root.periodEnd) || null;
  let state: CoverageState = "unknown";
  if (bounded && explicitComplete === true) {
    state = "complete";
  } else if (bounded && explicitComplete === false) {
    state = "partial";
  } else if (bounded && through && expectedThrough) {
    const throughMs = new Date(through).getTime();
    const expectedMs = new Date(expectedThrough).getTime();
    if (Number.isFinite(throughMs) && Number.isFinite(expectedMs)) {
      state = throughMs >= expectedMs ? "complete" : "partial";
    }
  }
  let reason = "Coverage was not recorded for this digest (legacy/unknown); a zero count is not proof of zero activity.";
  if (state === "complete") reason = "The recorded source covers the full digest period.";
  if (state === "partial") reason = "The recorded source only covers part of the digest period; counts may be incomplete.";
  return { coverage: state, through, reason, source };
}

function coverageEntryInfo(d: DigestRecord | JsonObject, key: "commits" | "deployments"): CoverageEvidence {
  const sd = sourceDataOf(d);
  const root = d as JsonObject;
  const entry = objectValue(objectValue(sd.coverage)[key] || objectValue(root.coverage)[key]);
  const expectedThrough = firstString(root.periodEnd) || "";
  const through = firstString(entry.through);
  const bounded = entry.bounded === true;
  const explicitComplete = firstBoolean(entry.complete);
  let state: CoverageState = "unknown";
  if (bounded && explicitComplete === true) {
    state = "complete";
  } else if (bounded && explicitComplete === false) {
    state = "partial";
  } else if (bounded && through && expectedThrough) {
    const throughMs = new Date(through).getTime();
    const expectedMs = new Date(expectedThrough).getTime();
    if (Number.isFinite(throughMs) && Number.isFinite(expectedMs)) state = throughMs >= expectedMs ? "complete" : "partial";
  }
  const reason = state === "complete"
    ? "The recorded source covers the full digest period."
    : state === "partial"
      ? "The recorded source only covers part of the digest period; counts may be incomplete."
      : "Coverage was not recorded for this digest (legacy/unknown); a zero count is not proof of zero activity.";
  return { coverage: state, trustworthy: state === "complete", coverageThrough: through, expectedThrough, reason };
}

function deploymentEvidence(d: DigestRecord | JsonObject): DeploymentEvidence {
  const deployments = Array.isArray(sourceDataOf(d).deployments) ? sourceDataOf(d).deployments : [];
  let inferredCount = 0;
  let releaseTagCount = 0;
  let unknownProvenanceCount = 0;
  for (const raw of deployments) {
    const dep = objectValue(raw);
    const provenance = firstString(dep.source, dep.evidence, dep.evidenceType, dep.evidenceKind)?.toLowerCase();
    inferredCount++;
    if (provenance === "tag" || dep.tag) {
      releaseTagCount++;
    } else {
      unknownProvenanceCount++;
    }
  }
  const label = deployments.length > 0 ? "inferred" : "unknown";
  const disclaimer =
    deployments.length === 0
      ? "No inferred publish/release activity was recorded; this is not proof that no deployment occurred."
      : `All ${deployments.length} item${deployments.length === 1 ? "" : "s"} represent inferred publish/release activity, not deployment confirmation.${unknownProvenanceCount ? ` Provenance is unknown for ${unknownProvenanceCount}.` : ""}`;
  return { inferredCount, releaseTagCount, unknownProvenanceCount, label, disclaimer };
}

function evidenceFor(d: DigestRecord | JsonObject, source: SourceSnapshot): DigestEvidence {
  const coverage = coverageInfo(d);
  const deploymentCoverage = coverageEntryInfo(d, "deployments");
  const sd = sourceDataOf(d);
  const operational = objectValue(
    objectValue(sd.coverage).operationalInputs || objectValue((d as JsonObject).coverage).operationalInputs,
  );
  const operationalCaptured = firstBoolean(operational.capturedForPeriod);
  const sourceName = coverage.source;
  const sourceKind: DigestEvidence["source"]["kind"] =
    sourceName === "gitlab" || sourceName === "gitlab-mirror"
      ? "gitlab-mirror"
      : sourceName === "local-git"
        ? "local-git"
        : "unknown";
  const sourceLabel =
    sourceKind === "gitlab-mirror"
      ? "GitLab mirror"
      : sourceKind === "local-git"
        ? "local git"
        : "source unknown";
  return {
    source: {
      kind: sourceKind,
      label: sourceLabel,
      configured: source.configured,
      latestCommitAt: source.latestCommitDate,
      checkedAt: source.checkedAt,
      ...(source.error ? { error: source.error } : {}),
    },
    commits: {
      coverage: coverage.coverage,
      trustworthy: coverage.coverage === "complete",
      coverageThrough: coverage.through,
      expectedThrough: String((d as JsonObject).periodEnd || ""),
      reason: coverage.reason,
    },
    deploymentCoverage,
    operationalInputs: {
      trustworthy: operationalCaptured === true,
      capturedForPeriod: operationalCaptured,
      reason: operationalCaptured === true
        ? "Operational inputs were captured for this period."
        : operationalCaptured === false
          ? "Operational inputs were preserved from an earlier digest; zero counts are not evidence for this period."
          : "Operational-input coverage was not recorded for this digest; zero counts are not proof of zero activity.",
    },
    deployments: deploymentEvidence(d),
  };
}

function narrativeReliability(d: DigestRecord | JsonObject, source: SourceSnapshot): {
  reliable: boolean;
  note: string;
} {
  const evidence = evidenceFor(d, source);
  const gaps: string[] = [];
  if (evidence.commits.coverage !== "complete") gaps.push(`commit coverage is ${evidence.commits.coverage}`);
  if (evidence.deploymentCoverage.coverage !== "complete") gaps.push(`inferred publish/release coverage is ${evidence.deploymentCoverage.coverage}`);
  if (evidence.operationalInputs.capturedForPeriod !== true) gaps.push("operational-input coverage is incomplete or unknown");
  return {
    reliable: gaps.length === 0,
    note: gaps.length === 0
      ? "Narrative is bounded by complete recorded evidence coverage; publish/release entries remain inference, not deployment confirmation."
      : `UNRELIABLE NARRATIVE — ${gaps.join("; ")}. Do not treat statements about absence, shipping, or completion as established facts.`,
  };
}

function withEvidence(d: DigestRecord | JsonObject, source: SourceSnapshot): JsonObject {
  const existing = objectValue((d as JsonObject).evidence);
  const generated = evidenceFor(d, source);
  const existingSource = objectValue(existing.source);
  return {
    ...(d as JsonObject),
    evidence: {
      ...existing,
      source: { ...existingSource, ...generated.source },
      // The route derives these from the current coverage/provenance contract.
      // Legacy evidence envelopes cannot upgrade unknown coverage.
      commits: generated.commits,
      // Do not preserve any legacy deployment classification. The route
      // treats every sourceData deployment as inferred activity.
      deployments: generated.deployments,
      deploymentCoverage: generated.deploymentCoverage,
      operationalInputs: generated.operationalInputs,
    },
  };
}

async function sourceSnapshot(): Promise<SourceSnapshot> {
  try {
    const mirror = await getMirrorStatus({ fresh: true });
    return { ...mirror, checkedAt: new Date().toISOString() };
  } catch (err: any) {
    return {
      configured: isGitlabConfigured(),
      latestCommitDate: null,
      checkedAt: null,
      error: "Current source observation is unavailable; no live source tip was recorded. Retry to check it again.",
    };
  }
}

function recoveryError(error: string, action: string): { error: string; recovery: { action: string; retryable: boolean } } {
  return { error, recovery: { action, retryable: true } };
}

platformDigestsRouter.get("/", async (req, res) => {
  try {
    const pt = req.query.periodType === "weekly" || req.query.periodType === "monthly"
      ? (req.query.periodType as "weekly" | "monthly")
      : undefined;
    const [digests, mirror] = await Promise.all([
      listDigests(pt),
      // The timestamp is only honest when this is a live source observation.
      sourceSnapshot(),
    ]);
    const annotated = digests.map((d) => {
      const input = {
        periodEnd: d.periodEnd,
        commitCount: d.headline?.commitCount ?? 0,
        commitDataFrom: d.commitDataFrom,
        commitCoverageThrough: d.commitCoverageThrough,
      };
      const mirrorStale = mirror.configured === true && isMirrorStaleDigest(input);
      return {
        ...withEvidence(d, mirror),
        mirrorStale,
        regenerationWouldHelp: mirrorStale && regenerationWouldHelp(input, mirror.latestCommitDate),
      };
    });
    const staleCount = annotated.filter((d) => d.mirrorStale).length;
    res.json({
      digests: annotated,
      total: annotated.length,
      mirror: { ...mirror, staleCount },
      source: mirror,
    });
  } catch (err: any) {
    console.error("[platform-digests] list error", err);
    res.status(500).json(recoveryError("Failed to list digests.", "Retry the list. If it continues, check the digest service and source connection."));
  }
});

// One-click repair (Task #771): after the GitLab mirror catches up, regenerate
// every digest that was generated while the mirror was behind. Regeneration is
// idempotent (upsert per period) and bypasses the GitLab cache so the fresh
// mirror state is used.
// Processes one bounded batch per request and returns `remaining`; the client
// keeps calling until remaining is 0, so one click repairs everything.
platformDigestsRouter.post("/regenerate-stale", async (req, res) => {
  try {
    if (!isGitlabConfigured()) {
      return res.status(400).json(recoveryError("GitLab mirror is not configured", "Configure the source mirror before starting a repair."));
    }
    // Continuation calls (fresh=0) skip re-fetching the mirror tip.
    const fresh = req.body?.fresh !== false;
    const result = await regenerateStaleDigests({ fresh });
    res.json({
      ...result,
      operation: "repair",
      recovery: result.remaining > 0
        ? "Repair stopped with actionable digests remaining; continue the repair while the source catches up."
        : result.failed > 0
          ? "Some repairs failed; retry repair to process those periods."
          : undefined,
    });
  } catch (err: any) {
    console.error("[platform-digests] regenerate-stale error", err);
    res.status(500).json(recoveryError("Failed to repair stale digests.", "Retry repair after confirming the GitLab mirror is reachable."));
  }
});

const generateSchema = z.object({
  periodType: z.enum(["weekly", "monthly"]),
  // any date inside the desired period, e.g. "2026-08-19"
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

platformDigestsRouter.post("/generate", async (req, res) => {
  try {
    const { periodType, date } = generateSchema.parse(req.body);
    const [y, m, d] = date.split("-").map((n) => parseInt(n));
    let period: DigestPeriod;
    if (periodType === "monthly") {
      period = monthlyPeriod(y, m);
    } else {
      // noon UTC on that date is unambiguously inside the intended ET day
      period = weeklyPeriodContaining(new Date(Date.UTC(y, m - 1, d, 12)));
    }
    if (period.end.getTime() > Date.now()) {
      return res.status(400).json({ error: "Period has not ended yet — digests cover completed periods only" });
    }
    const digest = await generateDigest(period, { generatedBy: "manual", useAi: true });
    const mirror = await sourceSnapshot();
    res.status(201).json(withEvidence(digest, mirror));
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: "Invalid request", details: err.errors });
    }
    console.error("[platform-digests] generate error", err);
    res.status(500).json(recoveryError("Failed to generate digest.", "Retry generation for a completed period. Existing digests were not changed."));
  }
});

const backfillSchema = z.object({
  year: z.coerce.number().int().min(2020).max(2100),
});

platformDigestsRouter.post("/backfill", async (req, res) => {
  try {
    const { year } = backfillSchema.parse(req.body);
    const result = await backfillYear(year);
    res.json({
      ...result,
      operation: "backfill",
      recovery: result.failed > 0
        ? "Some missing periods failed; retry backfill to attempt those periods. Existing digests are never repaired or replaced by backfill."
        : "Backfill only creates missing periods; existing digests were skipped.",
    });
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: "Invalid request", details: err.errors });
    }
    console.error("[platform-digests] backfill error", err);
    res.status(500).json(recoveryError("Failed to backfill digests.", "Retry backfill. Existing digests are kept."));
  }
});

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

function filenameBase(d: DigestRecord): string {
  const startEt = etParts(new Date(d.periodStart));
  const stamp = `${startEt.y}-${String(startEt.m).padStart(2, "0")}-${String(startEt.d).padStart(2, "0")}`;
  return `platform-digest-${d.periodType}-${stamp}`;
}

function evidenceSummaryLines(d: DigestRecord, source: SourceSnapshot): string[] {
  const evidence = evidenceFor(d, source);
  const sourceData = sourceDataOf(d);
  const provenance = objectValue(sourceData.provenance || (d as JsonObject).provenance);
  const commitProvenance = objectValue(provenance.commits);
  const deploymentProvenance = objectValue(provenance.deployments);
  const operationalProvenance = objectValue(provenance.operationalInputs);
  const narrative = narrativeReliability(d, source);
  const persistedSource = firstString(commitProvenance.source, sourceData.commitDataFrom) || evidence.source.label;
  const persistedTip = firstString(sourceData.mirrorLatestCommitAt);
  const currentObservation = source.checkedAt
    ? `${source.latestCommitDate || "tip unavailable"} (checked ${source.checkedAt})`
    : "unavailable (no live check recorded)";
  const lines = [
    `**Persisted evidence source:** ${persistedSource}`,
    `**Persisted generation-time source tip:** ${persistedTip || "unknown"}`,
    `**Current source observation:** ${currentObservation}`,
    `**Commit coverage:** ${evidence.commits.coverage} · through ${evidence.commits.coverageThrough || "unknown"} (expected through ${evidence.commits.expectedThrough || "unknown"})`,
    `**Coverage note:** ${evidence.commits.reason}`,
    `**Commit provenance:** ${firstString(commitProvenance.method) || "unknown"}`,
    `**Deployment coverage:** ${evidence.deploymentCoverage.coverage} · through ${evidence.deploymentCoverage.coverageThrough || "unknown"} (expected through ${evidence.deploymentCoverage.expectedThrough || "unknown"})`,
    `**Deployment coverage note:** ${evidence.deploymentCoverage.reason}`,
    `**Deployment provenance:** ${firstString(deploymentProvenance.method) || "unknown"}`,
    `**Operational-input coverage:** ${evidence.operationalInputs.capturedForPeriod === null ? "unknown" : evidence.operationalInputs.capturedForPeriod ? "captured for period" : "preserved from prior digest"}`,
    `**Operational-input note:** ${evidence.operationalInputs.reason}`,
    `**Operational-input provenance:** ${firstString(operationalProvenance.source) || "unknown"}`,
    `**Narrative status:** ${narrative.note}`,
    `**Inferred publish/release activity:** ${evidence.deployments.inferredCount} total · ${evidence.deployments.releaseTagCount} release/tag · ${evidence.deployments.unknownProvenanceCount} unknown provenance`,
    `**Deployment note:** ${evidence.deployments.disclaimer}`,
  ];
  if (evidence.source.error) lines.push(`**Source refresh note:** ${evidence.source.error}`);
  return lines;
}

function toMarkdown(d: DigestRecord, source: SourceSnapshot): string {
  const evidence = evidenceFor(d, source);
  const out: string[] = [];
  out.push(`# Platform Change Digest — ${d.periodLabel}`);
  out.push("");
  out.push(`**Period:** ${d.periodType} · ${new Date(d.periodStart).toISOString()} → ${new Date(d.periodEnd).toISOString()} (ET)`);
  out.push(`**Generated:** ${d.generatedAt} (${d.aiGenerated ? "AI narrative" : "structured summary"})`);
  out.push("");
  out.push("## Evidence and coverage");
  out.push(...evidenceSummaryLines(d, source));
  out.push("");
  out.push("## Headline");
  out.push(
     `${d.headline.deployCount} inferred publish/release activity items · ${d.headline.commitCount} commits · ` +
       `${d.headline.mopCount} MOP records · ${d.headline.retroCount} retrospective records · ` +
      `${d.headline.alertOccurrences} alert occurrences`,
  );
  out.push("");
  if (d.narrative) {
    const reliability = narrativeReliability(d, source);
    out.push("## Summary");
    out.push(`_${reliability.note}_`);
    out.push(d.narrative);
    out.push("");
  }
  out.push("## Inferred publish/release activity");
  if (d.sourceData.deployments.length === 0) out.push("_No inferred publish/release activity in this period; coverage does not prove that no deployment occurred._");
  for (const dep of d.sourceData.deployments) {
    const depLabel = dep.source === "tag" || dep.tag
      ? "inferred release/tag activity"
      : dep.source === "commit"
        ? "inferred publish/release activity"
        : "inferred publish/release activity (provenance unknown)";
    out.push(`- ${new Date(dep.date).toISOString().slice(0, 10)} — [${depLabel}] ${dep.subject}${dep.tag ? ` (\`${dep.tag}\`)` : ""} by ${dep.authorName}`);
  }
  out.push("");
  out.push("## Code changes");
  if (d.sourceData.commits.length === 0) {
    out.push(evidence.commits.trustworthy
      ? "_No commits were returned for this fully covered period._"
      : "_No commits were returned; coverage is incomplete or unknown, so this is not evidence that no commits occurred._");
  }
  for (const c of d.sourceData.commits) {
    out.push(`- \`${c.shortSha}\` ${c.subject} — ${c.authorName} (${new Date(c.date).toISOString().slice(0, 10)})`);
  }
  out.push("");
  out.push("## Operations");
  out.push("### Maintenance operations");
  if (d.sourceData.mops.length === 0) {
    out.push(evidence.operationalInputs.trustworthy
      ? "_No MOP records were returned for this covered period._"
      : "_No MOP records were returned; operational-input coverage is incomplete or unknown, so this is not proof that none executed._");
  }
  for (const m of d.sourceData.mops) out.push(`- ${m.mopNumber}: ${m.title} (${m.changeType}, ${m.status})`);
  out.push("");
  out.push("### Retrospectives");
  if (d.sourceData.retrospectives.length === 0) {
    out.push(evidence.operationalInputs.trustworthy
      ? "_No retrospective records were returned for this covered period._"
      : "_No retrospective records were returned; operational-input coverage is incomplete or unknown, so this is not proof that none were written._");
  }
  for (const r of d.sourceData.retrospectives) {
    out.push(`- ${r.title}${r.sourceLabel ? ` [${r.sourceLabel}]` : ""}${r.eureka ? ` — 💡 ${r.eureka}` : ""}`);
  }
  out.push("");
  out.push("### Alert activity");
  out.push(
    `${d.sourceData.alerts.occurrenceCount} occurrences across ${d.sourceData.alerts.distinctAlerts} distinct alerts ` +
      `(${d.sourceData.alerts.criticalCount} critical/high). ${evidence.operationalInputs.trustworthy ? "The alert query covered the period." : "Alert-source coverage is incomplete or unknown."}`,
  );
  out.push("");
  return out.join("\n");
}

function csvEscape(v: any): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(d: DigestRecord, source: SourceSnapshot): string {
  const lines: string[] = [];
  lines.push(`# Platform Change Digest — ${d.periodLabel} (${d.periodType})`);
  for (const line of evidenceSummaryLines(d, source)) lines.push(`# ${line.replace(/\*\*/g, "")}`);
  const reliability = narrativeReliability(d, source);
  lines.push(`# ${reliability.note}`);
  lines.push("# MOP, retrospective, and alert rows reflect records returned; see operational-input coverage above. Inferred publish/release activity is not deployment confirmation.");
  lines.push(["section", "date", "reference", "title", "detail", "author"].join(","));
  const row = (section: string, date: string | null, ref: string, title: string, detail: string, author = "") =>
    lines.push([section, date || "", ref, title, detail, author].map(csvEscape).join(","));
  for (const dep of d.sourceData.deployments) {
    const evidenceLabel = dep.source === "tag" || dep.tag
      ? "inferred release/tag activity (not deployment confirmation)"
      : dep.source === "commit"
        ? "inferred publish/release activity (not deployment confirmation)"
        : "inferred publish/release activity (provenance unknown; not deployment confirmation)";
    row("deployment-evidence", dep.date, dep.tag || dep.shortSha, dep.subject, `${evidenceLabel}; ${dep.source}`, dep.authorName);
  }
  for (const c of d.sourceData.commits) {
    row("commit", c.date, c.shortSha, c.subject, "", c.authorName);
  }
  for (const m of d.sourceData.mops) {
    row("mop", m.completedAt || m.executedAt, m.mopNumber, m.title, `${m.changeType} · ${m.status}`);
  }
  for (const r of d.sourceData.retrospectives) {
    row("retrospective", r.createdAt, r.sourceLabel || r.sourceType, r.title, r.eureka || "");
  }
  row(
    "alerts",
    d.periodEnd,
    "summary",
    `${d.sourceData.alerts.occurrenceCount} occurrences`,
    `${d.sourceData.alerts.distinctAlerts} distinct · ${d.sourceData.alerts.criticalCount} critical/high`,
  );
  return lines.join("\n") + "\n";
}

async function toPdf(d: DigestRecord, source: SourceSnapshot): Promise<Buffer> {
  const evidence = evidenceFor(d, source);
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.setTitle(`Platform Change Digest — ${d.periodLabel}`);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);

  const pageW = 612; // portrait letter, statement style
  const pageH = 792;
  const left = 54;
  const right = pageW - 54;
  const maxW = right - left;

  let page = doc.addPage([pageW, pageH]);
  let y = pageH - 64;

  const footer = (p: typeof page) => {
    p.drawText(`Platform Change Digest · ${d.periodLabel} · generated ${d.generatedAt.slice(0, 10)}`, {
      x: left,
      y: 28,
      size: 8,
      font: italic,
      color: rgb(0.45, 0.45, 0.45),
    });
  };
  footer(page);

  const newPage = () => {
    page = doc.addPage([pageW, pageH]);
    y = pageH - 64;
    footer(page);
  };

  const wrap = (text: string, sz: number, f: typeof font, width = maxW): string[] => {
    const words = String(text).split(/\s+/);
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      const test = cur ? cur + " " + w : w;
      if (f.widthOfTextAtSize(test, sz) > width) {
        if (cur) lines.push(cur);
        cur = w;
      } else cur = test;
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  };

  const drawText = (text: string, sz: number, f: typeof font, color = rgb(0.12, 0.12, 0.12), indent = 0) => {
    for (const ln of wrap(text, sz, f, maxW - indent)) {
      if (y - (sz + 4) < 48) newPage();
      page.drawText(ln, { x: left + indent, y, size: sz, font: f, color });
      y -= sz + 4;
    }
  };
  const section = (title: string) => {
    y -= 8;
    if (y < 90) newPage();
    drawText(title, 13, bold, rgb(0.1, 0.2, 0.45));
    page.drawLine({ start: { x: left, y: y + 2 }, end: { x: right, y: y + 2 }, thickness: 0.6, color: rgb(0.7, 0.75, 0.85) });
    y -= 6;
  };

  // Statement header
  drawText("Platform Change Digest", 20, bold, rgb(0.1, 0.2, 0.45));
  drawText(d.periodLabel, 13, font, rgb(0.25, 0.25, 0.25));
  drawText(
    `Period: ${new Date(d.periodStart).toISOString().slice(0, 10)} to ${new Date(new Date(d.periodEnd).getTime() - 1).toISOString().slice(0, 10)} (${d.periodType}, America/New_York)`,
    9.5,
    italic,
    rgb(0.4, 0.4, 0.4),
  );
  y -= 8;

  section("Evidence and coverage");
  for (const line of evidenceSummaryLines(d, source)) {
    drawText(line.replace(/\*\*/g, ""), 8.5, font, rgb(0.3, 0.3, 0.3));
  }

  // Headline summary box
  section("Headline");
  drawText(
      `${d.headline.deployCount} inferred publish/release activity items   ·   ${d.headline.commitCount} commits   ·   ${d.headline.mopCount} MOP records   ·   ` +
      `${d.headline.retroCount} retrospective records   ·   ${d.headline.alertOccurrences} alert occurrences`,
    10.5,
    bold,
  );

  if (d.narrative) {
    const reliability = narrativeReliability(d, source);
    section("Summary");
    drawText(reliability.note, 8.5, italic, reliability.reliable ? rgb(0.4, 0.3, 0.1) : rgb(0.65, 0.2, 0.05));
    for (const para of d.narrative.split(/\n+/)) {
      const clean = para.replace(/[#*_`>]/g, "").trim();
      if (clean) drawText(clean, 9.5, font);
    }
  }

  section(`Inferred publish/release activity (${d.sourceData.deployments.length})`);
  if (d.sourceData.deployments.length === 0) {
    drawText("No inferred publish/release activity in this period; this is not proof that no deployment occurred.", 9.5, italic, rgb(0.4, 0.4, 0.4));
  }
  for (const dep of d.sourceData.deployments) {
    const depLabel = dep.source === "tag" || dep.tag
      ? "inferred release/tag activity"
      : dep.source === "commit"
        ? "inferred publish/release activity"
        : "inferred publish/release activity (provenance unknown)";
    drawText(`${new Date(dep.date).toISOString().slice(0, 10)}  [${depLabel}] ${dep.subject}${dep.tag ? ` (${dep.tag})` : ""} — ${dep.authorName}`, 9.5, font, rgb(0.15, 0.15, 0.15), 6);
  }

  section(`Code changes (${d.sourceData.commits.length})`);
  if (d.sourceData.commits.length === 0) {
    drawText(
      evidence.commits.trustworthy
        ? "No commits were returned for this fully covered period."
        : "No commits were returned; coverage is incomplete or unknown, so this is not evidence that no commits occurred.",
      9.5,
      italic,
      rgb(0.4, 0.4, 0.4),
    );
  }
  for (const c of d.sourceData.commits.slice(0, 200)) {
    drawText(`${c.shortSha}  ${c.subject} — ${c.authorName}`, 9, font, rgb(0.15, 0.15, 0.15), 6);
  }
  if (d.sourceData.commits.length > 200) {
    drawText(`…and ${d.sourceData.commits.length - 200} more commits (see CSV export).`, 9, italic, rgb(0.4, 0.4, 0.4), 6);
  }

  section(`Maintenance operations (${d.sourceData.mops.length})`);
  if (d.sourceData.mops.length === 0) {
    drawText(
      evidence.operationalInputs.trustworthy
        ? "No MOP records were returned for this covered period."
        : "No MOP records were returned; operational-input coverage is incomplete or unknown, so this is not proof that none executed.",
      9.5,
      italic,
      rgb(0.4, 0.4, 0.4),
    );
  }
  for (const m of d.sourceData.mops) {
    drawText(`${m.mopNumber}  ${m.title} (${m.changeType}, ${m.status})`, 9.5, font, rgb(0.15, 0.15, 0.15), 6);
  }

  section(`Retrospectives (${d.sourceData.retrospectives.length})`);
  if (d.sourceData.retrospectives.length === 0) {
    drawText(
      evidence.operationalInputs.trustworthy
        ? "No retrospective records were returned for this covered period."
        : "No retrospective records were returned; operational-input coverage is incomplete or unknown, so this is not proof that none were written.",
      9.5,
      italic,
      rgb(0.4, 0.4, 0.4),
    );
  }
  for (const r of d.sourceData.retrospectives) {
    drawText(`${r.title}${r.sourceLabel ? ` [${r.sourceLabel}]` : ""}`, 9.5, font, rgb(0.15, 0.15, 0.15), 6);
    if (r.eureka) drawText(`Eureka: ${r.eureka}`, 9, italic, rgb(0.35, 0.3, 0.1), 14);
  }

  section("Alert activity");
  drawText(
    `${d.sourceData.alerts.occurrenceCount} occurrences across ${d.sourceData.alerts.distinctAlerts} distinct alerts (${d.sourceData.alerts.criticalCount} critical/high). ${evidence.operationalInputs.trustworthy ? "The alert query covered the period." : "Alert-source coverage is incomplete or unknown."}`,
    9.5,
    font,
  );

  const bytes = await doc.save();
  return Buffer.from(bytes);
}

platformDigestsRouter.get("/:id/export.:format", async (req, res) => {
  try {
    const digest = await getDigest(req.params.id);
    if (!digest) return res.status(404).json(recoveryError("Digest not found", "Refresh the digest list and open an existing period."));
    const base = filenameBase(digest);
    const format = req.params.format;
    const source = await sourceSnapshot();
    if (format === "md") {
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${base}.md"`);
      return res.send(toMarkdown(digest, source));
    }
    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${base}.csv"`);
      return res.send(toCsv(digest, source));
    }
    if (format === "pdf") {
      const buf = await toPdf(digest, source);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${base}.pdf"`);
      return res.end(buf);
    }
    res.status(400).json({ error: "format must be md, csv or pdf" });
  } catch (err: any) {
    console.error("[platform-digests] export error", err);
    res.status(500).json(recoveryError("Failed to export digest.", "Retry the download. The original digest was not changed."));
  }
});

platformDigestsRouter.get("/:id", async (req, res) => {
  try {
    const digest = await getDigest(req.params.id);
    if (!digest) return res.status(404).json(recoveryError("Digest not found", "Refresh the digest list and open an existing period."));
    const mirror = await sourceSnapshot();
    const input = {
      periodEnd: digest.periodEnd,
      commitCount: digest.headline?.commitCount ?? 0,
      commitDataFrom: digest.sourceData?.commitDataFrom ?? null,
      commitCoverageThrough: digest.sourceData?.commitCoverageThrough ?? null,
    };
    const mirrorStale = mirror.configured === true && isMirrorStaleDigest(input);
    res.json({ ...withEvidence(digest, mirror), mirrorStale, source: mirror });
  } catch (err: any) {
    console.error("[platform-digests] get error", err);
    res.status(500).json(recoveryError("Failed to fetch digest.", "Retry opening this digest. The list can remain available while a detail fetch is retried."));
  }
});
