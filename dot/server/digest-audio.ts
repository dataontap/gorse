import { createHash, randomUUID } from "node:crypto";
import { sessionPool } from "@shared/db";
import type { DigestRecord } from "./platform-digest";
import { resolveDigestVoice, synthesizeDigestChunk } from "./elevenlabs";

export function digestRevision(d: DigestRecord): string {
  return createHash("sha256").update(JSON.stringify([d.generatedAt, d.narrative, d.headline, d.sourceData])).digest("hex");
}

export function spokenDigest(d: DigestRecord): string {
  if (!d.narrative?.trim()) throw new Error("This summary has no saved narrative.");
  const c = d.sourceData.coverage;
  return `${d.periodLabel}. Publish and release activity is inferred, not verified deployment evidence. ${
    c?.commits.complete && c?.deployments.complete && c?.operationalInputs.capturedForPeriod === true
      ? "Recorded evidence covers the period."
      : "Warning: evidence coverage is incomplete or unknown. Absence, shipping and completion are not established facts."
  }\n${d.narrative}`;
}

export function speechChunks(text: string): string[] {
  if (text.length > 60000) throw new Error("Summary exceeds the 60,000 character audio limit. No text was sent or truncated.");
  const chunks: string[] = [];
  while (text.length) {
    let end = Math.min(3500, text.length);
    if (end < text.length) {
      const boundary = text.lastIndexOf(" ", end);
      if (boundary > end / 2) end = boundary + 1;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    }
    chunks.push(text.slice(0, end));
    text = text.slice(end);
  }
  return chunks;
}

// Private DB blobs follow the existing media persistence model, with no public
// filesystem copy. Lazy initialization does not unpause any scheduled jobs.
export async function ensureDigestAudio() {
  await sessionPool.query(`CREATE TABLE IF NOT EXISTS platform_digest_audio (
    id text PRIMARY KEY, digest_id text NOT NULL, revision text NOT NULL,
    voice_id text NOT NULL, voice_name text NOT NULL, status text NOT NULL,
    chunks jsonb NOT NULL, next_chunk integer NOT NULL DEFAULT 0,
    audio bytea NOT NULL DEFAULT ''::bytea, error text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(digest_id, revision, voice_id)
  )`);
}

export async function audioStatus(d: DigestRecord) {
  await ensureDigestAudio();
  const { rows } = await sessionPool.query(`SELECT id, revision, voice_name AS "voiceName", status,
    next_chunk AS completed, jsonb_array_length(chunks) AS total, error,
    updated_at AS "updatedAt" FROM platform_digest_audio WHERE digest_id=$1 ORDER BY updated_at DESC`, [d.id]);
  return { revision: digestRevision(d), recordings: rows.map(r => ({
    ...r, current: r.revision === digestRevision(d),
    status: r.status === "generating" && Date.now() - new Date(r.updatedAt).getTime() > 180000 ? "uncertain" : r.status,
  })) };
}

export async function generateAudio(d: DigestRecord, expectedRevision: string, expectedVoiceId: string) {
  await ensureDigestAudio();
  const revision = digestRevision(d);
  if (revision !== expectedRevision) throw new Error("Summary changed. Reload before generating audio.");
  const chunks = speechChunks(spokenDigest(d));
  const voice = await resolveDigestVoice();
  if (voice.id !== expectedVoiceId) throw new Error("AA_Voice2 changed since selection. Reload the voice inventory before generating.");
  await sessionPool.query(`INSERT INTO platform_digest_audio
    (id,digest_id,revision,voice_id,voice_name,status,chunks)
    VALUES ($1,$2,$3,$4,$5,'pending',$6) ON CONFLICT(digest_id,revision,voice_id) DO NOTHING`,
    [randomUUID(), d.id, revision, voice.id, voice.name, JSON.stringify(chunks)]);
  // One atomic claim per chunk across processes. Never automatically reclaim an
  // interrupted request: the provider may have charged even if no bytes arrived.
  const claimed = await sessionPool.query(`UPDATE platform_digest_audio SET status='generating',error=NULL,updated_at=now()
    WHERE digest_id=$1 AND revision=$2 AND voice_id=$3 AND status IN ('pending','failed')
    RETURNING id,chunks,next_chunk`, [d.id, revision, voice.id]);
  const job = claimed.rows[0];
  if (!job) return audioStatus(d);
  try {
    const bytes = await synthesizeDigestChunk(voice.id, job.chunks[job.next_chunk]);
    await sessionPool.query(`UPDATE platform_digest_audio SET audio=audio || $2::bytea,
      next_chunk=next_chunk+1,status=CASE WHEN next_chunk+1=jsonb_array_length(chunks) THEN 'ready' ELSE 'pending' END,
      updated_at=now() WHERE id=$1 AND status='generating'`, [job.id, bytes]);
  } catch (e: any) {
    await sessionPool.query(`UPDATE platform_digest_audio SET status=$2,error=$3,updated_at=now() WHERE id=$1`,
      [job.id, e.retryable === true ? "failed" : "uncertain",
        e.retryable === true ? e.message : "Provider outcome is uncertain. Automatic retry is blocked to prevent duplicate charges. Ask an administrator to reconcile provider usage."]);
  }
  return audioStatus(d);
}
