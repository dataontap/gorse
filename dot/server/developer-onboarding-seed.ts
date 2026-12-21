import { randomUUID } from "crypto";
import { db } from "@shared/db";
import { mediaAssets } from "@shared/schema";
import { eq, sql } from "drizzle-orm";
import {
  writeAssetFile,
  writeAssetFileAsync,
  assetFileAvailable,
  backfillBlobIfMissing,
} from "./media-storage";
import { generateAudio, generateVideo } from "./ai-media";

const SEED_KEY = "developer-onboarding-v1";

const SEED_TAG = "Developer Onboarding";

type MediaAssetInsert = typeof mediaAssets.$inferInsert;

interface SeedThumbnail {
  fileName: string;
  mimeType: string;
  content: string;
}

interface ScriptShot {
  shot: number;
  visual: string;
  voiceover: string;
}

type SeedContent =
  | { slides: Array<{ title: string; bullets: string[]; notes?: string }> }
  | { cards: Array<{ front: string; back: string }> };

interface SeedGenerationParams {
  audience?: string;
  tone?: string;
  source?: string;
  slideCount?: number;
  cardCount?: number;
  durationSeconds?: number;
  shotCount?: number;
  format?: string;
  script?: string;
  shotList?: ScriptShot[];
  [key: string]: unknown;
}

interface SeedAssetSpec {
  seedKey: string;
  title: string;
  description: string;
  mediaType: "presentation" | "flashcards" | "audio" | "video";
  provider: string;
  prompt: string;
  fileName: string | null;
  mimeType: string | null;
  content: SeedContent | null;
  generationParams: SeedGenerationParams;
  thumbnail?: SeedThumbnail | null;
}

const SLIDE_DECK = {
  title: "Welcome to Dot BrandVNO — Partner Onboarding",
  slides: [
    {
      title: "Run telecom like software",
      bullets: [
        "Dot BrandVNO turns wireless service into a REST API",
        "Built for product teams who ship like software, not telco projects",
        "One platform: subscribers, eSIM, numbers, billing, webhooks",
        "Sandbox-to-production parity from day one",
      ],
      notes: "Open with the partner-first thesis: telecom is now an API. Set the tone that this onboarding is about shipping, not paperwork.",
    },
    {
      title: "Why partners choose Dot BrandVNO",
      bullets: [
        "Three-call onboarding to a live line, not a six-month integration",
        "Real wholesale carrier coverage with a single contract",
        "Per-brand credentials so each product team owns its keys",
        "24/7 NOC plus a named CSM — humans behind the API",
      ],
      notes: "Position the value prop. Emphasize that we replace the messy MVNO stack with one clean API surface.",
    },
    {
      title: "The three-call quickstart",
      bullets: [
        "POST /users — create the end user",
        "POST /lines — activate a line for that user",
        "GET /lines/{id} — confirm provisioning and grab the line details",
        "All POSTs accept an Idempotency-Key header for safe retries",
      ],
      notes: "Walk through the three calls live in Swagger if there's time. The Idempotency-Key is the most missed detail.",
    },
    {
      title: "Subscriber lifecycle at a glance",
      bullets: [
        "Create → Activate → Suspend → Reactivate → Cancel",
        "Every state change emits a webhook event",
        "Lifecycle calls are scoped to your brand's credentials",
        "Bulk operations available for migrations and onboarding waves",
      ],
      notes: "Show how the lifecycle endpoints map to typical product flows: signup, pause, churn, win-back.",
    },
    {
      title: "eSIM and number portability",
      bullets: [
        "eSIM activation returns a QR plus a SM-DP+ activation code",
        "Port-in flow with explicit failure codes (ACCOUNT_MISMATCH, ZIP_MISMATCH, NAME_MISMATCH, NUMBER_NOT_PORTABLE, CARRIER_REJECTED)",
        "Native and embedded SIM both supported with the same API",
        "Number inventory exposed for area-code-aware allocation",
      ],
      notes: "This is the slide that often unblocks product debates about device support and porting UX.",
    },
    {
      title: "Webhooks and reliability",
      bullets: [
        "Subscriber, usage, and porting events delivered as JSON POSTs",
        "Signed with HMAC SHA-256 via X-OXIO-Signature header",
        "At-least-once delivery — make every handler idempotent on event ID",
        "Replay tooling available from the Dot Integration tab",
      ],
      notes: "Stress idempotency. Most production incidents we triage start with a non-idempotent webhook handler.",
    },
    {
      title: "Security model",
      bullets: [
        "TLS 1.2+ required on every request",
        "Per-brand client ID, client secret, API key, and auth token",
        "Environment-scoped credentials: dev, staging, sandbox, production",
        "Rotate quarterly and immediately on personnel changes",
      ],
      notes: "Encourage partners to wire credentials into their secret manager from day one — never .env files in repos.",
    },
    {
      title: "Launch readiness gates",
      bullets: [
        "Wholesale agreements signed and on file",
        "Regulatory filings (FCC, state PUCs as applicable) in place",
        "Connectivity tested across 4G and 5G in target markets",
        "Operational runbooks reviewed with your CSM",
      ],
      notes: "Use the Launch Checks tab as the visible scorecard. Nothing flips to production until every gate is green.",
    },
    {
      title: "Support model — humans behind the API",
      bullets: [
        "Named Customer Success Manager for product and roadmap",
        "Shared Slack channel for day-to-day questions",
        "SLA email for service-impacting incidents",
        "24/7 NOC for live outages",
      ],
      notes: "Make the three escalation paths explicit. Partners often only learn about the NOC during their first incident — fix that here.",
    },
    {
      title: "Next steps",
      bullets: [
        "Pull credentials from the API Keys tab",
        "Run the three-call quickstart in sandbox today",
        "Work through the Tests Checklist with your engineers",
        "Book the Launch Checks review with your CSM",
      ],
      notes: "End on action. Partners should leave the call with three concrete things to do this week.",
    },
  ],
};

