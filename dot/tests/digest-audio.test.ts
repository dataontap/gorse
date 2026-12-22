import { afterEach, test, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { sessionPool } from "../shared/db";
import { digestRevision, speechChunks, spokenDigest, generateAudio } from "../server/digest-audio";
import { DIGEST_VOICE_ID, resolveDigestVoice, synthesizeDigestChunk } from "../server/elevenlabs";
import { platformDigestsRouter } from "../server/routes-platform-digests";
import type { DigestRecord } from "../server/platform-digest";

afterEach(() => mock.restoreAll());
const digest = {
  id: "test-digest", generatedAt: "2024-01-01", narrative: "Saved narrative",
  periodLabel: "January", headline: {}, sourceData: {}, status: "complete",
} as DigestRecord;

function provider(voices: any[], speech: () => Promise<Response> = async () => new Response("mp3")) {
  mock.method(globalThis, "fetch", async (url: any) => String(url).endsWith("/voices")
    ? new Response(JSON.stringify({ voices })) : speech());
}
const voice = { voice_id: DIGEST_VOICE_ID, name: "AA_Voice2" };

test("chunks preserve the entire report and bound provider inputs", () => {
  const text = ("Long summary 😀. ".repeat(3000));
  const chunks = speechChunks(text);
  assert.equal(chunks.join(""), text);
  assert.ok(chunks.every(c => c.length <= 3500 && !/[\uD800-\uDBFF]$/.test(c)));
  assert.throws(() => speechChunks("a".repeat(60001)), /No text was sent or truncated/);
});
test("spoken evidence warnings and revision identity include evidence and generation", () => {
  assert.match(spokenDigest(digest), /inferred, not verified/);
  assert.match(spokenDigest(digest), /incomplete or unknown/);
  assert.notEqual(digestRevision(digest), digestRevision({ ...digest, generatedAt: "2024-02-01" }));
  assert.notEqual(digestRevision(digest), digestRevision({ ...digest, narrative: "changed" }));
  assert.notEqual(digestRevision(digest), digestRevision({ ...digest, sourceData: { ...digest.sourceData, commitDataFrom: "github" } }));
});
test("voice inventory only resolves exact unique approved AA_Voice2", async () => {
  provider([{ ...voice, fine_tuning: { is_allowed_to_fine_tune: false, state: {} },
    voice_verification: { requires_verification: false, is_verified: false } },
    { name: "private other voice", voice_id: "private" }]);
  assert.deepEqual(await resolveDigestVoice(), { id: voice.voice_id, name: voice.name });
});
test("same-name replacement cannot silently substitute a different voice", async () => {
  provider([{ ...voice, voice_id: "replacement" }]);
  await assert.rejects(resolveDigestVoice(), /approved voice ID/);
});
for (const [label, voices, message] of [
  ["missing", [], /missing/],
  ["ambiguous", [voice, voice], /ambiguous/],
  ["verification", [{ ...voice, requires_verification: true }], /awaiting verification/],
] as const) {
  test(`voice fails explicitly when ${label}`, async () => {
    provider([...voices]); await assert.rejects(resolveDigestVoice(), message);
  });
}
test("provider rejects oversized chunks before sending", async () => {
  await assert.rejects(synthesizeDigestChunk("voice", "a".repeat(4001)), /Invalid/);
});

function fakeStore() {
  let row: any = null;
  mock.method(sessionPool, "query", async (sql: any, args: any[] = []) => {
    if (sql.startsWith("CREATE TABLE")) return { rows: [] } as any;
    if (sql.startsWith("INSERT")) {
      row ??= { id: args[0], revision: args[2], voiceName: args[4], status: "pending", chunks: JSON.parse(args[5]), next_chunk: 0 };
      return { rows: [] } as any;
    }
    if (sql.includes("RETURNING id,chunks")) {
      assert.match(sql, /status IN \('pending','failed'\)/);
      if (!["pending", "failed"].includes(row.status)) return { rows: [] } as any;
      row.status = "generating"; return { rows: [{ ...row }] } as any;
    }
    if (sql.includes("audio=audio")) {
      row.next_chunk++; row.status = row.next_chunk === row.chunks.length ? "ready" : "pending";
      return { rows: [] } as any;
    }
    if (sql.includes("SET status=$2")) {
      row.status = args[1]; row.error = args[2]; return { rows: [] } as any;
    }
    if (sql.startsWith("SELECT id, revision")) return { rows: row ? [{ ...row, completed: row.next_chunk, total: row.chunks.length, updatedAt: new Date() }] : [] } as any;
    throw new Error(`Unexpected statement ${sql}`);
  });
}
test("concurrent generation and later replay cause only one provider call", async () => {
  fakeStore(); let calls = 0;
  provider([voice], async () => { calls++; await new Promise(r => setTimeout(r, 15)); return new Response("mp3"); });
  await Promise.all(Array.from({ length: 5 }, () => generateAudio(digest, digestRevision(digest), voice.voice_id)));
  const result = await generateAudio(digest, digestRevision(digest), voice.voice_id);
  assert.equal(calls, 1); assert.equal(result.recordings[0].status, "ready");
});
test("uncertain transport failures are never automatically charged again", async () => {
  fakeStore(); let calls = 0;
  provider([voice], async () => { calls++; throw new Error("connection lost"); });
  await generateAudio(digest, digestRevision(digest), voice.voice_id);
  const result = await generateAudio(digest, digestRevision(digest), voice.voice_id);
  assert.equal(calls, 1); assert.equal(result.recordings[0].status, "uncertain");
});
test("explicit quota rejection allows retry and preserves the job", async () => {
  fakeStore(); let calls = 0;
  provider([voice], async () => { calls++; return calls === 1 ? new Response("", { status: 429 }) : new Response("mp3"); });
  const first = await generateAudio(digest, digestRevision(digest), voice.voice_id);
  assert.equal(first.recordings[0].status, "failed");
  const second = await generateAudio(digest, digestRevision(digest), voice.voice_id);
  assert.equal(second.recordings[0].status, "ready");
});
test("stale revision and changed voice fail before chargeable calls", async () => {
  fakeStore(); provider([voice], async () => { throw new Error("Must not synthesize"); });
  await assert.rejects(generateAudio(digest, "old", voice.voice_id), /Summary changed/);
  await assert.rejects(generateAudio(digest, digestRevision(digest), "old-voice"), /changed since selection/);
});
test("all new report and audio endpoints reject unauthenticated callers", async () => {
  const app = express();
  app.use((req, _res, next) => { req.session = {} as any; req.isAuthenticated = (() => false) as any; next(); });
  app.use("/api/platform-digests", platformDigestsRouter);
  const server = app.listen(0);
  try {
    const port = (server.address() as any).port;
    for (const path of ["audio-voices", "refresh-preview", "test/audio", "test/audio/secret.mp3"]) {
      const r = await fetch(`http://127.0.0.1:${port}/api/platform-digests/${path}`);
      assert.equal(r.status, 403);
    }
  } finally { server.close(); }
});
