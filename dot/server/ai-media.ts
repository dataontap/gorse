import {optionalClient} from "./optional-client";
import { GoogleGenAI } from "@google/genai";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
// @ts-ignore -- ffmpeg-static has no types but exports a string path (or null).
import ffmpegStatic from "ffmpeg-static";
// @ts-ignore -- ffprobe-static exposes { path: string }
import ffprobeStatic from "ffprobe-static";
import { writeAssetFile, writeAssetFileAsync, getAssetAbsolutePath } from "./media-storage";
import { openai } from "./replit_integrations/audio/client";
import type { MediaAssetType } from "@shared/schema";
import { getRoamBrandFinish, type RoamBrandFinish } from "./roam-brand-finish";

// Resolve ffmpeg/ffprobe binaries: prefer bundled (ffmpeg-static / ffprobe-static)
// because the deployment runtime does NOT include ffmpeg on PATH; fall back to
// the PATH binary (dev environments) if the bundled lookup fails.
const FFMPEG_BIN: string =
  (typeof ffmpegStatic === "string" && ffmpegStatic) ||
  (ffmpegStatic && typeof (ffmpegStatic as any).path === "string" ? (ffmpegStatic as any).path : "") ||
  "ffmpeg";
const FFPROBE_BIN: string =
  (ffprobeStatic && typeof (ffprobeStatic as any).path === "string" ? (ffprobeStatic as any).path : "") ||
  (typeof ffprobeStatic === "string" ? ffprobeStatic : "") ||
  "ffprobe";

const ai = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  },
}));

export interface GenerationResult {
  storageKey: string;
  mimeType: string;
  thumbnailKey?: string;
  durationSeconds?: number;
  sizeBytes?: number;
  provider: string;
}

interface RoamableGenerationParams {
  applyRoam?: boolean;
  language?: string;
}

export interface AudioGenerationParams extends RoamableGenerationParams {
  prompt: string;
  voiceName?: string;
  script?: string;
}

export interface VideoGenerationParams extends RoamableGenerationParams {
  prompt: string;
  aspectRatio?: string;
  durationSeconds?: number;
  shotList?: Array<{ shot?: number; visual?: string; voiceover?: string }>;
  script?: string;
  voiceName?: string;
}

const TEXT_MODEL = "gemini-2.5-flash";
const IMAGE_MODEL = "gemini-2.5-flash-image";
const OPENAI_TTS_MODEL = "gpt-audio";
const OPENAI_IMAGE_MODEL = "gpt-image-1";

export interface PresentationGenerationParams extends RoamableGenerationParams {
  prompt: string;
  slideCount?: number;
}

export interface FlashcardsGenerationParams extends RoamableGenerationParams {
  prompt: string;
  cardCount?: number;
}

export interface ImageGenerationParams extends RoamableGenerationParams {
  prompt: string;
  aspectRatio?: string;
}

const OPENAI_VOICES = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"] as const;
type OpenAIVoice = (typeof OPENAI_VOICES)[number];

function mapVoice(name?: string): OpenAIVoice {
  if (!name) return "alloy";
  const lower = name.toLowerCase();
  if ((OPENAI_VOICES as readonly string[]).includes(lower)) return lower as OpenAIVoice;
  // Map Gemini-style voice names to OpenAI voices
  const map: Record<string, OpenAIVoice> = {
    kore: "nova",
    puck: "fable",
    charon: "onyx",
    fenrir: "echo",
    aoede: "shimmer",
  };
  return map[lower] || "alloy";
}

function aspectRatioToSize(aspect?: string): "1024x1024" | "1536x1024" | "1024x1536" {
  switch (aspect) {
    case "16:9":
    case "4:3":
      return "1536x1024";
    case "9:16":
    case "3:4":
      return "1024x1536";
    default:
      return "1024x1024";
  }
}