const FLASHCARDS = {
  topic: "Dot BrandVNO partner onboarding",
  cards: [
    {
      front: "How does the BrandVNO API authenticate requests?",
      back: "Per-brand client ID and secret exchanged for an auth token, sent as a Bearer token over TLS 1.2+. Credentials are environment-scoped (dev / staging / sandbox / production).",
    },
    {
      front: "Which endpoint activates a line for an existing end user?",
      back: "POST /lines, with the user_id and the desired plan. Always send an Idempotency-Key header so retries are safe.",
    },
    {
      front: "What does an Idempotency-Key actually buy you?",
      back: "Safe retries on POSTs. If the same key is sent twice within the retention window, Dot returns the original response instead of creating a duplicate resource.",
    },
    {
      front: "How do you retrieve the eSIM activation QR for a line?",
      back: "Call GET /lines/{id}/esim — the response includes the SM-DP+ activation code plus a renderable QR payload.",
    },
    {
      front: "Name the five port-in failure codes a partner must handle.",
      back: "ACCOUNT_MISMATCH, ZIP_MISMATCH, NAME_MISMATCH, NUMBER_NOT_PORTABLE, CARRIER_REJECTED.",
    },
    {
      front: "Which webhook event fires when a subscriber is fully activated?",
      back: "subscriber.activated. Closely related events: subscriber.created, subscriber.suspended, usage.updated, porting.started, porting.completed, porting.failed.",
    },
    {
      front: "How are webhooks signed?",
      back: "HMAC SHA-256 over the raw request body, delivered in the X-OXIO-Signature header. Verify before trusting any payload.",
    },
    {
      front: "What is the difference between sandbox and production?",
      back: "Identical request shapes, identical response shapes — only the base URL and credentials change. Sandbox does not bill or touch real carriers.",
    },
    {
      front: "Which channel is appropriate for a service-impacting incident at 2 a.m.?",
      back: "The 24/7 NOC. Use the SLA email for ticketed incidents and your CSM for product or roadmap questions.",
    },
    {
      front: "Where is the OpenAPI specification published?",
      back: "From the Developer Portal Swagger tab. The interactive UI lives at /api-docs, and the raw OpenAPI 3.0 JSON is at /api/admin/docs/openapi (admin-only).",
    },
    {
      front: "How often does the API Audit refresh?",
      back: "Weekly. It compares deployed backend routes to the OpenAPI spec and surfaces drift before partners hit it.",
    },
    {
      front: "Before going live, what must the Launch Checks tab show?",
      back: "Every gate green: wholesale, regulatory, connectivity, and operational runbooks. Each gate has an owner and an attached artifact.",
    },
  ],
};

