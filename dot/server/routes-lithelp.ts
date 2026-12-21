// LitHelp (Litigation Help) admin API — /api/admin/lithelp.
//
// Admin/Owner only. Every record is scoped to the signed-in admin. Nothing
// here places, answers or records a real call; statuses are simulated and
// reports are demo data (see server/lithelp.ts).

import { Router, type Request } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { requireAdmin } from "./middleware/auth";
import { storage } from "./storage";
import {
  AA_VOICE_KEY,
  DEMO_PASSAGE,
  INCOMING_ACTIONS,
  INCOMING_TRIGGERS,
  LITHELP_VOICE_KEYS,
  LITHELP_VOICE_MODES,
  MY_VOICE_KEY,
  PRESET_VOICE_KEYS,
  RECURRENCES,
  STATUS_FLOW,
  VOICE_MODE_LABELS,
  cancelTask,
  createAcrTask,
  createScheduledCall,
  generateDemoReport,
  getCachedAudio,
  getSettings,
  listReports,
  listTasks,
  passageHash,
  readAudio,
  saveSettings,
  simulateTask,
  storeAudio,
  voiceLabel,
} from "./lithelp";

export const lithelpRouter = Router();
lithelpRouter.use(requireAdmin);

function userId(req: Request): string {
  const u = req.user as { id?: string } | undefined;
  if (!u?.id) throw Object.assign(new Error("Not signed in"), { status: 401 });
  return String(u.id);
}

async function readyClone(uid: string): Promise<{ id: string; name: string } | null> {
  const prefs = await storage.getUserPreferencesData(uid);
  const clone = (prefs?.customPreferences as any)?.voiceClone;
  return clone?.id && clone.status === "ready" ? { id: String(clone.id), name: String(clone.name || "My Voice") } : null;
}

function fail(res: any, error: any, fallback = "Request failed") {
  if (error?.name === "ZodError") return res.status(400).json({ message: "Validation failed", details: error.errors });
  res.status(error?.status || 500).json({ message: error?.message || fallback });
}

function parseId(raw: string): number {
  const id = Number.parseInt(raw, 10);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("Invalid id"), { status: 400 });
  return id;
}

// ---- Settings + voices -----------------------------------------------------

lithelpRouter.get("/settings", async (req, res) => {
  try {
    res.json({ settings: await getSettings(userId(req)), voiceModes: VOICE_MODE_LABELS, statusFlow: STATUS_FLOW });
  } catch (e) { fail(res, e); }
});

const settingsSchema = z.object({
  voiceMode: z.enum(LITHELP_VOICE_MODES).optional(),
  voice: z.enum(LITHELP_VOICE_KEYS).optional(),
  incomingTrigger: z.enum(INCOMING_TRIGGERS).optional(),
  incomingAction: z.enum(INCOMING_ACTIONS).optional(),
  greeting: z.string().max(1000).optional(),
  instructions: z.string().max(4000).optional(),
  forwardTo: z.string().max(200).optional(),
}).strict();

lithelpRouter.put("/settings", async (req, res) => {
  try {
    const uid = userId(req);
    const patch = settingsSchema.parse(req.body ?? {});
    if (patch.voice === MY_VOICE_KEY && !(await readyClone(uid))) {
      return res.status(409).json({ message: "You don't have a ready voice clone yet." });
    }
    res.json({ settings: await saveSettings(uid, patch) });
  } catch (e) { fail(res, e); }
});

lithelpRouter.get("/voices", async (req, res) => {
  try {
    const clone = await readyClone(userId(req));
    const { VOICE_PRESETS } = await import("./ai-media");
    res.json({
      voices: [
        { id: AA_VOICE_KEY, label: voiceLabel(AA_VOICE_KEY), description: "Default shared clone voice", kind: "clone" },
        ...(clone ? [{ id: MY_VOICE_KEY, label: voiceLabel(MY_VOICE_KEY, clone.name), description: "Your own cloned voice", kind: "clone" }] : []),
        ...VOICE_PRESETS.filter((v) => (PRESET_VOICE_KEYS as readonly string[]).includes(v.id))
          .map((v) => ({ id: v.id, label: v.label, description: v.description, kind: "preset" })),
      ],
    });
  } catch (e) { fail(res, e); }
});

// ---- Tasks -----------------------------------------------------------------

lithelpRouter.get("/tasks", async (req, res) => {
  try { res.json(await listTasks(userId(req))); } catch (e) { fail(res, e); }
});

lithelpRouter.post("/tasks/scheduled-call", async (req, res) => {
  try {
    const body = z.object({
      recipient: z.string().trim().min(2).max(200),
      scheduledAt: z.coerce.date(),
      purpose: z.string().max(2000).nullable().optional(),
      recurrence: z.enum(RECURRENCES).default("none"),
    }).parse(req.body ?? {});
    if (!Number.isFinite(body.scheduledAt.getTime()) || body.scheduledAt.getTime() < Date.now() - 60_000) {
      return res.status(400).json({ message: "Choose a future date and time." });
    }
    res.status(201).json(await createScheduledCall(userId(req), {
      recipient: body.recipient,
      scheduledAt: body.scheduledAt,
      purpose: body.purpose?.trim() || null,
      recurrence: body.recurrence,
    }));
  } catch (e) { fail(res, e); }
});