function aspectRatioToVideoDimensions(aspect?: string): { width: number; height: number } {
  switch (aspect) {
    case "9:16":
      return { width: 720, height: 1280 };
    case "1:1":
      return { width: 1080, height: 1080 };
    case "4:3":
      return { width: 1280, height: 960 };
    case "3:4":
      return { width: 960, height: 1280 };
    case "16:9":
    default:
      return { width: 1280, height: 720 };
  }
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG_BIN, args);
    let stderr = "";
    proc.stderr.on("data", (d) => { stderr += d.toString(); });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-500)}`));
    });
  });
}

function probeDuration(filePath: string): Promise<number | undefined> {
  return new Promise((resolve) => {
    const proc = spawn(FFPROBE_BIN, [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    let stdout = "";
    proc.stdout.on("data", (d) => { stdout += d.toString(); });
    proc.on("close", (code) => {
      if (code !== 0) return resolve(undefined);
      const seconds = parseFloat(stdout.trim());
      resolve(Number.isFinite(seconds) ? Math.round(seconds) : undefined);
    });
    proc.on("error", () => resolve(undefined));
  });
}

async function extractVideoThumbnail(assetId: string, videoPath: string): Promise<string> {
  const tmpFile = path.join(os.tmpdir(), `thumb-${assetId}-${Date.now()}.jpg`);
  try {
    await runFfmpeg([
      "-y",
      "-ss", "1",
      "-i", videoPath,
      "-frames:v", "1",
      "-q:v", "3",
      tmpFile,
    ]);
    const buf = fs.readFileSync(tmpFile);
    return await writeAssetFileAsync(assetId, "thumbnail.jpg", buf);
  } finally {
    if (fs.existsSync(tmpFile)) {
      try { fs.unlinkSync(tmpFile); } catch {}
    }
  }
}

function stripJsonCodeFences(text: string): string {
  let s = text.trim();
  // Strip ```json ... ``` or ``` ... ``` fences
  const fenceMatch = s.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i);
  if (fenceMatch) s = fenceMatch[1].trim();
  // Extract first JSON object/array if surrounded by prose
  if (!(s.startsWith("{") || s.startsWith("["))) {
    const objStart = s.indexOf("{");
    const arrStart = s.indexOf("[");
    let start = -1;
    if (objStart >= 0 && (arrStart < 0 || objStart < arrStart)) start = objStart;
    else if (arrStart >= 0) start = arrStart;
    if (start >= 0) {
      const opener = s[start];
      const closer = opener === "{" ? "}" : "]";
      const end = s.lastIndexOf(closer);
      if (end > start) s = s.slice(start, end + 1);
    }
  }
  return s.trim();
}

function tryParseJsonLoose(text: string): any {
  const cleaned = stripJsonCodeFences(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    // Last-ditch: remove trailing commas before } or ]
    const repaired = cleaned.replace(/,\s*([}\]])/g, "$1");
    return JSON.parse(repaired);
  }
}

// ROAM brand finish text built from the registered skill's payload.

function paletteToText(payload: RoamBrandFinish): string {
  return payload.palette
    .map((p) => `${p.name.toLowerCase()} ${p.hex}`)
    .join(", ");
}

function buildRoamBrandFinishText(payload: RoamBrandFinish): string {
  const palette = paletteToText(payload);
  return `Roam brand finish (apply to every generated asset; sourced from the "${payload.skill.name}" skill registered in Ethos):
- Visuals: use the Roam palette — ${palette}. Photographic visuals respect these accent colors and avoid clashing palettes.
- Typography: use ${payload.typography.fontFamily} for any rendered text in images, slides, or video frames.
- UI surfaces: ${payload.radius.px} px corner radius on buttons, cards, badges, and other UI-style elements.
- Voice: ${payload.voice.summary}. ${payload.voice.note}
- Locale capitalization (en-US): ${payload.localeCapitalization.enUS}
- Locale capitalization (es-MX): ${payload.localeCapitalization.esMX}
- Calls to action: 1–3 words, action-led (e.g. "Get Started", "Compare Plans", "Comenzar").
- Skill reference: ${payload.skill.description}`;
}

function buildRoamImageFinishText(payload: RoamBrandFinish): string {
  const palette = paletteToText(payload);
  return `Roam brand finish for this image (sourced from the "${payload.skill.name}" skill registered in Ethos):