const AUDIO_SCRIPT = {
  title: "Dot BrandVNO — Audio Onboarding Overview",
  durationEstimateSeconds: 210,
  voice: "Kore",
  script: `Welcome to Dot BrandVNO. In the next three minutes, you'll get the partner-onboarding tour our Customer Success team gives every new launch.

Dot BrandVNO is a single API for branded mobile service. It replaces the traditional MVNO stack — wholesale contracts, provisioning systems, billing integrations, support tooling — with a clean REST surface that your engineers can integrate against in days, not quarters. The thesis is simple: run telecom like software.

Here's what that looks like in practice. To onboard a real end user and activate a real line, you make three calls. POST slash users to create the end user. POST slash lines to activate a line for that user. GET slash lines slash id to confirm provisioning. Each POST accepts an idempotency key, so retries on network errors are safe. Each call uses the same shape in sandbox and production — when you're ready to go live, you swap the base URL and the credentials, and your code keeps working.

Once a line is live, the subscriber lifecycle is fully API-driven. Create, activate, suspend, reactivate, cancel — every state change emits a webhook event signed with HMAC SHA-256. Two rules to live by here: verify every signature, and make every handler idempotent on the event ID. Webhooks are at-least-once, and the partners who skip these two rules are the ones who file day-two incident tickets.

eSIM and number portability are first-class. eSIM activation returns a QR and an SM-DP+ activation code in one call. Port-ins use explicit failure codes — ACCOUNT_MISMATCH, ZIP_MISMATCH, NAME_MISMATCH, NUMBER_NOT_PORTABLE, CARRIER_REJECTED — so your UX can recover gracefully without a support call.

Security: every request runs over TLS 1.2 or higher. Credentials are scoped per brand and per environment. Store them in your secret manager, never in a repo, and rotate quarterly.

Going live is a checklist, not a leap. The Launch Checks tab in the Developer Portal tracks every gate — wholesale, regulatory, connectivity, runbooks — and your CSM signs off when they're all green. After launch, you have three escalation paths: your CSM for product and roadmap, the SLA email for service-impacting incidents, and the 24/7 NOC for live outages.

That's the tour. The Developer Portal Guide tab walks through every section in detail, and your CSM is your partner from sandbox through go-live and beyond. Welcome aboard.`,
};

