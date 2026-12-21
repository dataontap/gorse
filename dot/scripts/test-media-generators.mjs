#!/usr/bin/env node
/**
 * End-to-end regression coverage for the five media generators in
 * `server/ai-media.ts` (audio, video, image, presentation, flashcards).
 *
 * The generators normally call out to Gemini and OpenAI through the Replit
 * AI Integrations gateway. Hitting the live gateway from a regression test
 * would be slow, flaky, and would silently consume quota. Both SDKs we use
 * (`@google/genai` and `openai`) ultimately route every request through
 * `globalThis.fetch`, so this test installs a fetch interceptor BEFORE
 * importing `ai-media.ts` and serves canned responses that mirror the
 * production payload shapes:
 *
 *   - Gemini `:generateContent` for the image model returns inline image
 *     bytes (a real 1×1 PNG so ffmpeg can rescale it for video shots).
 *   - Gemini `:generateContent` for the text model returns either a
 *     narration script, a shot list, slide JSON, or flashcard JSON,
 *     based on the `systemInstruction` we see in the request.
 *   - OpenAI `chat/completions` for `gpt-audio` returns base64 WAV bytes
 *     (a real 1-second silent WAV so ffprobe reports a positive duration).
 *
 * Then the test calls each public generator and asserts:
 *   - The returned `storageKey` resolves to a non-empty file on disk
 *   - The MIME type matches what the gallery / preview UI expects
 *   - For audio/video, ffprobe reports a positive duration
 *   - For video, a thumbnail file is also written
 *   - For presentation/flashcards, the JSON parses and has the expected shape
 *
 * Run with:
 *   node scripts/test-media-generators.mjs
 *
 * Pass `--live` to skip the fetch stub and exercise the real gateway. The
 * live mode is opt-in because it requires AI_INTEGRATIONS_* secrets and
 * counts against quota.
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const LIVE = process.argv.includes("--live");

// ---------------------------------------------------------------------------
// Fixtures: real PNG and WAV bytes that survive ffmpeg/ffprobe round-trips.
// ---------------------------------------------------------------------------

// 1×1 transparent PNG. ffmpeg can scale this to any output dimension.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=",
  "base64",
);

// Build a 1-second mono 16 kHz PCM-16 silent WAV. ffprobe reads this and
// reports a 1-second duration, which the audio assertions rely on.
function buildSilentWav(seconds = 1, sampleRate = 16000) {
  const numSamples = Math.floor(seconds * sampleRate);
  const dataSize = numSamples * 2; // 16-bit mono
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  // remaining bytes are already zeros (silence)
  return buf;
}

const SILENT_WAV = buildSilentWav(1);

// ---------------------------------------------------------------------------
// Fetch interceptor that emulates the Gemini + OpenAI gateway.
// ---------------------------------------------------------------------------

const callCounts = {
  geminiImage: 0,
  geminiText: 0,
  openaiChat: 0,
  openaiImages: 0,
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function geminiTextResponse(text) {
  return {
    candidates: [
      {
        content: { role: "model", parts: [{ text }] },
        finishReason: "STOP",
        index: 0,
      },
    ],
  };
}

function geminiImageResponse() {
  return {
    candidates: [
      {
        content: {
          role: "model",
          parts: [
            {
              inlineData: {
                data: TINY_PNG.toString("base64"),
                mimeType: "image/png",
              },
            },
          ],
        },
        finishReason: "STOP",
        index: 0,
      },
    ],
  };
}

function pickGeminiTextPayload(body) {
  // The system instruction tells us which generator is calling us.
  const systemText =
    body?.systemInstruction?.parts?.map((p) => p.text || "").join(" ") ||
    body?.system_instruction?.parts?.map((p) => p.text || "").join(" ") ||
    "";
  if (/voiceover scriptwriter/i.test(systemText)) {
    // Narration script: plain text, several sentences for realism.
    return geminiTextResponse(
      "This is a stub narration script generated for regression testing. " +
        "It contains several sentences so the downstream TTS step has real input. " +
        "The generators only need a non-empty string here.",
    );
  }
  if (/video storyboard/i.test(systemText)) {
    return geminiTextResponse(
      JSON.stringify({
        shots: [
          {
            shot: 1,
            visual: "Stub shot one: abstract gradient with motion lines.",
            voiceover: "Stub voiceover for shot one.",
          },
          {
            shot: 2,
            visual: "Stub shot two: a stylized phone mockup.",
            voiceover: "Stub voiceover for shot two.",
          },
        ],
      }),
    );
  }
  if (/slide deck author/i.test(systemText)) {
    const slides = Array.from({ length: 6 }, (_, i) => ({
      title: `Stub slide ${i + 1}`,
      bullets: [
        `Stub bullet A for slide ${i + 1}`,
        `Stub bullet B for slide ${i + 1}`,
        `Stub bullet C for slide ${i + 1}`,
      ],
      notes: `Stub speaker notes for slide ${i + 1}.`,
    }));
    return geminiTextResponse(JSON.stringify({ title: "Stub Deck", slides }));
  }
  if (/study-aid author/i.test(systemText)) {
    const cards = Array.from({ length: 10 }, (_, i) => ({
      front: `Stub question ${i + 1}?`,
      back: `Stub answer ${i + 1}.`,
    }));
    return geminiTextResponse(JSON.stringify({ topic: "Stub Topic", cards }));
  }
  // Default: any other text generation request gets a benign empty response.
  return geminiTextResponse("OK");
}

function openaiAudioResponse() {
  return {
    id: "stub-cmpl",
    object: "chat.completion",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: null,
          audio: {
            id: "stub-audio",
            data: SILENT_WAV.toString("base64"),
            transcript: "stub",
            expires_at: Math.floor(Date.now() / 1000) + 3600,
          },
        },
        finish_reason: "stop",
      },
    ],
  };
}

function openaiImageResponse() {
  return {
    created: Math.floor(Date.now() / 1000),
    data: [{ b64_json: TINY_PNG.toString("base64") }],
  };
}

function installFetchStub() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
        ? input.toString()
        : input?.url || String(input);
    let bodyText = "";
    if (init?.body) {
      bodyText =
        typeof init.body === "string"
          ? init.body
          : Buffer.isBuffer(init.body)
          ? init.body.toString("utf-8")
          : "";
    }
    let parsedBody = null;
    try {
      parsedBody = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      parsedBody = null;
    }

    if (url.includes(":generateContent") || url.includes("generateContent")) {
      if (url.includes("gemini-2.5-flash-image")) {
        callCounts.geminiImage += 1;
        return jsonResponse(geminiImageResponse());
      }
      callCounts.geminiText += 1;
      return jsonResponse(pickGeminiTextPayload(parsedBody || {}));
    }
    if (url.includes("/chat/completions")) {
      callCounts.openaiChat += 1;
      return jsonResponse(openaiAudioResponse());
    }
    if (url.includes("/images/generations") || url.includes("/images/generate")) {
      callCounts.openaiImages += 1;
      return jsonResponse(openaiImageResponse());
    }
    // Anything we didn't recognize: fall through to the real network so
    // unexpected calls surface loudly instead of being silently absorbed.
    if (realFetch) return realFetch(input, init);
    throw new Error(`Unmocked fetch call to ${url}`);
  };
}

// ---------------------------------------------------------------------------
// Test harness
// ---------------------------------------------------------------------------

let pass = 0;
let fail = 0;
const failures = [];

function assert(cond, label) {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${label}`);
  } else {
    fail += 1;
    failures.push(label);
    console.log(`  ✗ ${label}`);
  }
}

function probeMime(filePath) {
  return new Promise((resolve) => {
    const proc = spawn("file", ["--mime-type", "-b", filePath]);
    let stdout = "";
    proc.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    proc.on("close", () => resolve(stdout.trim() || null));
    proc.on("error", () => resolve(null));
  });
}

function probeDuration(filePath) {
  return new Promise((resolve) => {
    const proc = spawn("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    let stdout = "";
    proc.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    proc.on("close", () => {
      const seconds = parseFloat(stdout.trim());
      resolve(Number.isFinite(seconds) ? seconds : null);
    });
    proc.on("error", () => resolve(null));
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  // Set env vars BEFORE importing anything that constructs the SDK clients.
  // The clients read these at module-import time (see ai-media.ts and
  // replit_integrations/audio/client.ts).
  if (!LIVE) {
    process.env.AI_INTEGRATIONS_GEMINI_API_KEY ||= "stub-gemini-key";
    process.env.AI_INTEGRATIONS_GEMINI_BASE_URL ||= "https://stub-gemini.invalid";
    process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "stub-openai-key";
    process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "https://stub-openai.invalid";
    installFetchStub();
  }

  // Load the TS module via tsx in-process so we can call the generators
  // directly without spinning up the full Express server.
  const { register } = await import("tsx/esm/api");
  register();
  const aiMedia = await import(
    pathToFileURL(path.join(process.cwd(), "server", "ai-media.ts")).href
  );
  const storage = await import(
    pathToFileURL(path.join(process.cwd(), "server", "media-storage.ts")).href
  );

  const { generateImage, generateAudio, generateVideo, generatePresentation, generateFlashcards } =
    aiMedia;
  const { getAssetAbsolutePath, deleteAssetDir } = storage;

  const createdAssetIds = [];
  const newAssetId = (label) => {
    const id = `test-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    createdAssetIds.push(id);
    return id;
  };

  function fileNonEmpty(storageKey) {
    const abs = getAssetAbsolutePath(storageKey);
    if (!fs.existsSync(abs)) return false;
    return fs.statSync(abs).size > 0;
  }

  try {
    // ----- image -----------------------------------------------------------
    console.log("\n[image]");
    {
      const id = newAssetId("image");
      const result = await generateImage(id, {
        prompt: "stub prompt for image regression test",
        aspectRatio: "1:1",
      });
      assert(typeof result.storageKey === "string" && result.storageKey.length > 0, "image: storageKey is set");
      assert(fileNonEmpty(result.storageKey), "image: storage file exists and is non-empty");
      assert(/^image\//.test(result.mimeType), `image: mimeType is image/* (got ${result.mimeType})`);
      assert((result.sizeBytes || 0) > 0, "image: sizeBytes > 0");
      assert(typeof result.provider === "string" && result.provider.length > 0, "image: provider is set");
      const sniffed = await probeMime(getAssetAbsolutePath(result.storageKey));
      assert(sniffed !== null && sniffed.startsWith("image/"), `image: file content sniffs as image/* (got ${sniffed})`);
    }

    // ----- audio -----------------------------------------------------------
    console.log("\n[audio]");
    {
      const id = newAssetId("audio");
      const result = await generateAudio(id, {
        prompt: "Brief stub audio prompt",
        script: "This is a stub script handed to the TTS step. It should produce a real WAV.",
        voiceName: "Kore",
      });
      assert(typeof result.storageKey === "string" && result.storageKey.endsWith(".wav"), "audio: storageKey ends with .wav");
      assert(fileNonEmpty(result.storageKey), "audio: storage file exists and is non-empty");
      assert(result.mimeType === "audio/wav", `audio: mimeType is audio/wav (got ${result.mimeType})`);
      const sniffed = await probeMime(getAssetAbsolutePath(result.storageKey));
      assert(
        sniffed !== null && /^audio\//.test(sniffed),
        `audio: file content sniffs as audio/* (got ${sniffed})`,
      );
      const dur = await probeDuration(getAssetAbsolutePath(result.storageKey));
      assert(dur !== null && dur > 0, `audio: ffprobe reports positive duration (got ${dur})`);
      assert(
        result.durationSeconds !== undefined && result.durationSeconds !== null && result.durationSeconds >= 1,
        `audio: durationSeconds >= 1 (got ${result.durationSeconds})`,
      );
    }

    // ----- video -----------------------------------------------------------
    console.log("\n[video]");
    {
      const id = newAssetId("video");
      const result = await generateVideo(id, {
        prompt: "stub video prompt",
        aspectRatio: "16:9",
        shotList: [
          { shot: 1, visual: "stub shot one visual", voiceover: "Stub voiceover for shot one." },
          { shot: 2, visual: "stub shot two visual", voiceover: "Stub voiceover for shot two." },
        ],
      });
      assert(typeof result.storageKey === "string" && result.storageKey.endsWith(".mp4"), "video: storageKey ends with .mp4");
      assert(fileNonEmpty(result.storageKey), "video: storage file exists and is non-empty");
      assert(result.mimeType === "video/mp4", `video: mimeType is video/mp4 (got ${result.mimeType})`);
      assert(typeof result.thumbnailKey === "string" && result.thumbnailKey.length > 0, "video: thumbnailKey is set");
      assert(result.thumbnailKey && fileNonEmpty(result.thumbnailKey), "video: thumbnail file exists and is non-empty");
      const sniffedVideo = await probeMime(getAssetAbsolutePath(result.storageKey));
      assert(
        sniffedVideo !== null && /^video\//.test(sniffedVideo),
        `video: file content sniffs as video/* (got ${sniffedVideo})`,
      );
      if (result.thumbnailKey) {
        const sniffedThumb = await probeMime(getAssetAbsolutePath(result.thumbnailKey));
        assert(
          sniffedThumb !== null && /^image\//.test(sniffedThumb),
          `video: thumbnail content sniffs as image/* (got ${sniffedThumb})`,
        );
      }
      const dur = await probeDuration(getAssetAbsolutePath(result.storageKey));
      assert(dur !== null && dur > 0, `video: ffprobe reports positive duration (got ${dur})`);
      assert(
        result.durationSeconds !== undefined && result.durationSeconds !== null && result.durationSeconds >= 1,
        `video: durationSeconds >= 1 (got ${result.durationSeconds})`,
      );
    }

    // ----- presentation ----------------------------------------------------
    console.log("\n[presentation]");
    {
      const id = newAssetId("presentation");
      const result = await generatePresentation(id, {
        prompt: "stub presentation prompt",
        slideCount: 6,
      });
      assert(typeof result.storageKey === "string" && result.storageKey.endsWith(".json"), "presentation: storageKey ends with .json");
      assert(fileNonEmpty(result.storageKey), "presentation: storage file exists and is non-empty");
      assert(result.mimeType === "application/json", `presentation: mimeType is application/json (got ${result.mimeType})`);
      const parsed = JSON.parse(fs.readFileSync(getAssetAbsolutePath(result.storageKey), "utf-8"));
      assert(Array.isArray(parsed?.slides) && parsed.slides.length > 0, "presentation: file parses to a slides array");
      assert(
        parsed.slides.every((s) => typeof s.title === "string" && Array.isArray(s.bullets)),
        "presentation: every slide has a title and bullets array",
      );
    }

    // ----- flashcards ------------------------------------------------------
    console.log("\n[flashcards]");
    {
      const id = newAssetId("flashcards");
      const result = await generateFlashcards(id, {
        prompt: "stub flashcards prompt",
        cardCount: 10,
      });
      assert(typeof result.storageKey === "string" && result.storageKey.endsWith(".json"), "flashcards: storageKey ends with .json");
      assert(fileNonEmpty(result.storageKey), "flashcards: storage file exists and is non-empty");
      assert(result.mimeType === "application/json", `flashcards: mimeType is application/json (got ${result.mimeType})`);
      const parsed = JSON.parse(fs.readFileSync(getAssetAbsolutePath(result.storageKey), "utf-8"));
      assert(Array.isArray(parsed?.cards) && parsed.cards.length > 0, "flashcards: file parses to a cards array");
      assert(
        parsed.cards.every((c) => typeof c.front === "string" && typeof c.back === "string"),
        "flashcards: every card has front and back strings",
      );
    }
  } finally {
    // Clean up every asset directory we wrote so repeated runs don't pile
    // up files under uploads/media/.
    for (const id of createdAssetIds) {
      try {
        deleteAssetDir(id);
      } catch {}
    }
  }

  console.log("\n--- Summary ---");
  console.log(`pass: ${pass}, fail: ${fail}`);
  if (!LIVE) {
    console.log(
      `stub call counts: geminiImage=${callCounts.geminiImage} geminiText=${callCounts.geminiText} openaiChat=${callCounts.openaiChat} openaiImages=${callCounts.openaiImages}`,
    );
  }
  if (fail > 0) {
    console.log("failures:");
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("test-media-generators: unexpected error:", err);
  process.exit(1);
});
