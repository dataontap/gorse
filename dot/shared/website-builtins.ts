import type { WebsiteDraft, WebsiteInventoryEntry, WebsiteRecord } from "./public-website";

// `optional` marks fields added after homepage revisions were already saved;
// older revisions without them stay valid and render the default value.
export type WebsiteField = { key: string; label: string; value: string; kind?: "url"; optional?: boolean };
const field = (key: string, label: string, value: string, kind?: "url"): WebsiteField => ({ key, label, value, kind });
const optionalField = (f: WebsiteField): WebsiteField => ({ ...f, optional: true });
export const websiteLandingFields: Record<string, WebsiteField[]> = {
  home: [
    optionalField(field("headerTagline", "Site-wide header tagline · beside the OXIO logo", "PRIVATE NETWORK DEMO")),
    field("kicker", "Hero introduction", "The OXIO knowledge network"),
    field("accentTitle", "Hero highlighted heading", "An open place\nto start."),
    field("primaryLabel", "Primary button label", "Start building"), field("primaryUrl", "Primary button destination", "/website/developers/quickstart", "url"),
    field("secondaryLabel", "Secondary button label", "Explore our thinking"), field("secondaryUrl", "Secondary button destination", "/website/articles", "url"),
    field("orbitLabel", "Illustration caption", "MANY POSSIBILITIES.\nONE CONNECTED WORLD."),
    field("stripOne", "First strapline", "Telecom, made understandable"), field("stripTwo", "Second strapline", "Ideas into integrations"), field("stripThree", "Third strapline", "Knowledge without barriers"),
    field("pathsKicker", "Pathways introduction", "Find your way in"), field("pathsTitle", "Pathways heading", "Curious minds.\nDifferent starting points."),
    field("pathsSummary", "Pathways description", "Whether you're exploring telecom or writing your first integration, you're in the right place."),
    field("builderKicker", "Builder label", "01 / FOR BUILDERS"), field("builderTitle", "Builder heading", "From first idea\nto first API call."),
    field("builderSummary", "Builder description", "Get oriented with platform concepts, integration guides and a clear path to launch."),
    field("builderLabel", "Builder link label", "Enter developer resources →"), field("builderUrl", "Builder destination", "/website/developers", "url"),
    field("supportKicker", "Support label", "02 / FOR EVERYONE"), field("supportTitle", "Support heading", "A clearer answer.\nA better next step."),
    field("supportSummary", "Support description", "Make sense of connectivity with approachable explanations and reviewed support guides."),
    field("supportLabel", "Support link label", "Find your answer →"), field("supportUrl", "Support destination", "/website/support", "url"),
    field("articlesKicker", "Articles introduction", "From the knowledge network"), field("articlesTitle", "Articles heading", "A fresh perspective."),
    field("articlesLabel", "Articles link label", "All articles"), field("articlesUrl", "Articles destination", "/website/articles", "url"),
    optionalField(field("articlesEmptyTitle", "Articles box heading · shown until an article is published", "A little room for what’s next.")),
    optionalField(field("articlesEmptySummary", "Articles box description · shown until an article is published", "New perspectives are on their way. Only reviewed, published content appears here.")),
    optionalField(field("articlesEmptyLabel", "Articles box button label", "Explore the developer guide")),
    optionalField(field("articlesEmptyUrl", "Articles box button destination", "/website/developers/quickstart", "url")),
    field("boundaryKicker", "Public information introduction", "An open window. A clear boundary."),
    field("boundaryTitle", "Public information heading", "Shared knowledge.\nProtected operations."),
    field("boundarySubtitle", "Review heading", "Public by review.\nNot by accident."),
    field("boundarySummary", "Public information description", "This is OXIO's public knowledge space. Published resources are reviewed separately from private account, network and operational systems."),
    field("boundaryLabel", "Platform link label", "Understand the platform →"), field("boundaryUrl", "Platform destination", "/website/developers/about", "url"),
    field("ctaTitle", "Closing heading", "Your next idea starts here."), field("ctaSummary", "Closing description", "Take the first step. The developer guide will meet you there."),
    field("ctaLabel", "Closing button label", "Open the quickstart"), field("ctaUrl", "Closing destination", "/website/developers/quickstart", "url"),
    optionalField(field("footerText", "Site-wide footer · left text", "OXIO · A world more connected.")),
    optionalField(field("footerLinkOneLabel", "Site-wide footer · first link label", "About the platform")),
    optionalField(field("footerLinkOneUrl", "Site-wide footer · first link destination", "/website/developers/about", "url")),
    optionalField(field("footerLinkTwoLabel", "Site-wide footer · second link label", "Support")),
    optionalField(field("footerLinkTwoUrl", "Site-wide footer · second link destination", "/website/support", "url")),
    optionalField(field("footerNote", "Site-wide footer · right text", "Public knowledge. Reviewed.")),
  ],
  knowledge: [
    field("kicker", "Introduction", "The OXIO fieldnotes"), field("searchLabel", "Search label", "Explore the knowledge network"),
    field("searchPlaceholder", "Search placeholder", "Search titles and summaries…"),
  ],
  support: [
    field("kicker", "Introduction", "Here to help"), field("searchLabel", "Search label", "Find an answer"),
    field("searchPlaceholder", "Search placeholder", "Search titles and summaries…"),
    field("ctaTitle", "Private support heading", "Something account-specific?"), field("ctaSummary", "Private support description", "Your personal details belong in a private conversation."),
    field("ctaLabel", "Private support button label", "Get private support"),
  ],
};
export const landingDefaults: Record<string, Pick<WebsiteDraft, "title" | "summary" | "content" | "slug" | "placement">> = {
  home: { slug: "website-home", placement: "home", title: "A world more\nconnected.", summary: "Understand the network. Explore the possibilities. Find the knowledge to build what comes next.", content: "" },
  knowledge: { slug: "website-knowledge", placement: "article", title: "Ideas that\nconnect the dots.", summary: "Perspectives, explanations and practical knowledge from the connected world.", content: "" },
  support: { slug: "website-support", placement: "support", title: "A clearer path.\nA little guidance.", summary: "Practical knowledge, reviewed for everyone. For account-specific help, sign in to your private workspace.", content: "" },
};
export function websiteLandingDraft(key: string): WebsiteDraft {
  return { ...landingDefaults[key], assetIds: [], links: [], downloadText: "", pageFields: Object.fromEntries(websiteLandingFields[key].map(f => [f.key, f.value])) };
}
export function websitePublicPath(page: { slug: string; placement: string; section?: string; builtinKey?: string }) {
  if (page.builtinKey === "home") return "/website";
  if (page.builtinKey === "knowledge") return "/website/articles";
  if (page.builtinKey === "support") return "/website/support";
  if (page.placement === "developer" && page.section) return `/website/developers/${page.section}`;
  return `/website/articles/${page.slug}`;
}
export function websiteRecordPath(record: WebsiteRecord) {
  if (record.livePath) return record.livePath;
  return websitePublicPath({ ...record.draft, slug: record.liveSlug || record.draft.slug, builtinKey: record.builtinKey });
}
export function websiteInventoryRecord(record: WebsiteRecord): WebsiteInventoryEntry {
  return { key: record.builtinKey || record.id, title: record.draft.title, builtinKey: record.builtinKey, publicPath: websiteRecordPath(record), record };
}