const VIDEO_SCRIPT = {
  title: "Dot BrandVNO — Video Onboarding Overview",
  aspectRatio: "16:9",
  durationEstimateSeconds: 240,
  shotList: [
    {
      shot: 1,
      visual: "Animated wordmark: 'Dot BrandVNO' resolves on a dark gradient. Subtle network-grid motion in the background.",
      onScreenText: "Dot BrandVNO — Partner Onboarding",
      voiceover: "Welcome to Dot BrandVNO. This is the partner onboarding tour our Customer Success team gives every new launch.",
    },
    {
      shot: 2,
      visual: "Split screen: legacy MVNO stack (boxes labelled wholesale, provisioning, billing, support) collapses into one API rectangle on the right.",
      onScreenText: "Run telecom like software.",
      voiceover: "BrandVNO replaces the traditional MVNO stack with a single REST API. Subscribers, eSIM, numbers, billing, webhooks — one surface.",
    },
    {
      shot: 3,
      visual: "Code editor mock showing three highlighted curl commands: POST /users, POST /lines, GET /lines/{id}.",
      onScreenText: "Three calls. One live line.",
      voiceover: "Three calls take you from zero to a live line. Create the user. Activate the line. Confirm provisioning. Every POST is idempotent.",
    },
    {
      shot: 4,
      visual: "Lifecycle pill-row: Create → Activate → Suspend → Reactivate → Cancel. Each pill emits a small webhook icon.",
      onScreenText: "Lifecycle is API-driven.",
      voiceover: "Every state change emits a signed webhook. Two rules: verify the signature, make every handler idempotent on the event ID.",
    },
    {
      shot: 5,
      visual: "Phone mockup showing an eSIM QR, with port-in failure codes listed in a sidebar.",
      onScreenText: "eSIM and porting, first-class.",
      voiceover: "eSIM activation returns a QR and SM-DP+ code in one call. Port-ins use explicit failure codes so your UX can recover without a support ticket.",
    },
    {
      shot: 6,
      visual: "Lock icon with TLS 1.2+ badge, four credential cards labelled dev, staging, sandbox, production.",
      onScreenText: "Per-brand, per-environment credentials.",
      voiceover: "Every request is TLS 1.2 or higher. Credentials are scoped per brand and per environment. Store them in your secret manager and rotate quarterly.",
    },
    {
      shot: 7,
      visual: "Launch Checks tab UI mock with four green check marks: Wholesale, Regulatory, Connectivity, Runbooks.",
      onScreenText: "Launch is a checklist.",
      voiceover: "Going live is a checklist, not a leap. Every gate has an owner and an artifact. Your CSM signs off when they're all green.",
    },
    {
      shot: 8,
      visual: "Three contact cards: 'CSM', 'SLA Email', 'NOC 24/7'.",
      onScreenText: "Three paths. One team.",
      voiceover: "After launch you have three escalation paths: CSM for product, SLA email for incidents, and the 24/7 NOC for live outages.",
    },
    {
      shot: 9,
      visual: "Closing card: Dot wordmark + 'Welcome aboard.'",
      onScreenText: "Welcome aboard.",
      voiceover: "Open the Developer Portal Guide for the full walkthrough. Your CSM is your partner from sandbox through go-live. Welcome aboard.",
    },
  ],
};

const VIDEO_SCRIPT_60S = {
  title: "Dot BrandVNO — 60-Second Walkthrough",
  aspectRatio: "16:9",
  durationEstimateSeconds: 60,
  shotList: [
    {
      shot: 1,
      visual: "Animated wordmark 'Dot BrandVNO' resolves on a dark gradient with a subtle network-grid motion. A small badge in the corner reads '60-second tour'.",
      onScreenText: "Dot BrandVNO — 60-Second Tour",
      voiceover: "Dot BrandVNO is a single API for branded mobile service — subscribers, eSIM, numbers, and billing on one REST surface.",
    },
    {
      shot: 2,
      visual: "Code editor mock highlighting three curl commands stacked vertically: POST /users, POST /lines, GET /lines/{id}.",
      onScreenText: "Three calls. One live line.",
      voiceover: "Three calls take you from zero to a live line: create the user, activate the line, confirm provisioning. Every POST is idempotent.",
    },
    {
      shot: 3,
      visual: "Phone mockup showing an eSIM QR code on the left and a short list of port-in failure codes on the right.",
      onScreenText: "eSIM and porting, first-class.",
      voiceover: "eSIM activation returns a QR and SM-DP+ code in one call. Port-ins use explicit failure codes so your UX recovers without a support ticket.",
    },
    {
      shot: 4,
      visual: "Lock icon with TLS 1.2+ badge and four credential cards labelled dev, staging, sandbox, production.",
      onScreenText: "Secure by default.",
      voiceover: "Every request is TLS 1.2 or higher. Credentials are scoped per brand and per environment — store them in your secret manager and rotate quarterly.",
    },
    {
      shot: 5,
      visual: "Launch Checks tab UI mock with four green check marks: Wholesale, Regulatory, Connectivity, Runbooks.",
      onScreenText: "Launch is a checklist.",
      voiceover: "Going live is a checklist, not a leap. Every gate has an owner and an artifact, and your CSM signs off when they're all green.",
    },
    {
      shot: 6,
      visual: "Closing card with the Dot wordmark and a CTA pill that reads 'Open the Developer Portal Guide'.",
      onScreenText: "Next: Developer Portal Guide.",
      voiceover: "Ready for the full tour? Open the Developer Portal Guide, or watch the long-form overview. Welcome aboard.",
    },
  ],
};

