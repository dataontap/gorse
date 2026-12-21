import { storage } from "./storage";

// Insert-if-missing seed for the ROAM Web design skill.
export const ROAM_SKILL_NAME = "Roam Web Design System";
export const ROAM_SKILL_URL = "https://gitlab.com/roam-web/roam-web.gitlab.io.git";
export const ROAM_SKILL_PREVIEW_URL = "https://roam-web.gitlab.io/";
export const ROAM_SKILL_DESCRIPTION = `Governs the OXION brand theme (palette, Figtree typography, 8 px radius) and the Media & Content Studio brand finish (voice, capitalization, locale). Live preview: ${ROAM_SKILL_PREVIEW_URL}`;

// Pinned ahead of Owner-added skills.
export const ROAM_SKILL_SORT_ORDER = -1000;

export async function seedRoamWebDesignSkill(): Promise<void> {
  try {
    const all = await storage.getGitInstructions();
    const existing = all.find((i) => i.name === ROAM_SKILL_NAME);
    if (existing) {
      console.log(`[roam-skill-seed] '${ROAM_SKILL_NAME}' already registered, skipping`);
      return;
    }
    await storage.createGitInstruction({
      name: ROAM_SKILL_NAME,
      url: ROAM_SKILL_URL,
      description: ROAM_SKILL_DESCRIPTION,
      sortOrder: ROAM_SKILL_SORT_ORDER,
    });
    console.log(`[roam-skill-seed] inserted '${ROAM_SKILL_NAME}'`);
  } catch (err) {
    console.error("[roam-skill-seed] failed to seed Roam Web Design System:", err);
  }
}