lithelpRouter.post("/tasks/acr", async (req, res) => {
  try {
    const body = z.object({ description: z.string().trim().min(5).max(2000) }).parse(req.body ?? {});
    const uid = userId(req);
    const clone = await readyClone(uid);
    res.status(201).json(await createAcrTask(uid, body.description, clone?.name));
  } catch (e) { fail(res, e); }
});

lithelpRouter.post("/tasks/:id/cancel", async (req, res) => {
  try {
    const task = await cancelTask(userId(req), parseId(req.params.id));
    if (!task) return res.status(404).json({ message: "Task not found" });
    res.json(task);
  } catch (e) { fail(res, e); }
});

lithelpRouter.post("/tasks/:id/simulate", async (req, res) => {
  try {
    const { task, advanced } = await simulateTask(userId(req), parseId(req.params.id));
    if (!task) return res.status(404).json({ message: "Task not found" });
    if (!advanced) return res.status(409).json({ message: "This task is already at its final simulated status.", task });
    res.json(task);
  } catch (e) { fail(res, e); }
});

const reportLimiter = rateLimit({
  windowMs: 60_000,
  max: 12,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many demo reports — try again in a minute." },
});

lithelpRouter.post("/tasks/:id/demo-output", reportLimiter, async (req, res) => {
  try {
    const uid = userId(req);
    const clone = await readyClone(uid);
    const task = await generateDemoReport(uid, parseId(req.params.id), { cloneName: clone?.name });
    if (!task) return res.status(404).json({ message: "Task not found" });
    res.json(task);
  } catch (e) { fail(res, e, "Could not generate demo output"); }
});

lithelpRouter.get("/reports", async (req, res) => {
  try { res.json(await listReports(userId(req))); } catch (e) { fail(res, e); }
});

// ---- Demo reading ----------------------------------------------------------

lithelpRouter.get("/demo-reading", (_req, res) => {
  res.json(DEMO_PASSAGE);
});

const audioLimiter = rateLimit({
  windowMs: 60_000,
  max: 6,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many audio requests — try again in a minute." },
});

const inflight = new Map<string, Promise<string>>();

lithelpRouter.post("/demo-reading/audio", audioLimiter, async (req, res) => {
  try {
    const uid = userId(req);
    const body = z.object({ voice: z.enum(LITHELP_VOICE_KEYS).optional() }).parse(req.body ?? {});
    const voice = body.voice ?? (await getSettings(uid)).voice;
    let cacheKey: string;
    let synth: () => Promise<{ mime: string; audio: Buffer }>;
    if (voice === AA_VOICE_KEY || voice === MY_VOICE_KEY) {
      if (!process.env.ELEVENLABS_API_KEY) {
        return res.status(503).json({ message: "Text-to-speech is unavailable: the ElevenLabs connection is not configured." });
      }
      const { resolveDigestVoice, synthesizeWithClonedVoice } = await import("./elevenlabs");
      let providerId: string;
      if (voice === AA_VOICE_KEY) {
        try { providerId = (await resolveDigestVoice()).id; }
        catch (err: any) { return res.status(503).json({ message: `Text-to-speech is unavailable: ${err.message}` }); }
      } else {
        const clone = await readyClone(uid);
        if (!clone) return res.status(409).json({ message: "Your voice clone is not ready." });
        providerId = clone.id;
      }
      cacheKey = `elevenlabs:${providerId}:${passageHash()}`;
      synth = async () => ({ mime: "audio/mpeg", audio: await synthesizeWithClonedVoice(providerId, DEMO_PASSAGE.text) });
    } else {
      cacheKey = `preset:${voice}:${passageHash()}`;
      synth = async () => {
        const { synthesizeVoicePreview } = await import("./ai-media");
        return { mime: "audio/wav", audio: await synthesizeVoicePreview(DEMO_PASSAGE.text, voice, "en-US") };
      };
    }
    const hit = await getCachedAudio(cacheKey);
    if (hit) return res.json({ id: hit.id, url: `/api/admin/lithelp/demo-reading/audio/${hit.id}`, cached: true, voice });
    let job = inflight.get(cacheKey);
    if (!job) {
      job = (async () => {
        const out = await synth();
        if (!out.audio?.length) throw new Error("The speech provider returned no audio.");
        return storeAudio(cacheKey, out.mime, out.audio);
      })().finally(() => inflight.delete(cacheKey));
      inflight.set(cacheKey, job);
    }
    let id: string;
    try { id = await job; }
    catch (err: any) { return res.status(503).json({ message: `Text-to-speech is unavailable: ${err?.message || "provider error"}` }); }
    res.json({ id, url: `/api/admin/lithelp/demo-reading/audio/${id}`, cached: false, voice });
  } catch (e) { fail(res, e, "Text-to-speech failed"); }
});

lithelpRouter.get("/demo-reading/audio/:id", async (req, res) => {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.sendStatus(404);
    const row = await readAudio(req.params.id);
    if (!row) return res.sendStatus(404);
    res.set({
      "Content-Type": row.mime,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    }).send(row.audio);
  } catch { res.sendStatus(503); }
});