const SEED_ASSETS: SeedAssetSpec[] = [
  {
    seedKey: `${SEED_KEY}-presentation`,
    title: "Welcome to Dot BrandVNO — Partner Onboarding Deck",
    description: `${SEED_TAG}: 10-slide CSM walkthrough covering the BrandVNO thesis, the three-call quickstart, lifecycle, eSIM and porting, security, launch readiness, and the support model.`,
    mediaType: "presentation",
    provider: "developer-onboarding-seed",
    prompt: "Author a 10-slide partner onboarding deck for Dot BrandVNO covering value prop, three-call quickstart, subscriber lifecycle, eSIM and porting, webhooks, security model, launch gates, support model, and next steps.",
    fileName: "presentation.json",
    mimeType: "application/json",
    content: SLIDE_DECK,
    generationParams: { slideCount: SLIDE_DECK.slides.length },
  },
  {
    seedKey: `${SEED_KEY}-flashcards`,
    title: "Dot BrandVNO — Partner Onboarding Flashcards",
    description: `${SEED_TAG}: 12-card quiz set covering auth, line activation, idempotency, eSIM, port-in failure codes, webhooks, environments, escalation paths, OpenAPI location, and launch readiness.`,
    mediaType: "flashcards",
    provider: "developer-onboarding-seed",
    prompt: "Author 12 flashcards quizzing partners on Dot BrandVNO core concepts: auth, line activation, idempotency, eSIM, port-in failure codes, webhook events, environments, SLA tiers, NOC, OpenAPI location, audit cadence, and launch readiness.",
    fileName: "flashcards.json",
    mimeType: "application/json",
    content: FLASHCARDS,
    generationParams: { cardCount: FLASHCARDS.cards.length },
  },
  {
    seedKey: `${SEED_KEY}-audio`,
    title: "Dot BrandVNO — Audio Onboarding Overview",
    description: `${SEED_TAG}: ~3-minute narrated walkthrough of the Dot BrandVNO partner onboarding overview.`,
    mediaType: "audio",
    provider: "developer-onboarding-seed",
    prompt: "Narrate a 3-minute partner onboarding overview of Dot BrandVNO covering the API thesis, three-call quickstart, lifecycle, webhooks, eSIM and porting, security, launch gates, and the support model.",
    fileName: null,
    mimeType: null,
    content: null,
    generationParams: {
      voiceName: "Kore",
      script: AUDIO_SCRIPT.script,
      scriptDocument: AUDIO_SCRIPT,
    },
    thumbnail: null,
  },
  {
    seedKey: `${SEED_KEY}-video`,
    title: "Dot BrandVNO — Video Onboarding Overview",
    description: `${SEED_TAG}: 9-shot narrated overview video walking partners through the BrandVNO API thesis, quickstart, lifecycle, eSIM, porting, security, launch gates, and support model.`,
    mediaType: "video",
    provider: "developer-onboarding-seed",
    prompt: "Produce a ~4-minute partner onboarding overview video for Dot BrandVNO with a clean motion-graphics style, narrated voiceover, and on-screen titles for each shot.",
    fileName: null,
    mimeType: null,
    content: null,
    generationParams: {
      aspectRatio: "16:9",
      script: VIDEO_SCRIPT.shotList.map((s) => `Shot ${s.shot}: ${s.voiceover}`).join("\n\n"),
      shotList: VIDEO_SCRIPT.shotList,
      scriptDocument: VIDEO_SCRIPT,
    },
    thumbnail: null,
  },
  {
    seedKey: `${SEED_KEY}-video-60s`,
    title: "Dot BrandVNO — 60-Second Walkthrough",
    description: `${SEED_TAG}: short-form 6-shot, ~60-second walkthrough covering what BrandVNO is, the three-call quickstart, eSIM and porting, security, launch readiness, and where to go next. Watch this before committing to the long-form overview.`,
    mediaType: "video",
    provider: "developer-onboarding-seed",
    prompt: "Produce a ~60-second partner walkthrough video for Dot BrandVNO with a clean motion-graphics style, narrated voiceover, and on-screen titles for each shot. Hit: what BrandVNO is, the three-call quickstart, eSIM/porting, security, launch readiness, and a pointer to the long-form overview.",
    fileName: null,
    mimeType: null,
    content: null,
    generationParams: {
      aspectRatio: "16:9",
      durationEstimateSeconds: VIDEO_SCRIPT_60S.durationEstimateSeconds,
      script: VIDEO_SCRIPT_60S.shotList.map((s) => `Shot ${s.shot}: ${s.voiceover}`).join("\n\n"),
      shotList: VIDEO_SCRIPT_60S.shotList,
      scriptDocument: VIDEO_SCRIPT_60S,
    },
    thumbnail: null,
  },
];

