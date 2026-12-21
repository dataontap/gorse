import { storage } from "./storage";
import { ROAM_SKILL_NAME, ROAM_SKILL_URL, ROAM_SKILL_PREVIEW_URL } from "./roam-skill-seed";
import { mediaGenerators } from "./ai-media";

// Fallback ROAM brand finish (used when the registered instruction is missing).
export const ROAM_BRAND_FINISH_PAYLOAD = {
  source: "fallback" as "fallback" | "instruction",
  skill: {
    name: ROAM_SKILL_NAME,
    url: ROAM_SKILL_URL,
    previewUrl: ROAM_SKILL_PREVIEW_URL,
    description:
      "Governs the OXION brand theme + Media & Content Studio brand finish.",
    registered: false,
    instructionId: null as string | null,
  },
  palette: [
    { name: "Primary", hex: "#2e92f8" },
    { name: "Text", hex: "#02002e" },
    { name: "Background", hex: "#f7f7f9" },
    { name: "Success", hex: "#03c574" },
    { name: "Warning", hex: "#f1b538" },
    { name: "Error", hex: "#e5295d" },
    { name: "Info", hex: "#a36ef7" },
  ],
  typography: {
    fontFamily: "Figtree",
    note: "Figtree for any rendered text in images, slide decks, and video frames.",
  },
  radius: {
    px: 8,
    note: "8 px on buttons, cards, badges, and other UI-style elements.",
  },
  voice: {
    summary: "Clear, Helpful, Professional",
    note: "Plain language; no telecom jargon without a gloss. CTAs are 1–3 words.",
  },
  localeCapitalization: {
    enUS: "Title Case for titles and CTAs; sentence case for body and bullets.",
    esMX: "Sentence case throughout; address the reader formally as 'usted'.",
  },
  coverage: [] as RoamCoverageRow[],
};

export interface RoamCoverageRow {
  key: "oxion-tokens" | "image" | "presentation" | "flashcards" | "audio" | "video";
  wired: boolean;
  registered: boolean;
  applied: boolean;
}

export type RoamBrandFinish = typeof ROAM_BRAND_FINISH_PAYLOAD;

// Runtime per-consumer probe.
function probeCoverage(skillRegistered: boolean): RoamCoverageRow[] {
  const generatorWired = (k: keyof typeof mediaGenerators) =>
    typeof mediaGenerators[k] === "function";
  const rows: Array<Omit<RoamCoverageRow, "registered" | "applied">> = [
    { key: "oxion-tokens", wired: true },
    { key: "image", wired: generatorWired("image") },
    { key: "presentation", wired: generatorWired("presentation") },
    { key: "flashcards", wired: generatorWired("flashcards") },
    { key: "audio", wired: generatorWired("audio") },
    { key: "video", wired: generatorWired("video") },
  ];
  return rows.map((r) => ({
    ...r,
    registered: skillRegistered,
    applied: r.wired && skillRegistered,
  }));
}

export async function getRoamBrandFinish(): Promise<RoamBrandFinish> {
  try {
    const all = await storage.getGitInstructions();
    const match = all.find((i) => i.name === ROAM_SKILL_NAME);
    if (match) {
      return {
        ...ROAM_BRAND_FINISH_PAYLOAD,
        source: "instruction",
        skill: {
          name: match.name,
          url: match.url ?? ROAM_SKILL_PREVIEW_URL,
          previewUrl: ROAM_SKILL_PREVIEW_URL,
          description: match.description || ROAM_BRAND_FINISH_PAYLOAD.skill.description,
          registered: true,
          instructionId: match.id,
        },
        coverage: probeCoverage(true),
      };
    }
  } catch (err) {
    console.warn("[roam-brand-finish] DB lookup failed, using fallback:", err);
  }
  return { ...ROAM_BRAND_FINISH_PAYLOAD, coverage: probeCoverage(false) };
}