- Color accents: ${palette}. Avoid clashing palettes; photographic subjects can stay natural but should harmonize with these accents.
- Any text rendered in the image must use the ${payload.typography.fontFamily} typeface.
- Any UI-style elements (buttons, cards, badges, panels) must have ${payload.radius.px} px rounded corners.
- Tone is ${payload.voice.summary} — no chaotic or jarring composition.`;
}

async function loadRoamFinishIfApplied(applyRoam: boolean): Promise<RoamBrandFinish | null> {
  if (!applyRoam) return null;
  return getRoamBrandFinish();
}

async function buildRoamBrandedSystemInstruction(base: string, applyRoam: boolean): Promise<string> {
  const payload = await loadRoamFinishIfApplied(applyRoam);
  if (!payload) return base;
  return `${buildRoamBrandFinishText(payload)}\n\n${base}`;
}

async function applyRoamFinishToImagePrompt(prompt: string, applyRoam: boolean): Promise<string> {
  const payload = await loadRoamFinishIfApplied(applyRoam);
  if (!payload) return prompt;
  return `${prompt.trim()}\n\n${buildRoamImageFinishText(payload)}`;
}

function shouldApplyRoam(params: RoamableGenerationParams | undefined | null): boolean {
  // Default false so non-Studio callers (seeds, tests) skip the ROAM rules.
  if (!params || typeof params.applyRoam !== "boolean") return false;
  return params.applyRoam;
}

// ROAM locale + voice validator (OXION-gated). Errors prefixed "ROAM skill:".

const TITLE_CASE_SMALL_WORDS = new Set([
  "a", "an", "and", "as", "at", "but", "by", "en", "for", "from", "if",
  "in", "is", "of", "on", "or", "the", "to", "v", "via", "vs", "with",
]);

function normalizeLocale(language: string | undefined | null): "en-US" | "es-MX" | null {
  if (!language) return null;
  const lower = language.toLowerCase().trim();
  if (lower.startsWith("es")) return "es-MX";
  if (lower.startsWith("en")) return "en-US";
  return null;
}

function isTitleCaseEnglish(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  return words.every((raw, i) => {
    const stripped = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
    if (!stripped) return true;
    const lower = stripped.toLowerCase();
    if (i > 0 && i < words.length - 1 && TITLE_CASE_SMALL_WORDS.has(lower)) return true;
    return /^[A-Z0-9]/.test(stripped);
  });
}

function isSentenceCaseSpanish(text: string): boolean {
  // Tolerate up to 30% caps on non-first words for proper nouns.
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return true;
  const rest = words.slice(1);
  const capCount = rest.filter((w) => /^[A-ZÁÉÍÓÚÑ][a-záéíóúñ]/.test(w)).length;
  return capCount / rest.length <= 0.3;
}

const ES_SMALL_WORDS = new Set([
  "a", "al", "ante", "bajo", "con", "contra", "de", "del", "desde", "durante",
  "e", "en", "entre", "hacia", "hasta", "la", "las", "lo", "los", "mediante",
  "ni", "o", "para", "por", "pues", "que", "según", "si", "sin", "so", "sobre",
  "tras", "u", "un", "una", "uno", "y",
]);

function looksTitleCasedSpanish(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length < 5) return false;
  const content = words.filter((w) => {
    const stripped = w.replace(/^[^\p{L}0-9]+|[^\p{L}0-9]+$/gu, "").toLowerCase();
    return stripped.length > 0 && !ES_SMALL_WORDS.has(stripped);
  });
  if (content.length < 4) return false;
  return content.every((w) => /^[A-ZÁÉÍÓÚÑ]/.test(w));
}

function hasInformalSpanish(text: string): boolean {
  // Avoid \b — JS regex \b mishandles accented chars.
  return /(?:^|[\s.,;:!?¿¡()"'])(?:tú|tus|te)(?=[\s.,;:!?¿¡()"']|$)/i.test(text);
}

export interface RoamCopyToValidate {
  title?: string;
  titles?: string[];
  bodies?: string[];
}

export function validateRoamCopy(
  language: string | undefined,
  copy: RoamCopyToValidate,
): void {
  const locale = normalizeLocale(language) ?? "en-US";
  const allTitles = [
    ...(copy.title ? [copy.title] : []),
    ...(copy.titles || []),
  ].filter((s): s is string => typeof s === "string" && s.trim().length > 0);
  const allBodies = (copy.bodies || []).filter(
    (s): s is string => typeof s === "string" && s.trim().length > 0,
  );

  if (locale === "en-US") {
    for (const title of allTitles) {
      if (!isTitleCaseEnglish(title)) {
        throw new Error(
          `ROAM skill: en-US titles must use Title Case. Offending title: "${title.slice(0, 80)}". See the Roam Web Design System instruction in Ethos.`,
        );
      }
    }
    return;
  }

  for (const title of allTitles) {
    if (!isSentenceCaseSpanish(title)) {
      throw new Error(
        `ROAM skill: es-MX titles must use sentence case (no Title Case). Offending title: "${title.slice(0, 80)}". See the Roam Web Design System instruction in Ethos.`,
      );
    }
    if (hasInformalSpanish(title)) {
      throw new Error(
        `ROAM skill: es-MX copy must address the reader formally as 'usted' — avoid 'tú', 'tus', or 'te'. Offending title: "${title.slice(0, 80)}".`,
      );
    }
  }
  for (const body of allBodies) {
    if (hasInformalSpanish(body)) {
      throw new Error(
        `ROAM skill: es-MX copy must address the reader formally as 'usted' — avoid 'tú', 'tus', or 'te'. Offending body: "${body.slice(0, 120)}".`,
      );
    }
    if (looksTitleCasedSpanish(body)) {
      throw new Error(
        `ROAM skill: es-MX body text must use sentence case (no Title Case). Offending body: "${body.slice(0, 120)}". See the Roam Web Design System instruction in Ethos.`,
      );
    }
  }
}

async function generateNarrationScript(prompt: string, applyRoam: boolean): Promise<string> {
  const systemInstruction = await buildRoamBrandedSystemInstruction(
    applyRoam
      ? `You are a professional voiceover scriptwriter. Apply the Roam brand finish above to everything you write. Given a brief, return ONLY the narration text to be spoken aloud — no stage directions, no markdown, no headings. Aim for 60-180 seconds of speech (roughly 150-450 words).`
      : `You are a professional voiceover scriptwriter. Given a brief, return ONLY the narration text to be spoken aloud — no stage directions, no markdown, no headings. Aim for 60-180 seconds of speech (roughly 150-450 words).`,
    applyRoam,
  );
  const response = await ai.models.generateContent({
    model: TEXT_MODEL,
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    config: { systemInstruction } as any,
  });
  const text = (response.text || "").trim();
  if (!text) throw new Error("Failed to generate narration script");
  return text;
}

async function generateShotListFromPrompt(
  prompt: string,
  aspectRatio: string,
  applyRoam: boolean,
): Promise<Array<{ shot: number; visual: string; voiceover: string }>> {
  const base = applyRoam
    ? `You are a video storyboard author. Apply the Roam brand finish above to every visual prompt and every voiceover line. Produce a JSON object exactly in the form:
{"shots": [{"shot": 1, "visual": "<image generation prompt for this shot>", "voiceover": "<narration for this shot>"}]}
Generate 4-8 shots for a ${aspectRatio} aspect ratio video. Each visual should be a vivid, concrete prompt suitable for an image generation model. Each voiceover should be 1-3 sentences. Respond with JSON only.`
    : `You are a video storyboard author. Produce a JSON object exactly in the form:
{"shots": [{"shot": 1, "visual": "<image generation prompt for this shot>", "voiceover": "<narration for this shot>"}]}
Generate 4-8 shots for a ${aspectRatio} aspect ratio video. Each visual should be a vivid, concrete prompt suitable for an image generation model. Each voiceover should be 1-3 sentences. Respond with JSON only.`;
  const systemInstruction = await buildRoamBrandedSystemInstruction(base, applyRoam);
  const response = await ai.models.generateContent({
    config: { systemInstruction, responseMimeType: "application/json" } as any,
    model: TEXT_MODEL,
    contents: [{ role: "user", parts: [{ text: prompt }] }],
  });
  const parsed = tryParseJsonLoose(response.text || "");
  const shots = Array.isArray(parsed?.shots) ? parsed.shots : null;
  if (!shots || shots.length === 0) {
    throw new Error("Failed to generate a video shot list from the prompt");
  }
  return shots
    .map((s: any, i: number) => ({
      shot: typeof s.shot === "number" ? s.shot : i + 1,
      visual: typeof s.visual === "string" ? s.visual : "",
      voiceover: typeof s.voiceover === "string" ? s.voiceover : "",
    }))
    .filter((s: any) => s.visual && s.voiceover);
}

async function synthesizeNarration(
  text: string,
  voice: OpenAIVoice,
  language?: string,
): Promise<Buffer> {
  const trimmed = text.trim().slice(0, 4000);
  if (!trimmed) throw new Error("Cannot synthesize empty narration");
  // The Replit AI gateway exposes OpenAI's audio capabilities through the
  // chat-completions surface (gpt-audio model), not the standalone
  // /audio/speech endpoint. We request WAV so ffmpeg/ffprobe can read it
  // reliably for downstream stitching and duration probing.
  const langPart = language && language.trim() ? ` in ${language.trim()}` : "";
  const systemPrompt = language && language.trim()
    ? `You are an assistant that performs text-to-speech. Speak in ${language.trim()}.`
    : "You are an assistant that performs text-to-speech.";
  const response = await openai.chat.completions.create({
    model: OPENAI_TTS_MODEL,
    modalities: ["text", "audio"],
    audio: { voice, format: "wav" },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: `Repeat the following text verbatim, in a natural narrative voice${langPart}: ${trimmed}` },
    ],
  } as any);
  const audioData = (response.choices?.[0]?.message as any)?.audio?.data;
  if (!audioData) throw new Error("TTS response contained no audio data");
  return Buffer.from(audioData, "base64");
}

// Preset voices exposed to the subscriber Advanced Routing "voice cloning"
// picker. Each maps to an OpenAI TTS voice via mapVoice().
export const VOICE_PRESETS = [
  { id: "alloy", label: "Alloy", description: "Balanced and neutral" },
  { id: "echo", label: "Echo", description: "Warm and resonant" },
  { id: "fable", label: "Fable", description: "Expressive storyteller" },
  { id: "onyx", label: "Onyx", description: "Deep and confident" },
  { id: "nova", label: "Nova", description: "Bright and friendly" },
  { id: "shimmer", label: "Shimmer", description: "Soft and soothing" },
] as const;

/**
 * Synthesize a short voice preview (e.g. the AI voice agent greeting) with a
 * selected preset voice. Returns raw WAV bytes — no media-library asset is
 * created.
 */
export async function synthesizeVoicePreview(
  text: string,
  voiceName?: string,
  language?: string,
): Promise<Buffer> {
  const trimmed = (text || "").trim().slice(0, 600);
  if (!trimmed) throw new Error("Voice preview requires text");
  return synthesizeNarration(trimmed, mapVoice(voiceName), language);
}

async function generateImageBufferGemini(prompt: string): Promise<{ buffer: Buffer; mimeType: string }> {
  const response = await ai.models.generateContent({
    model: IMAGE_MODEL,
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    config: { responseModalities: ["IMAGE", "TEXT"] as any } as any,
  });
  const candidate = response.candidates?.[0];
  const part = candidate?.content?.parts?.find((p: any) => p.inlineData?.data);
  const inline = (part as any)?.inlineData;
  if (!inline?.data) {
    throw new Error("Gemini image model returned no image data");
  }
  return {
    buffer: Buffer.from(inline.data, "base64"),
    mimeType: inline.mimeType || "image/png",
  };
}

async function generateImageBufferOpenAI(
  prompt: string,
  aspectRatio?: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const size = aspectRatioToSize(aspectRatio);
  const response = await openai.images.generate({
    model: OPENAI_IMAGE_MODEL,
    prompt,
    size,
    n: 1,
  });
  const data = response.data?.[0];
  const b64 = data?.b64_json;
  if (!b64) {
    throw new Error("OpenAI image model returned no image data");
  }
  return { buffer: Buffer.from(b64, "base64"), mimeType: "image/png" };
}

async function generateImageBuffer(
  prompt: string,
  aspectRatio?: string,
  applyRoam: boolean = false,
): Promise<{ buffer: Buffer; mimeType: string; provider: string }> {
  // Image models take no system instruction; append finish to user prompt.
  const brandedPrompt = await applyRoamFinishToImagePrompt(prompt, applyRoam);
  let geminiError: Error | null = null;
  try {
    // Gemini takes no size param; hint the aspect ratio inline.
    const geminiPrompt = aspectRatio
      ? `${brandedPrompt}\n\nAspect ratio: ${aspectRatio}.`
      : brandedPrompt;
    const out = await generateImageBufferGemini(geminiPrompt);
    return { ...out, provider: IMAGE_MODEL };
  } catch (err: any) {
    geminiError = err;
    console.warn(`[ai-media] Gemini image fallback to OpenAI: ${err?.message || err}`);
  }
  try {
    const out = await generateImageBufferOpenAI(brandedPrompt, aspectRatio);
    return { ...out, provider: OPENAI_IMAGE_MODEL };
  } catch (err: any) {
    const msg = `Image generation failed. Gemini: ${geminiError?.message || "unknown"}. OpenAI: ${err?.message || "unknown"}`;
    throw new Error(msg);
  }
}

export async function generateAudio(assetId: string, params: AudioGenerationParams): Promise<GenerationResult> {
  const applyRoam = shouldApplyRoam(params);
  let scriptText = typeof params.script === "string" && params.script.trim() ? params.script : "";
  if (!scriptText) {
    // For ad-hoc generation, treat the prompt as a brief and write a script.
    // If the prompt looks like it's already a script (long, contains sentences), use it directly.
    const prompt = (params.prompt || "").trim();
    if (!prompt) throw new Error("Audio generation requires a prompt or script");
    if (prompt.length > 200 && /[.!?]\s/.test(prompt)) {
      scriptText = prompt;
    } else {
      scriptText = await generateNarrationScript(prompt, applyRoam);
    }
  }

  if (applyRoam) {
    validateRoamCopy(params.language, { bodies: [scriptText] });
  }

  const voice = mapVoice(params.voiceName);
  const buffer = await synthesizeNarration(scriptText, voice, params.language);
  const storageKey = await writeAssetFileAsync(assetId, "audio.wav", buffer);
  const durationSeconds = await probeDuration(getAssetAbsolutePath(storageKey));

  return {
    storageKey,
    mimeType: "audio/wav",
    sizeBytes: buffer.length,
    durationSeconds,
    provider: OPENAI_TTS_MODEL,
  };
}

export async function generateVideo(assetId: string, params: VideoGenerationParams): Promise<GenerationResult> {
  const applyRoam = shouldApplyRoam(params);
  const aspectRatio = params.aspectRatio || "16:9";
  const { width, height } = aspectRatioToVideoDimensions(aspectRatio);
  const voice = mapVoice(params.voiceName);

  let shots: Array<{ shot?: number; visual?: string; voiceover?: string }> = [];
  if (Array.isArray(params.shotList) && params.shotList.length > 0) {
    shots = params.shotList.filter(
      (s) => s && typeof s.visual === "string" && typeof s.voiceover === "string",
    );
  }
  if (shots.length === 0) {
    shots = await generateShotListFromPrompt(params.prompt, aspectRatio, applyRoam);
  }
  if (shots.length === 0) {
    throw new Error("No usable shots for video generation");
  }
  if (applyRoam) {
    validateRoamCopy(params.language, {
      bodies: shots
        .map((s) => s.voiceover)
        .filter((v): v is string => typeof v === "string" && v.length > 0),
    });
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `vid-${assetId}-`));
  try {
    const clipPaths: string[] = [];
    for (let i = 0; i < shots.length; i++) {
      const shot = shots[i];
      const visualPrompt = (shot.visual || params.prompt).trim();
      const narration = (shot.voiceover || "").trim();
      if (!narration) continue;

      const { buffer: imgBuffer } = await generateImageBuffer(visualPrompt, aspectRatio, applyRoam);
      const imgPath = path.join(tmpDir, `img_${i}.png`);
      fs.writeFileSync(imgPath, imgBuffer);

      const audioBuffer = await synthesizeNarration(narration, voice, params.language);
      const audioPath = path.join(tmpDir, `aud_${i}.wav`);
      fs.writeFileSync(audioPath, audioBuffer);

      const clipPath = path.join(tmpDir, `clip_${i}.mp4`);
      await runFfmpeg([
        "-y",
        "-loop", "1",
        "-framerate", "30",
        "-i", imgPath,
        "-i", audioPath,
        "-vf", `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:-1:-1:color=black,setsar=1`,
        "-c:v", "libx264",
        "-tune", "stillimage",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "128k",
        "-ar", "44100",
        "-ac", "2",
        "-shortest",
        clipPath,
      ]);
      clipPaths.push(clipPath);
    }

    if (clipPaths.length === 0) {
      throw new Error("No video clips were produced");
    }

    const finalPath = path.join(tmpDir, "final.mp4");
    if (clipPaths.length === 1) {
      fs.copyFileSync(clipPaths[0], finalPath);
    } else {
      const listPath = path.join(tmpDir, "list.txt");
      fs.writeFileSync(
        listPath,
        clipPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n"),
      );
      await runFfmpeg([
        "-y",
        "-f", "concat",
        "-safe", "0",
        "-i", listPath,
        "-c:v", "libx264",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "128k",
        "-ar", "44100",
        "-ac", "2",
        finalPath,
      ]);
    }

    const finalBuffer = fs.readFileSync(finalPath);
    const storageKey = await writeAssetFileAsync(assetId, "video.mp4", finalBuffer);
    const thumbnailKey = await extractVideoThumbnail(assetId, finalPath);
    const durationSeconds = await probeDuration(finalPath);

    return {
      storageKey,
      mimeType: "video/mp4",
      sizeBytes: finalBuffer.length,
      thumbnailKey,
      durationSeconds,
      provider: `${OPENAI_TTS_MODEL}+${IMAGE_MODEL}+ffmpeg`,
    };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

export async function generatePresentation(assetId: string, params: PresentationGenerationParams): Promise<GenerationResult> {
  const applyRoam = shouldApplyRoam(params);
  const slideCount = Math.min(Math.max(params.slideCount || 6, 3), 20);
  const base = applyRoam
    ? `You are a slide deck author. Apply the Roam brand finish above to every field — deck title, slide titles, bullets, and speaker notes. Produce a JSON object exactly in the form:
{"title": "<deck title>", "slides": [{"title": "<slide title>", "bullets": ["<bullet>", ...], "notes": "<optional speaker notes>"}]}
The deck must have ${slideCount} slides. Each slide should have 3-5 concise bullets. Respond with JSON only.`
    : `You are a slide deck author. Produce a JSON object exactly in the form:
{"title": "<deck title>", "slides": [{"title": "<slide title>", "bullets": ["<bullet>", ...], "notes": "<optional speaker notes>"}]}
The deck must have ${slideCount} slides. Each slide should have 3-5 concise bullets. Respond with JSON only.`;
  const systemInstruction = await buildRoamBrandedSystemInstruction(base, applyRoam);

  const response = await ai.models.generateContent({
    model: TEXT_MODEL,
    contents: [{ role: "user", parts: [{ text: params.prompt }] }],
    config: {
      systemInstruction,
      responseMimeType: "application/json",
    } as any,
  });

  const text = response.text || "";
  let parsed: any;
  try {
    parsed = tryParseJsonLoose(text);
  } catch {
    throw new Error("Gemini returned invalid presentation JSON");
  }
  if (!parsed?.slides || !Array.isArray(parsed.slides) || parsed.slides.length === 0) {
    throw new Error("Presentation generation returned no slides");
  }
  const validSlides = parsed.slides.filter(
    (s: any) => s && typeof s.title === "string" && Array.isArray(s.bullets),
  );
  if (validSlides.length === 0) {
    throw new Error("Presentation generation returned no well-formed slides");
  }
  if (validSlides.length < Math.ceil(slideCount / 2)) {
    throw new Error(
      `Presentation generation returned only ${validSlides.length} slide(s); expected around ${slideCount}`,
    );
  }
  parsed.slides = validSlides;

  if (applyRoam) {
    validateRoamCopy(params.language, {
      title: typeof parsed.title === "string" ? parsed.title : undefined,
      titles: validSlides.map((s: any) => s.title).filter((t: any) => typeof t === "string"),
      bodies: validSlides.flatMap((s: any) => Array.isArray(s.bullets) ? s.bullets : []),
    });
  }

  const buffer = Buffer.from(JSON.stringify(parsed, null, 2), "utf-8");
  const storageKey = await writeAssetFileAsync(assetId, "presentation.json", buffer);
  return {
    storageKey,
    mimeType: "application/json",
    sizeBytes: buffer.length,
    provider: TEXT_MODEL,
  };
}

export async function generateFlashcards(assetId: string, params: FlashcardsGenerationParams): Promise<GenerationResult> {
  const applyRoam = shouldApplyRoam(params);
  const cardCount = Math.min(Math.max(params.cardCount || 10, 3), 50);
  const base = applyRoam
    ? `You are a study-aid author. Apply the Roam brand finish above to every front and back. Produce a JSON object exactly in the form:
{"topic": "<topic>", "cards": [{"front": "<question or term>", "back": "<answer or definition>"}]}
The deck must have ${cardCount} cards. Keep front and back concise. Respond with JSON only.`
    : `You are a study-aid author. Produce a JSON object exactly in the form:
{"topic": "<topic>", "cards": [{"front": "<question or term>", "back": "<answer or definition>"}]}
The deck must have ${cardCount} cards. Keep front and back concise. Respond with JSON only.`;
  const systemInstruction = await buildRoamBrandedSystemInstruction(base, applyRoam);

  const response = await ai.models.generateContent({
    model: TEXT_MODEL,
    contents: [{ role: "user", parts: [{ text: params.prompt }] }],
    config: {
      systemInstruction,
      responseMimeType: "application/json",
    } as any,
  });

  const text = response.text || "";
  let parsed: any;
  try {
    parsed = tryParseJsonLoose(text);
  } catch (err: any) {
    throw new Error(`Flashcards generation returned unparseable response: ${err?.message || "invalid JSON"}`);
  }
  // The model occasionally wraps the deck in another envelope; unwrap it.
  if (parsed && !Array.isArray(parsed.cards)) {
    if (Array.isArray(parsed.deck)) parsed = { topic: parsed.topic, cards: parsed.deck };
    else if (parsed.flashcards && Array.isArray(parsed.flashcards)) parsed = { topic: parsed.topic, cards: parsed.flashcards };
    else if (Array.isArray(parsed)) parsed = { cards: parsed };
  }
  if (!parsed?.cards || !Array.isArray(parsed.cards) || parsed.cards.length === 0) {
    throw new Error("Flashcards generation returned no cards");
  }
  const validCards = parsed.cards
    .map((c: any) => {
      if (!c) return null;
      const front = typeof c.front === "string" ? c.front : (typeof c.question === "string" ? c.question : (typeof c.term === "string" ? c.term : null));
      const back = typeof c.back === "string" ? c.back : (typeof c.answer === "string" ? c.answer : (typeof c.definition === "string" ? c.definition : null));
      if (!front || !back) return null;
      return { front, back };
    })
    .filter((c: any) => c !== null);
  if (validCards.length === 0) {
    throw new Error("Flashcards generation returned no well-formed cards");
  }
  if (validCards.length < Math.ceil(cardCount / 2)) {
    throw new Error(
      `Flashcards generation returned only ${validCards.length} card(s); expected around ${cardCount}`,
    );
  }
  parsed.cards = validCards;

  if (applyRoam) {
    validateRoamCopy(params.language, {
      titles: validCards.map((c: any) => c.front).filter((s: any) => typeof s === "string"),
      bodies: validCards.map((c: any) => c.back).filter((s: any) => typeof s === "string"),
    });
  }

  const buffer = Buffer.from(JSON.stringify(parsed, null, 2), "utf-8");
  const storageKey = await writeAssetFileAsync(assetId, "flashcards.json", buffer);
  return {
    storageKey,
    mimeType: "application/json",
    sizeBytes: buffer.length,
    provider: TEXT_MODEL,
  };
}

export async function generateImage(assetId: string, params: ImageGenerationParams): Promise<GenerationResult> {
  const applyRoam = shouldApplyRoam(params);
  const { buffer, mimeType, provider } = await generateImageBuffer(params.prompt, params.aspectRatio, applyRoam);
  const ext = mimeType.split("/")[1]?.split(";")[0] || "png";
  const storageKey = await writeAssetFileAsync(assetId, `image.${ext}`, buffer);

  return {
    storageKey,
    mimeType,
    sizeBytes: buffer.length,
    provider,
  };
}

export const mediaGenerators: Record<
  MediaAssetType,
  (assetId: string, params: any) => Promise<GenerationResult>
> = {
  audio: generateAudio,
  video: generateVideo,
  presentation: generatePresentation,
  flashcards: generateFlashcards,
  image: generateImage,
};

const CLARIFIER_FOCUS: Record<MediaAssetType, string> = {
  audio: "voice character, pacing, language, tone, length",
  video: "visual style, motion, aspect ratio, length, mood",
  presentation: "deck topic, target audience, number of slides, tone, key sections to cover",
  flashcards: "subject, difficulty level, number of cards, format (Q&A vs term/definition), language",
  image: "subject, art style, composition, color palette, aspect ratio, mood",
};

export async function clarifyMediaPrompt(
  mediaType: MediaAssetType,
  conversation: Array<{ role: "user" | "assistant"; content: string }>,
  options: { applyRoam?: boolean; language?: string } = {},
): Promise<{ message: string; readyPrompt?: string }> {
  const applyRoam = options.applyRoam !== false;
  const focus = CLARIFIER_FOCUS[mediaType] || "subject, tone, style, length, target audience";
  const localeLine = options.language
    ? `\n\nTarget output locale is ${options.language}. Phrase questions and the final prompt in that locale and embed locale-appropriate capitalization and tone.`
    : "";
  const brandFitParagraph = applyRoam
    ? `\n\nBefore declaring the prompt ready, also proactively confirm brand fit if the user hasn't already specified it: locale (en-US vs es-MX), tone alignment with the Roam voice, and palette/typography fit for any visual asset. Ask only one or two brand-fit questions at a time and skip any the user has already answered.`
    : "";
  const finalPromptNote = applyRoam
    ? `\n\nThe final "prompt" you return MUST embed the Roam brand finish so downstream generators reinforce it.`
    : "";
  const base = `You are an AI media production assistant helping an admin craft a high-quality prompt for ${mediaType} generation.${applyRoam ? " Apply the Roam brand finish above when shaping the final prompt." : ""}${localeLine}

Ask focused clarifying questions about: ${focus}.${brandFitParagraph}

When you have enough information, respond with a JSON object exactly in this form:
{"ready": true, "prompt": "<final detailed generation prompt>", "message": "<short confirmation to the user>"}${finalPromptNote}

Otherwise respond with:
{"ready": false, "message": "<your next clarifying question>"}

Always respond with ONLY a single JSON object, no markdown.`;
  const systemInstruction = await buildRoamBrandedSystemInstruction(base, applyRoam);

  const contents = conversation.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents,
    config: {
      systemInstruction,
      responseMimeType: "application/json",
    } as any,
  });

  const text = response.text || "";
  try {
    const parsed = tryParseJsonLoose(text);
    if (parsed.ready && parsed.prompt) {
      return { message: parsed.message || "Ready to generate.", readyPrompt: parsed.prompt };
    }
    return { message: parsed.message || "Could you share more details?" };
  } catch {
    return { message: text || "Could you share more details?" };
  }
}
