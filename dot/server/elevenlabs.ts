/**
 * ElevenLabs client — Instant Voice Cloning (IVC) + TTS with cloned voices.
 *
 * Used by:
 *  - Subscriber Advanced Routing "My Voice" cloning (routes-subscriber.ts)
 *  - Admin plan wizard Custom Voice (Clone) upload (routes.ts)
 *
 * Requires the ELEVENLABS_API_KEY secret. All functions throw with a
 * human-readable message when the API rejects the request — callers surface
 * that message to the UI instead of silently falling back.
 */

const ELEVENLABS_BASE_URL = "https://api.elevenlabs.io";
// User-approved shared report voice, verified from the authorized inventory.
export const DIGEST_VOICE_ID = "zptbyaBYOmSIm9CBVqI5";

/** Only the explicitly requested shared report voice is exposed, never the account inventory. */
export async function resolveDigestVoice(): Promise<{ id: string; name: string }> {
  const res = await fetch(`${ELEVENLABS_BASE_URL}/v1/voices`, {
    headers: { "xi-api-key": apiKey() }, signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error("Voice inventory unavailable. Retry after checking the ElevenLabs connection.");
  const data = await res.json() as any;
  const matches = (data.voices ?? []).filter((v: any) => v.name === "AA_Voice2");
  if (matches.length !== 1) throw new Error(matches.length ? "AA_Voice2 is ambiguous. Rename duplicate provider voices before retrying." : "AA_Voice2 is missing from the authorized provider account.");
  const voice = matches[0];
  if (voice.voice_id !== DIGEST_VOICE_ID) throw new Error("AA_Voice2 no longer matches the approved voice ID. Ask an administrator to verify the replacement.");
  if (voice.requires_verification || voice.voice_verification?.requires_verification ||
      (voice.fine_tuning?.state?.eleven_multilingual_v2 &&
       voice.fine_tuning.state.eleven_multilingual_v2 !== "fine_tuned")) {
    throw new Error("AA_Voice2 is awaiting verification or model readiness. Complete this in ElevenLabs before retrying.");
  }
  if (!voice.voice_id) throw new Error("AA_Voice2 has no usable provider ID.");
  return { id: voice.voice_id, name: "AA_Voice2" };
}

/** Full report chunk: unlike the short voice preview, never truncate. */
export async function synthesizeDigestChunk(voiceId: string, text: string): Promise<Buffer> {
  if (!text.trim() || text.length > 4000) throw new Error("Invalid report audio chunk.");
  const res = await fetch(`${ELEVENLABS_BASE_URL}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
    method: "POST", headers: { "xi-api-key": apiKey(), "Content-Type": "application/json" },
    body: JSON.stringify({ text, model_id: "eleven_multilingual_v2" }),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) {
    // Explicit rejections may be retried; unknown transport outcomes must not be.
    const error = new Error(`Speech provider rejected generation (${res.status}). Check quota and voice readiness, then retry.`);
    Object.assign(error, { retryable: res.status >= 400 && res.status < 500 && res.status !== 408 });
    throw error;
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length || bytes.length > 12 * 1024 * 1024) throw new Error("Unexpected audio response; generation outcome needs reconciliation.");
  return bytes;
}

function apiKey(): string {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) {
    throw new Error("Voice cloning is not configured (missing ElevenLabs API key)");
  }
  return key;
}

async function readError(res: Response): Promise<string> {
  try {
    const j: any = await res.json();
    const detail = j?.detail;
    if (typeof detail === "string") return detail;
    if (detail?.message) return detail.message;
    if (Array.isArray(detail) && detail[0]?.msg) return detail[0].msg;
    return JSON.stringify(j).slice(0, 300);
  } catch {
    return `ElevenLabs request failed (${res.status})`;
  }
}

export interface CreatedVoiceClone {
  voiceId: string;
  requiresVerification: boolean;
}

/**
 * Create an Instant Voice Clone from one or more audio samples.
 * Sample buffers should be mp3/wav/webm/ogg audio of the speaker's voice.
 */
export async function createVoiceClone(
  name: string,
  samples: { buffer: Buffer; mimeType: string; filename: string }[],
  description?: string,
): Promise<CreatedVoiceClone> {
  if (!samples.length) throw new Error("At least one audio sample is required");
  const form = new FormData();
  form.append("name", name.slice(0, 100));
  if (description) form.append("description", description.slice(0, 500));
  for (const s of samples) {
    form.append(
      "files",
      new Blob([new Uint8Array(s.buffer)], { type: s.mimeType || "audio/mpeg" }),
      s.filename,
    );
  }
  const res = await fetch(`${ELEVENLABS_BASE_URL}/v1/voices/add`, {
    method: "POST",
    headers: { "xi-api-key": apiKey() },
    body: form,
  });
  if (!res.ok) {
    throw new Error(await readError(res));
  }
  const data: any = await res.json();
  if (!data?.voice_id) throw new Error("ElevenLabs did not return a voice ID");
  return { voiceId: data.voice_id, requiresVerification: !!data.requires_verification };
}

/** Speech to text. The language is detected automatically. */
export async function transcribeSpeech(audio: Buffer, mimeType: string): Promise<string> {
  const form = new FormData();
  form.append("model_id", "scribe_v1");
  form.append("tag_audio_events", "false");
  form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType || "audio/webm" }), "speech");
  const res = await fetch(`${ELEVENLABS_BASE_URL}/v1/speech-to-text`, {
    method: "POST", headers: { "xi-api-key": apiKey() }, body: form, signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Speech-to-text failed (${res.status})`);
  const data: any = await res.json();
  return String(data?.text ?? "").trim();
}

/** Delete a cloned voice. 404s are treated as already-deleted (no throw). */
export async function deleteVoice(voiceId: string): Promise<void> {
  const res = await fetch(`${ELEVENLABS_BASE_URL}/v1/voices/${encodeURIComponent(voiceId)}`, {
    method: "DELETE",
    headers: { "xi-api-key": apiKey() },
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(await readError(res));
  }
}

/**
 * Synthesize speech with a cloned voice. Returns MP3 bytes.
 * `language` is a hint only — the multilingual model auto-detects from text.
 */
export async function synthesizeWithClonedVoice(
  voiceId: string,
  text: string,
): Promise<Buffer> {
  const trimmed = (text || "").trim().slice(0, 600);
  if (!trimmed) throw new Error("Voice preview requires text");
  const res = await fetch(
    `${ELEVENLABS_BASE_URL}/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
    {
      method: "POST",
      headers: { "xi-api-key": apiKey(), "Content-Type": "application/json" },
      body: JSON.stringify({
        text: trimmed,
        model_id: "eleven_multilingual_v2",
        output_format: "mp3_44100_128",
      }),
    },
  );
  if (!res.ok) {
    throw new Error(await readError(res));
  }
  return Buffer.from(await res.arrayBuffer());
}