async function findSeededKeys(): Promise<Set<string>> {
  try {
    const result = await db.execute(
      sql`SELECT (generation_params->>'seedKey') AS seed_key FROM media_assets WHERE (generation_params->>'seedKey') LIKE ${`${SEED_KEY}-%`}`,
    );
    const rawRows: unknown = Array.isArray(result)
      ? result
      : (result as { rows?: unknown }).rows;
    const rows: unknown[] = Array.isArray(rawRows) ? rawRows : [];
    const seedKeys = rows
      .map((r) => (r as { seed_key?: unknown }).seed_key)
      .filter((k): k is string => typeof k === "string");
    return new Set(seedKeys);
  } catch (err) {
    console.error("[developer-onboarding-seed] failed to read existing seed markers:", err);
    return new Set();
  }
}

function aiGatewayConfigured(mediaType: "audio" | "video"): boolean {
  const openaiOk = !!process.env.AI_INTEGRATIONS_OPENAI_API_KEY && !!process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;
  const geminiOk = !!process.env.AI_INTEGRATIONS_GEMINI_API_KEY && !!process.env.AI_INTEGRATIONS_GEMINI_BASE_URL;
  if (mediaType === "audio") return openaiOk;
  return openaiOk && geminiOk;
}

async function rehydrateSeededJsonAssetsAsync(): Promise<void> {
  // Re-write the JSON content of seeded flashcards/presentation assets if
  // the on-disk file (and its DB blob) was lost. This protects against
  // ephemeral-filesystem resets in deploy targets.
  try {
    const result: any = await db.execute(sql`
      SELECT id, storage_key, generation_params
      FROM media_assets
      WHERE (generation_params->>'seedKey') LIKE ${`${SEED_KEY}-%`}
        AND media_type IN ('flashcards', 'presentation')
    `);
    const rawRows: unknown = Array.isArray(result) ? result : (result?.rows ?? []);
    const rows: any[] = Array.isArray(rawRows) ? rawRows : [];

    for (const row of rows) {
      const id = row.id as string;
      const storageKey = row.storage_key as string | null;
      if (!storageKey) continue;
      const seedKey = (row.generation_params as Record<string, any> | null)?.seedKey as string | undefined;
      if (!seedKey) continue;
      if (await assetFileAvailable(storageKey)) continue;

      const spec = SEED_ASSETS.find((s) => s.seedKey === seedKey);
      if (!spec || !spec.fileName || !spec.content) continue;

      try {
        const buffer = Buffer.from(JSON.stringify(spec.content, null, 2), "utf-8");
        // Re-write to the existing storageKey filename so the row stays valid.
        const filename = storageKey.split("/").pop() || spec.fileName;
        await writeAssetFileAsync(id, filename, buffer);
        console.log(`[developer-onboarding-seed] rehydrated JSON asset ${id} (${spec.mediaType})`);
      } catch (err) {
        console.error(`[developer-onboarding-seed] failed to rehydrate ${id}:`, err);
      }
    }
  } catch (err) {
    console.error("[developer-onboarding-seed] JSON rehydration pass failed:", err);
  }
}

