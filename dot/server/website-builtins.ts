import { websiteLandingDraft, websiteInventoryRecord } from "@shared/website-builtins";
import { websiteSections, type WebsiteDraft, type WebsiteRecord } from "@shared/public-website";
import { publicDeveloperSections } from "./website-developer-content";

export const websiteBuiltins = [
  ...["home", "knowledge", "support"].map(key => ({
    key, title: key === "home" ? "Homepage" : key === "knowledge" ? "Knowledge" : "Support",
    publicPath: key === "home" ? "/website" : key === "knowledge" ? "/website/articles" : "/website/support",
    draft: websiteLandingDraft(key),
  })),
  ...publicDeveloperSections.map(section => ({
    key: `developer-${section.slug}`, title: section.title, publicPath: `/website/developers/${section.slug}`,
    draft: {
      slug: `developer-${section.slug}`, title: section.title, summary: section.summary,
      content: section.content, placement: "developer", section: section.slug as typeof websiteSections[number],
      assetIds: [], links: [], downloadText: "",
    } as WebsiteDraft,
  })),
];
export function getWebsiteBuiltin(key: string) {
  return websiteBuiltins.find(item => item.key === key);
}
// Prefer the exact stable binding. Legacy overrides are adopted in place rather
// than copied, preserving source restrictions, approved revisions and audit.
export function builtinRecord(key: string, records: WebsiteRecord[]) {
  const bound = records.find(record => record.builtinKey === key);
  if (bound) return bound;
  const definition = getWebsiteBuiltin(key);
  if (definition?.draft.placement !== "developer") return undefined;
  const candidates = records.filter(record => !record.builtinKey && record.draft.placement === "developer" &&
    record.draft.section === definition.draft.section &&
    (record.liveRevision === null || record.livePath === definition.publicPath));
  return candidates.find(record => record.liveRevision !== null) || candidates[0];
}
export function websiteInventory(records: WebsiteRecord[]) {
  const used = new Set<string>();
  const entries = websiteBuiltins.map(definition => {
    const record = builtinRecord(definition.key, records);
    if (record) used.add(record.id);
    return {
      key: definition.key, title: record?.draft.title || definition.title,
      builtinKey: definition.key, publicPath: definition.publicPath,
      ...(record ? { record: { ...record, builtinKey: definition.key } } : {}),
    };
  });
  return [...entries, ...records.filter(record => !used.has(record.id)).map(websiteInventoryRecord)];
}