async function renderSeededAudioVideoAsync(): Promise<void> {
  try {
    // Pick up any seeded audio/video whose backing file is missing. This
    // covers freshly-inserted (no storage_key), previously-failed renders,
    // and rows that were "ready" on a prior deploy but whose file was lost
    // when the ephemeral filesystem was reset (we also treat these as
    // pending if neither disk nor the DB blob has the bytes).
    //
    // We use db.execute(sql`...`) here because the drizzle .select().where(sql``)
    // path crashes on neon-http for queries that touch JSON paths in this DB.
    const result: any = await db.execute(sql`
      SELECT id, media_type, prompt, generation_params, storage_key, status
      FROM media_assets
      WHERE (generation_params->>'seedKey') LIKE ${`${SEED_KEY}-%`}
        AND media_type IN ('audio', 'video')
    `);
    const rawRows: unknown = Array.isArray(result) ? result : (result?.rows ?? []);
    const allRows: any[] = Array.isArray(rawRows) ? rawRows : [];

    const pending: Array<{
      id: string;
      mediaType: "audio" | "video";
      prompt: string;
      generationParams: Record<string, any>;
    }> = [];

    for (const row of allRows) {
      const id = row.id as string;
      const mediaType = row.media_type as "audio" | "video";
      const storageKey = row.storage_key as string | null;
      const status = row.status as string | null;
      // Skip rows that already have a usable file (on disk or in the DB blob).
      if (storageKey && (await assetFileAvailable(storageKey))) {
        // Repair: an asset can end up stuck in 'generating' if a previous
        // render pass marked it 'generating' and was then interrupted before
        // the success update fired. The bytes are present, so flip it back
        // to 'ready' so the UI doesn't show a perpetual spinner.
        if (status === "generating") {
          try {
            await db
              .update(mediaAssets)
              .set({ status: "ready", errorMessage: null })
              .where(eq(mediaAssets.id, id));
            console.log(
              `[developer-onboarding-seed] repaired stuck-generating ${mediaType} asset ${id}`,
            );
          } catch (err) {
            console.error(
              `[developer-onboarding-seed] failed to repair status for ${id}:`,
              err,
            );
          }
        }
        continue;
      }
      const generationParams = (row.generation_params as Record<string, any>) || {};
      pending.push({
        id,
        mediaType,
        prompt: (row.prompt as string | null) || "",
        generationParams,
      });
    }

    for (const asset of pending) {
      const mediaType = asset.mediaType;
      if (!aiGatewayConfigured(mediaType)) {
        console.log(
          `[developer-onboarding-seed] skipping ${asset.id} (${mediaType}): AI gateway not configured`,
        );
        continue;
      }
      const params = (asset.generationParams as Record<string, any>) || {};
      const hasInput = mediaType === "audio"
        ? typeof params.script === "string" && params.script.trim().length > 0
        : Array.isArray(params.shotList) && params.shotList.length > 0;
      if (!hasInput) continue;

      try {
        // Mark as generating before kicking off the work so the admin UI
        // shows the right state and so a parallel render pass on the same
        // boot wouldn't pick the row up again (we re-claim it here even if
        // the row was already 'generating' from the seed insert).
        await db.update(mediaAssets)
          .set({ status: "generating", errorMessage: null })
          .where(eq(mediaAssets.id, asset.id));

        const generator = mediaType === "audio" ? generateAudio : generateVideo;
        const result = await generator(asset.id, {
          prompt: asset.prompt || "",
          ...params,
        } as any);

        await db.update(mediaAssets)
          .set({
            status: "ready",
            provider: result.provider,
            storageKey: result.storageKey,
            mimeType: result.mimeType,
            thumbnailKey: result.thumbnailKey ?? null,
            durationSeconds: result.durationSeconds ?? null,
            sizeBytes: result.sizeBytes ?? null,
            errorMessage: null,
          })
          .where(eq(mediaAssets.id, asset.id));

        console.log(`[developer-onboarding-seed] rendered ${mediaType} asset ${asset.id}`);
      } catch (err: any) {
        console.error(
          `[developer-onboarding-seed] generation failed for ${asset.id} (${mediaType}):`,
          err?.message || err,
        );
        await db.update(mediaAssets)
          .set({ status: "failed", errorMessage: err?.message || "Generation failed" })
          .where(eq(mediaAssets.id, asset.id));
      }
    }
  } catch (err) {
    console.error("[developer-onboarding-seed] render pass failed:", err);
  }
}

export async function seedDeveloperOnboardingMedia(): Promise<void> {
  let existing: Set<string>;
  try {
    existing = await findSeededKeys();
  } catch (err) {
    console.error("[developer-onboarding-seed] lookup failed, skipping:", err);
    return;
  }

  let inserted = 0;
  let skipped = 0;
  for (const spec of SEED_ASSETS) {
    if (existing.has(spec.seedKey)) {
      skipped += 1;
      continue;
    }
    try {
      const generationParams = { ...spec.generationParams, seedKey: spec.seedKey };
      const newId = randomUUID();
      let storageKey: string | null = null;
      let sizeBytes: number | null = null;
      let thumbnailKey: string | null = null;

      if (spec.fileName && spec.content) {
        const buffer = Buffer.from(JSON.stringify(spec.content, null, 2), "utf-8");
        storageKey = await writeAssetFileAsync(newId, spec.fileName, buffer);
        sizeBytes = buffer.length;
      }

      if (spec.thumbnail) {
        const thumbBuffer = Buffer.from(spec.thumbnail.content, "utf-8");
        thumbnailKey = await writeAssetFileAsync(newId, spec.thumbnail.fileName, thumbBuffer);
      }

      // Audio and video assets that don't have a pre-baked file are seeded
      // as "generating" so the post-seed render pass picks them up.
      const needsRender = !storageKey && (spec.mediaType === "audio" || spec.mediaType === "video");

      const values: MediaAssetInsert = {
        id: newId,
        title: spec.title,
        description: spec.description,
        prompt: spec.prompt,
        mediaType: spec.mediaType,
        provider: spec.provider,
        status: needsRender ? "generating" : "ready",
        generationParams,
        isPublished: true,
        publishedAt: new Date(),
      };
      if (storageKey) values.storageKey = storageKey;
      if (spec.mimeType) values.mimeType = spec.mimeType;
      if (thumbnailKey) values.thumbnailKey = thumbnailKey;
      if (sizeBytes != null) values.sizeBytes = sizeBytes;

      await db.insert(mediaAssets).values(values);

      inserted += 1;
    } catch (err) {
      console.error(`[developer-onboarding-seed] failed to insert ${spec.seedKey}:`, err);
    }
  }

  console.log(
    `[developer-onboarding-seed] seeded ${inserted} new asset(s), skipped ${skipped} existing.`,
  );

  // Kick off the render pass in the background so server startup isn't blocked.
  // This handles freshly-inserted audio/video as well as anything left in
  // a "no storageKey" state from a previous interrupted boot.
  void renderSeededAudioVideoAsync();

  // Rehydrate flashcards/presentation JSON files lost to ephemeral storage.
  void rehydrateSeededJsonAssetsAsync();

  // Backfill media_blobs for any seeded asset whose disk file exists but
  // whose DB blob is missing (e.g. older rows created before the blob
  // table existed). This is what lets a fresh deploy with an empty
  // filesystem still serve the bytes.
  void backfillSeededBlobsAsync();
}

async function backfillSeededBlobsAsync(): Promise<void> {
  try {
    const result: any = await db.execute(sql`
      SELECT id, storage_key, thumbnail_key
      FROM media_assets
      WHERE (generation_params->>'seedKey') LIKE ${`${SEED_KEY}-%`}
    `);
    const rawRows: unknown = Array.isArray(result) ? result : (result?.rows ?? []);
    const rows: any[] = Array.isArray(rawRows) ? rawRows : [];
    let backfilled = 0;
    for (const row of rows) {
      const storageKey = row.storage_key as string | null;
      const thumbnailKey = row.thumbnail_key as string | null;
      if (await backfillBlobIfMissing(storageKey)) backfilled += 1;
      if (await backfillBlobIfMissing(thumbnailKey)) backfilled += 1;
    }
    if (backfilled > 0) {
      console.log(`[developer-onboarding-seed] backfilled ${backfilled} blob(s) into media_blobs`);
    }
  } catch (err) {
    console.error("[developer-onboarding-seed] blob backfill failed:", err);
  }
}
