import { useQuery } from "@tanstack/react-query";
import { useState, useRef, useEffect, type ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { ArrowLeft, Search, BookOpen, ChevronRight, Smartphone, Users, TrendingUp, Send, HelpCircle, ExternalLink, ArrowRight, Sparkles, Image as ImageIcon, Eye, ShieldAlert, Loader2, AlertTriangle, Check, XCircle, PlayCircle, Link2, Clapperboard, RefreshCw, FilePenLine } from "lucide-react";
import { Link, useLocation } from "wouter";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";

interface HelpArticle {
  id: string;
  slug: string;
  category: string;
  categorySlug: string;
  categoryIcon: string;
  title: { en: string; es: string };
  summary: { en: string; es: string };
  content: { en: string; es: string };
  status: string;
  order: number;
  sourceUrl: { en: string; es: string };
  updatedAt: string;
  createdAt: string;
  // Task #768: present on walkthrough-generated articles only
  walkthrough?: boolean;
  featureArea?: string | null;
  routes?: string[];
  videoAssetId?: string | null;
  tryItPath?: string | null;
  cmsArticleId?: string | null;
  scenarioId?: string;
  audience?: string;
  lifecycle?: string;
  freshness?: "fresh" | "stale" | "uncaptured";
  captureAgeDays?: number | null;
  isActive?: boolean;
  runStatus?: string | null;
  runVersion?: number | null;
  superseded?: boolean;
  screenshotAssetIds?: string[];
  steps?: Array<{
    label: string;
    caption: string;
    path: string;
    screenshotAssetId: string | null;
    launchAuthorized: boolean;
    restrictedReason: string | null;
  }>;
  adminActions?: {
    capture: string;
    regenerate: string;
    review: string | null;
    publish: string | null;
  } | null;
}

interface HelpCategory {
  id: string;
  slug: string;
  name: { en: string; es: string };
  icon: string;
  articleCount: number;
  order: number;
}

const CATEGORY_ICONS: Record<string, typeof Smartphone> = {
  "sim-card": Smartphone,
  "users": Users,
  "trending-up": TrendingUp,
  "send": Send,
};

const CATEGORY_COLORS: Record<string, { bg: string; icon: string; border: string }> = {
  "sims": { bg: "bg-blue-50 dark:bg-blue-950/30", icon: "text-blue-600", border: "border-blue-200 dark:border-blue-800" },
  "end-users": { bg: "bg-green-50 dark:bg-green-950/30", icon: "text-green-600", border: "border-green-200 dark:border-green-800" },
  "analytics": { bg: "bg-purple-50 dark:bg-purple-950/30", icon: "text-purple-600", border: "border-purple-200 dark:border-purple-800" },
  "notifications": { bg: "bg-orange-50 dark:bg-orange-950/30", icon: "text-orange-600", border: "border-orange-200 dark:border-orange-800" },
};

interface FindUserMaskedMatch {
  id: string;
  emailMasked: string;
  nameMasked: string;
  role: string | null;
  lineStatusMasked: string | null;
}
interface FindUserFullMatch {
  id: string;
  email: string;
  name: string | null;
  role: string | null;
  lineStatus: string | null;
  lastSeenAt: string | null;
  organizationId: string | null;
  groupName?: string | null;
  subscriptionCount?: number;
  recentActivityCount?: number;
  phone?: string | null;
  cityRegion?: string | null;
  oxioSyncStatus?: string | null;
  iccid?: string | null;
  lineId?: string | null;
  endUserId?: string | null;
  paymentMethodCount?: number;
  enabled?: boolean;
  oxioLastError?: string | null;
  lastIp?: string | null;
  ownsOrganizationCount?: number;
  deepLinkPath: string;
}
interface FindUserData {
  revealLevel: "masked" | "full" | "refused";
  query: string;
  matches: FindUserMaskedMatch[] | FindUserFullMatch[];
  closestMatches?: FindUserMaskedMatch[];
  totalMatches: number;
  needsCpniAck: boolean;
  refusalReason?: string;
}

function HelpMaskedRow({ m, onReveal, acking, lang }: { m: FindUserMaskedMatch; onReveal: (id: string) => void; acking: string | null; lang: "en" | "es" }) {
  return (
    <div className="rounded-lg border border-blue-200 dark:border-blue-800/50 bg-white dark:bg-blue-950/20 p-3 text-xs">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-medium text-foreground truncate">{m.nameMasked}</div>
          <div className="text-muted-foreground truncate font-mono">{m.emailMasked}</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {m.role && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">{m.role}</span>}
            {m.lineStatusMasked && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">line: {m.lineStatusMasked}</span>}
          </div>
        </div>
        <button
          onClick={() => onReveal(m.id)}
          disabled={acking === m.id}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200 text-[11px] font-medium hover:bg-amber-100 dark:hover:bg-amber-900/50 disabled:opacity-60 shrink-0"
        >
          {acking === m.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Eye className="h-3 w-3" />}
          {lang === "en" ? "Reveal Full Details" : "Mostrar detalles"}
        </button>
      </div>
    </div>
  );
}

function HelpFullRow({ m, lang }: { m: FindUserFullMatch; lang: "en" | "es" }) {
  return (
    <div className="rounded-lg border border-blue-200 dark:border-blue-800/50 bg-white dark:bg-blue-950/20 p-3 text-xs">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-medium text-foreground truncate">{m.name || m.email}</div>
          <div className="text-muted-foreground truncate">
            {m.email}
            {m.phone ? ` · ${m.phone}` : ""}
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {m.role && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">{m.role}</span>}
            {m.lineStatus && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">line: {m.lineStatus}</span>}
          </div>
          <div className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
            {m.lastSeenAt && <div>{lang === "en" ? "Last seen" : "Última conexión"}: {new Date(m.lastSeenAt).toLocaleString()}{m.cityRegion ? ` — ${m.cityRegion}` : ""}{m.lastIp ? ` (${m.lastIp})` : ""}</div>}
            {m.groupName && <div>{lang === "en" ? "Group" : "Grupo"}: {m.groupName}</div>}
            {(typeof m.subscriptionCount === "number") && <div>{lang === "en" ? "Subscriptions" : "Suscripciones"}: {m.subscriptionCount}</div>}
            {(typeof m.recentActivityCount === "number") && <div>{lang === "en" ? "Activity (7d)" : "Actividad (7d)"}: {m.recentActivityCount}</div>}
            {(typeof m.paymentMethodCount === "number") && <div>{lang === "en" ? "Payment methods" : "Métodos de pago"}: {m.paymentMethodCount}</div>}
            {(typeof m.enabled === "boolean") && <div>{lang === "en" ? "Account" : "Cuenta"}: {m.enabled ? (lang === "en" ? "enabled" : "habilitada") : (lang === "en" ? "disabled" : "deshabilitada")}</div>}
            {m.iccid && <div>ICCID: <span className="font-mono">{m.iccid}</span></div>}
            {m.lineId && <div>Line ID: <span className="font-mono">{m.lineId}</span></div>}
            {m.endUserId && <div>Dot end-user: <span className="font-mono">{m.endUserId}</span></div>}
            {m.oxioSyncStatus && <div>Dot sync: {m.oxioSyncStatus}</div>}
            {(typeof m.ownsOrganizationCount === "number" && m.ownsOrganizationCount > 0) && <div>{lang === "en" ? "Owns organizations" : "Organizaciones"}: {m.ownsOrganizationCount}</div>}
            {m.oxioLastError && <div className="text-red-600 dark:text-red-400">Dot error: {m.oxioLastError}</div>}
          </div>
        </div>
        <a href={m.deepLinkPath} className="inline-flex items-center gap-1 text-blue-600 hover:underline text-xs shrink-0" target="_blank" rel="noopener noreferrer">
          {lang === "en" ? "Open" : "Abrir"} <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </div>
  );
}

function FindUserResultBlock({ data, lang, onRevealed }: { data: FindUserData; lang: "en" | "es"; onRevealed: (id: string) => void }) {
  const [acking, setAcking] = useState<string | null>(null);
  if (!data) return null;
  if (data.revealLevel === "refused") {
    return (
      <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 rounded-md px-2 py-1.5 mb-2">
        {data.refusalReason || (lang === "en" ? "Lookup not permitted for your role." : "Búsqueda no permitida para tu rol.")}
      </div>
    );
  }
  const handleReveal = async (targetUserId: string) => {
    setAcking(targetUserId);
    try {
      const res = await fetch("/api/help/cpni-ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ targetUserId }),
      });
      if (res.ok) onRevealed(targetUserId);
    } finally {
      setAcking(null);
    }
  };
  const hasMatches = Array.isArray(data.matches) && data.matches.length > 0;
  const hasClosest = Array.isArray(data.closestMatches) && data.closestMatches.length > 0;
  if (!hasMatches && !hasClosest) return null;
  const isFull = data.revealLevel === "full";
  return (
    <div className="space-y-2 mb-3">
      {hasMatches && isFull && (data.matches as FindUserFullMatch[]).map((m) => (
        <HelpFullRow key={m.id} m={m} lang={lang} />
      ))}
      {hasMatches && !isFull && (data.matches as FindUserMaskedMatch[]).map((m) => (
        <HelpMaskedRow key={m.id} m={m} onReveal={handleReveal} acking={acking} lang={lang} />
      ))}
      {!hasMatches && hasClosest && (
        <>
          <div className="text-xs text-muted-foreground italic">
            {lang === "en" ? "No exact match. Closest candidates:" : "Sin coincidencia exacta. Candidatos más cercanos:"}
          </div>
          {(data.closestMatches as FindUserMaskedMatch[]).map((m) => (
            <HelpMaskedRow key={m.id} m={m} onReveal={handleReveal} acking={acking} lang={lang} />
          ))}
        </>
      )}
      {!isFull && (
        <div className="flex items-start gap-1.5 text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 rounded-md px-2 py-1.5">
          <ShieldAlert className="h-3 w-3 shrink-0 mt-0.5" />
          <span>{lang === "en" ? "Details masked for CPNI compliance. Reveal logs your access and is session-scoped (30 min)." : "Detalles enmascarados (CPNI). Mostrar registra tu acceso, válido por sesión (30 min)."}</span>
        </div>
      )}
    </div>
  );
}

interface TopUserRow {
  userId: string;
  emailMasked: string;
  nameMasked: string;
  role: string | null;
  activityCount?: number;
  totalCalls?: number;
  errorCalls?: number;
  avgDurationMs?: number | null;
  errorCount?: number;
}
interface TopUsersData {
  kind?: "top_platform_users" | "top_api_consumers" | "top_api_error_users";
  windowHours?: number;
  rows: TopUserRow[];
}

function TopUsersResultBlock({
  payload,
  lang,
  onRevealed,
}: {
  payload: { tool: string; data: TopUsersData };
  lang: "en" | "es";
  onRevealed: (userId: string) => void;
}) {
  const [acking, setAcking] = useState<string | null>(null);
  const data = payload?.data;
  const toolName = payload?.tool;
  if (!data || !Array.isArray(data.rows) || data.rows.length === 0) return null;
  const handleReveal = async (targetUserId: string) => {
    setAcking(targetUserId);
    try {
      const res = await fetch("/api/help/cpni-ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ targetUserId }),
      });
      if (res.ok) onRevealed(targetUserId);
    } finally {
      setAcking(null);
    }
  };
  const label =
    toolName === "top_api_consumers"
      ? lang === "en" ? "API calls" : "llamadas API"
      : toolName === "top_api_error_users"
        ? lang === "en" ? "errors" : "errores"
        : lang === "en" ? "events" : "eventos";
  return (
    <div className="space-y-2 mb-3">
      {data.rows.map((r, i) => {
        const metric =
          toolName === "top_api_consumers"
            ? r.totalCalls
            : toolName === "top_api_error_users"
              ? r.errorCount
              : r.activityCount;
        return (
          <div
            key={r.userId || i}
            className="rounded-lg border border-blue-200 dark:border-blue-800/50 bg-white dark:bg-blue-950/20 p-3 text-xs"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground truncate">
                  #{i + 1} · {r.nameMasked}
                </div>
                <div className="text-muted-foreground truncate font-mono">{r.emailMasked}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {r.role && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">{r.role}</span>}
                  {typeof metric === "number" && (
                    <span className="inline-block px-1.5 py-0.5 rounded bg-muted">
                      {metric.toLocaleString()} {label}
                    </span>
                  )}
                  {toolName === "top_api_consumers" && typeof r.errorCalls === "number" && r.errorCalls > 0 && (
                    <span className="inline-block px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300">
                      {r.errorCalls} {lang === "en" ? "err" : "err"}
                    </span>
                  )}
                  {toolName === "top_api_consumers" && typeof r.avgDurationMs === "number" && (
                    <span className="inline-block px-1.5 py-0.5 rounded bg-muted">{r.avgDurationMs}ms avg</span>
                  )}
                </div>
              </div>
              <button
                onClick={() => handleReveal(r.userId)}
                disabled={acking === r.userId || !r.userId}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200 text-[11px] font-medium hover:bg-amber-100 dark:hover:bg-amber-900/50 disabled:opacity-60 shrink-0"
              >
                {acking === r.userId ? <Loader2 className="h-3 w-3 animate-spin" /> : <Eye className="h-3 w-3" />}
                {lang === "en" ? "Reveal" : "Mostrar"}
              </button>
            </div>
          </div>
        );
      })}
      <div className="flex items-start gap-1.5 text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 rounded-md px-2 py-1.5">
        <ShieldAlert className="h-3 w-3 shrink-0 mt-0.5" />
        <span>
          {lang === "en"
            ? "Identities masked for CPNI compliance. Reveal logs your access and is session-scoped (30 min)."
            : "Identidades enmascaradas (CPNI). Mostrar registra tu acceso, válido por sesión (30 min)."}
        </span>
      </div>
    </div>
  );
}

function safeMarkdownUrl(raw: string, kind: "link" | "image"): string | null {
  const value = raw.trim();
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) return null;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  if (kind === "link" && (value.startsWith("#") || /^mailto:/i.test(value))) return value;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? value : null;
  } catch {
    return null;
  }
}

function MarkdownInline({ text }: { text: string }) {
  const nodes: ReactNode[] = [];
  // Render supported markdown as React nodes. Everything else, including raw
  // HTML supplied by CMS articles or AI answers, remains an escaped text node.
  const token = /(!?\[([^\]]*)\]\(([^)\s]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = token.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const whole = match[1];
    if (whole.startsWith("![")) {
      const src = safeMarkdownUrl(match[3], "image");
      nodes.push(src
        ? <img key={match.index} src={src} alt={match[2]} loading="lazy" className="inline-block max-w-full rounded border border-border" />
        : <span key={match.index}>{match[2] || whole}</span>);
    } else if (whole.startsWith("[")) {
      const href = safeMarkdownUrl(match[3], "link");
      nodes.push(href
        ? <a key={match.index} href={href} target={href.startsWith("http") ? "_blank" : undefined} rel="noopener noreferrer" className="text-blue-600 underline underline-offset-2">{match[2]}</a>
        : <span key={match.index}>{match[2] || whole}</span>);
    } else if (match[4] !== undefined) {
      nodes.push(<code key={match.index} className="rounded border bg-muted px-1 py-0.5 font-mono text-xs">{match[4]}</code>);
    } else if (match[5] !== undefined) {
      nodes.push(<strong key={match.index}>{match[5]}</strong>);
    } else {
      nodes.push(<em key={match.index}>{match[6]}</em>);
    }
    cursor = match.index + whole.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <>{nodes}</>;
}

function MarkdownRenderer({ content }: { content: string }) {
  const lines = content.split("\n");
  const rendered: ReactNode[] = [];
  let inCodeBlock = false;
  let codeLanguage = "";
  let codeLines: string[] = [];

  const flushCode = (key: number) => {
    if (!inCodeBlock) return;
    rendered.push(
      <pre key={`code-${key}`} className="my-4 overflow-x-auto rounded-lg border bg-muted p-3 text-xs">
        <code data-language={codeLanguage || undefined}>{codeLines.join("\n")}</code>
      </pre>,
    );
    inCodeBlock = false;
    codeLanguage = "";
    codeLines = [];
  };

  lines.forEach((line, i) => {
    if (line.startsWith("```")) {
      if (inCodeBlock) flushCode(i);
      else {
        inCodeBlock = true;
        codeLanguage = line.slice(3).trim().replace(/[^a-zA-Z0-9_+-]/g, "").slice(0, 30);
      }
      return;
    }
    if (inCodeBlock) {
      codeLines.push(line);
      return;
    }

    // Walkthrough video embed: @walkthrough-video[Title](mediaAssetId).
    // Asset IDs are deliberately restricted before they enter API paths.
    const videoMatch = line.match(/^@walkthrough-video\[([^\]]*)\]\(([A-Za-z0-9_-]{1,128})\)\s*$/);
    if (videoMatch) {
      const [, vTitle, assetId] = videoMatch;
      const encodedAssetId = encodeURIComponent(assetId);
      rendered.push(
        <figure key={i} className="my-4">
          <video
            controls
            preload="none"
            src={`/api/media/${encodedAssetId}/file`}
            poster={`/api/media/${encodedAssetId}/thumbnail`}
            className="w-full rounded-lg border border-border"
            data-testid={`walkthrough-video-${assetId}`}
          />
          {vTitle && <figcaption className="text-xs text-muted-foreground mt-1 text-center">{vTitle}</figcaption>}
        </figure>,
      );
      return;
    }

    const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/);
    if (imgMatch) {
      const [, caption, rawSrc] = imgMatch;
      const src = safeMarkdownUrl(rawSrc, "image");
      rendered.push(src ? (
        <figure key={i} className="my-4">
          <img src={src} alt={caption} loading="lazy" className="w-full rounded-lg border border-border" />
          {caption && <figcaption className="text-xs text-muted-foreground mt-1 text-center">{caption}</figcaption>}
        </figure>
      ) : <p key={i} className="text-sm text-foreground"><MarkdownInline text={line} /></p>);
      return;
    }
    if (line.startsWith("### ")) rendered.push(<h3 key={i} className="text-lg font-semibold mt-4 mb-2 text-foreground"><MarkdownInline text={line.slice(4)} /></h3>);
    else if (line.startsWith("## ")) rendered.push(<h2 key={i} className="text-xl font-semibold mt-6 mb-3 text-foreground"><MarkdownInline text={line.slice(3)} /></h2>);
    else if (line.startsWith("# ")) rendered.push(<h1 key={i} className="text-2xl font-bold mt-6 mb-3 text-foreground"><MarkdownInline text={line.slice(2)} /></h1>);
    else if (/^[-*] /.test(line)) rendered.push(<li key={i} className="ml-4 text-sm text-foreground mb-1 list-disc"><MarkdownInline text={line.slice(2)} /></li>);
    else if (/^\d+\. /.test(line)) rendered.push(<li key={i} className="ml-4 text-sm text-foreground mb-1 list-decimal"><MarkdownInline text={line.replace(/^\d+\. /, "")} /></li>);
    else if (line.startsWith("> ")) rendered.push(
      <blockquote key={i} className="border-l-4 border-blue-400 pl-4 py-2 my-3 text-sm text-muted-foreground bg-blue-50 dark:bg-blue-950/30 rounded-r-lg">
        <MarkdownInline text={line.slice(2)} />
      </blockquote>,
    );
    else if (/^\s*---+\s*$/.test(line)) rendered.push(<hr key={i} className="my-6 border-border" />);
    else if (line.startsWith("|")) rendered.push(<p key={i} className="font-mono text-xs text-foreground overflow-x-auto"><MarkdownInline text={line} /></p>);
    else if (line.trim() === "") rendered.push(<div key={i} className="h-2" />);
    else rendered.push(<p key={i} className="text-sm text-foreground leading-relaxed"><MarkdownInline text={line} /></p>);
  });
  flushCode(lines.length);

  return (
    <div className="space-y-2" data-testid="safe-markdown-renderer">{rendered}</div>
  );
}

export default function HelpCenter() {
  const [lang, setLang] = useState<"en" | "es">("en");
  const [searchQuery, setSearchQuery] = useState("");
  // Task #768: deep-linkable state — /help-center?article=<id|slug> and
  // ?category=<slug> survive login redirects (RoleRoute stashes path+query).
  const initialParams = (() => {
    try {
      return new URLSearchParams(window.location.search);
    } catch {
      return new URLSearchParams();
    }
  })();
  const [selectedCategory, setSelectedCategory] = useState<string | null>(initialParams.get("category"));
  const [selectedArticle, setSelectedArticle] = useState<HelpArticle | null>(null);
  const [pendingDeepLink, setPendingDeepLink] = useState<string | null>(initialParams.get("article"));
  const [walkthroughSearch, setWalkthroughSearch] = useState("");
  const [featureFilter, setFeatureFilter] = useState("all");
  const [audienceFilter, setAudienceFilter] = useState("all");
  const [lifecycleFilter, setLifecycleFilter] = useState("all");
  const [freshnessFilter, setFreshnessFilter] = useState("all");
  const [, setLocation] = useLocation();

  // Keep the URL shareable: reflect the open article (and category filter) in
  // the query string without triggering a rerender loop. Works for both
  // /help-center and /partner/help-center since we reuse the current pathname.
  const syncUrl = (article: HelpArticle | null, category: string | null) => {
    try {
      const params = new URLSearchParams();
      if (article) params.set("article", article.id);
      else if (category) params.set("category", category);
      const qs = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    } catch {
      // best-effort — deep links still work via initial load
    }
  };

  const openArticle = (article: HelpArticle | null) => {
    setSelectedArticle(article);
    syncUrl(article, selectedCategory);
  };
  const { toast } = useToast();
  const [hasSearched, setHasSearched] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [resolvedConfirmations, setResolvedConfirmations] = useState<Set<string>>(new Set());
  const [currentLogId, setCurrentLogId] = useState<number | null>(null);
  const [submittedRating, setSubmittedRating] = useState<number | null>(null);
  const sessionIdRef = useRef<string>(`session-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const pendingLogRef = useRef<{ query: string; lang: string; resultsCount: number } | null>(null);

  const { data: user } = useQuery<{ id: string; role: string } | null>({
    queryKey: ["/api/auth/user"],
  });

  const { data: aiResponse, isLoading: isAiLoading, refetch: refetchAi } = useQuery({
    queryKey: ["/api/help/ask-ai", searchQuery, lang],
    queryFn: async () => {
      if (!searchQuery.trim() || searchQuery.length < 3) return null;
      setAiError(null);
      const res = await fetch("/api/help/ask-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ 
          question: searchQuery,
          lang,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setAiError(err.message || "Unable to reach the AI assistant right now.");
        return null;
      }
      return res.json();
    },
    enabled: false,
  });

  const handleSearch = () => {
    const q = searchQuery.trim();
    if (q.length >= 3) {
      setHasSearched(true);
      setCurrentLogId(null);
      setSubmittedRating(null);
      setResolvedConfirmations(new Set());
      const currentCount = articles.filter(a => {
        const ql = q.toLowerCase();
        return a.title[lang]?.toLowerCase().includes(ql) || a.summary[lang]?.toLowerCase().includes(ql);
      }).length;
      pendingLogRef.current = { query: q, lang, resultsCount: currentCount };
      refetchAi();
    }
  };

  // Fire search log after AI response settles — capture log ID for rating
  useEffect(() => {
    if (!isAiLoading && pendingLogRef.current) {
      const { query, lang: logLang, resultsCount } = pendingLogRef.current;
      pendingLogRef.current = null;
      const aiAnswered = !!(aiResponse?.answer);
      const aiAnswer = aiResponse?.answer || undefined;
      fetch("/api/help/log-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ query, lang: logLang, resultsCount, aiAnswered, aiAnswer, sessionId: sessionIdRef.current }),
      })
        .then(r => r.json())
        .then(d => { if (d.id) setCurrentLogId(d.id); })
        .catch(() => {});
    }
  }, [isAiLoading, aiResponse]);

  const handleRate = (rating: number) => {
    if (!currentLogId || submittedRating !== null) return;
    setSubmittedRating(rating);
    fetch(`/api/help/log-search/${currentLogId}/rate`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ rating }),
    }).catch(() => {});
  };

  const handleCreateWithAi = () => {
    if (user?.role === "admin" || user?.role === "owner") {
      setLocation("/admin/cms/new");
    } else {
      toast({
        title: lang === "en" ? "Permission Denied" : "Permiso Denegado",
        description: lang === "en" 
          ? "You do not have permission to create help articles." 
          : "No tienes permiso para crear artículos de ayuda.",
        variant: "destructive",
      });
    }
  };

  const { data: categories = [] } = useQuery<HelpCategory[]>({
    queryKey: ["/api/help/categories"],
  });

  const { data: articles = [], isLoading } = useQuery<HelpArticle[]>({
    queryKey: ["/api/help/articles", selectedCategory, "published"],
    queryFn: async () => {
      const params = new URLSearchParams({ status: "published" });
      if (selectedCategory) params.set("category", selectedCategory);
      const res = await fetch(`/api/help/articles?${params}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    }
  });

  const { data: walkthroughs = [], isLoading: walkthroughsLoading } = useQuery<HelpArticle[]>({
    queryKey: ["/api/help/walkthroughs"],
    queryFn: async () => {
      const res = await fetch("/api/help/walkthroughs", { credentials: "include" });
      if (!res.ok) throw new Error("Unable to load walkthroughs");
      return res.json();
    },
  });

  const walkthroughFeatureAreas = Array.from(new Set(walkthroughs.map((w) => w.featureArea).filter(Boolean))) as string[];
  const filteredWalkthroughs = walkthroughs.filter((w) => {
    const q = walkthroughSearch.trim().toLowerCase();
    return (!q || w.title[lang]?.toLowerCase().includes(q) || w.summary[lang]?.toLowerCase().includes(q)) &&
      (featureFilter === "all" || w.featureArea === featureFilter) &&
      (audienceFilter === "all" || w.audience === audienceFilter) &&
      (lifecycleFilter === "all" || w.lifecycle === lifecycleFilter) &&
      (freshnessFilter === "all" || w.freshness === freshnessFilter);
  });

  // Task #768: resolve a ?article= deep link once the article list is
  // available. Match by id or slug; if the article isn't in the current list
  // (e.g. a category filter is active), fetch it directly by id.
  useEffect(() => {
    if (!pendingDeepLink || isLoading || walkthroughsLoading) return;
    const target = [...walkthroughs, ...articles].find(a => a.id === pendingDeepLink || a.slug === pendingDeepLink);
    if (target) {
      setSelectedArticle(target);
      setPendingDeepLink(null);
      return;
    }
    let cancelled = false;
    fetch(`/api/help/articles/${encodeURIComponent(pendingDeepLink)}`, { credentials: "include" })
      .then(r => (r.ok ? r.json() : null))
      .then((a: HelpArticle | null) => {
        if (!cancelled && a && a.id) setSelectedArticle(a);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setPendingDeepLink(null);
      });
    return () => { cancelled = true; };
  }, [pendingDeepLink, isLoading, walkthroughsLoading, articles, walkthroughs]);

  const filteredArticles = articles.filter(a => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      a.title[lang]?.toLowerCase().includes(q) ||
      a.summary[lang]?.toLowerCase().includes(q)
    );
  });

  const t = {
    en: {
      title: "Help Center",
      subtitle: "Find answers to your questions about the BrandVNO platform",
      searchPlaceholder: "Search for help articles...",
      allCategories: "All Categories",
      articles: "articles",
      readMore: "Read article",
      backToArticles: "Back to articles",
      noResults: "No articles found matching your search",
      source: "View original article",
      updated: "Last updated",
    },
    es: {
      title: "Centro de Ayuda",
      subtitle: "Encuentra respuestas a tus preguntas sobre la plataforma BrandVNO",
      searchPlaceholder: "Buscar artículos de ayuda...",
      allCategories: "Todas las Categorías",
      articles: "artículos",
      readMore: "Leer artículo",
      backToArticles: "Volver a artículos",
      noResults: "No se encontraron artículos que coincidan con tu búsqueda",
      source: "Ver artículo original",
      updated: "Última actualización",
    }
  }[lang];

  if (selectedArticle) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 dark:from-slate-950 dark:to-blue-950">
        <div className="container mx-auto px-4 py-8 max-w-4xl">
          <div className="flex items-center gap-3 mb-6">
            <Button variant="ghost" size="sm" onClick={() => openArticle(null)} className="gap-1.5">
              <ArrowLeft className="h-4 w-4" />
              {t.backToArticles}
            </Button>
            <div className="flex-1" />
            <div className="flex items-center gap-2 rounded-lg border p-1 bg-background dark:bg-muted">
              <Button variant={lang === "en" ? "default" : "ghost"} size="sm" onClick={() => setLang("en")} className="gap-1 text-xs px-2 h-7">
                🇺🇸 EN
              </Button>
              <Button variant={lang === "es" ? "default" : "ghost"} size="sm" onClick={() => setLang("es")} className="gap-1 text-xs px-2 h-7">
                🇲🇽 ES
              </Button>
            </div>
          </div>

          <Card className="shadow-lg">
            <CardHeader className="pb-4">
              <div className="flex items-start gap-3">
                {(() => {
                  const IconComp = CATEGORY_ICONS[selectedArticle.categoryIcon] || HelpCircle;
                  const colors = CATEGORY_COLORS[selectedArticle.categorySlug] || CATEGORY_COLORS.sims;
                  return (
                    <div className={`p-2.5 rounded-lg ${colors.bg} border ${colors.border}`}>
                      <IconComp className={`h-5 w-5 ${colors.icon}`} />
                    </div>
                  );
                })()}
                <div className="flex-1">
                  <Badge variant="outline" className="mb-2 text-xs">
                    {categories.find(c => c.slug === selectedArticle.categorySlug)?.name[lang] || selectedArticle.category}
                  </Badge>
                  <CardTitle className="text-2xl">{selectedArticle.title[lang]}</CardTitle>
                  <CardDescription className="mt-2 text-base">{selectedArticle.summary[lang]}</CardDescription>
                  <p className="text-xs text-muted-foreground mt-2">
                    {t.updated}: {new Date(selectedArticle.updatedAt).toLocaleDateString()}
                  </p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {selectedArticle.walkthrough && (
                <div className="space-y-4 mb-6">
                  {(selectedArticle.status !== "published" || selectedArticle.freshness === "stale" || selectedArticle.superseded || selectedArticle.isActive === false) && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm text-amber-900 dark:text-amber-200" data-testid="walkthrough-warning">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                        <div>
                          <p className="font-semibold">Walkthrough needs attention</p>
                          <p>
                            {selectedArticle.status !== "published" && `This article is ${selectedArticle.lifecycle || selectedArticle.status} and is only visible here to administrators. `}
                            {selectedArticle.freshness === "stale" && `The capture is stale${selectedArticle.captureAgeDays ? ` (${selectedArticle.captureAgeDays} days old)` : ""}. `}
                            {selectedArticle.superseded && "A newer capture exists; review and regenerate the article. "}
                            {selectedArticle.isActive === false && "This scenario is inactive."}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {selectedArticle.featureArea && <Badge variant="secondary">{selectedArticle.featureArea}</Badge>}
                    {selectedArticle.audience && <Badge variant="outline">Audience: {selectedArticle.audience}</Badge>}
                    {selectedArticle.lifecycle && <Badge variant="outline">Lifecycle: {selectedArticle.lifecycle}</Badge>}
                    {selectedArticle.freshness && <Badge variant={selectedArticle.freshness === "fresh" ? "default" : "outline"}>{selectedArticle.freshness}</Badge>}
                    {selectedArticle.runVersion && <Badge variant="outline">Capture v{selectedArticle.runVersion}</Badge>}
                  </div>
                  {selectedArticle.videoAssetId && !selectedArticle.content[lang]?.includes(selectedArticle.videoAssetId) && (
                    <video
                      controls
                      preload="metadata"
                      src={`/api/media/${selectedArticle.videoAssetId}/file`}
                      poster={`/api/media/${selectedArticle.videoAssetId}/thumbnail`}
                      className="w-full rounded-lg border bg-black"
                      data-testid="walkthrough-detail-video"
                    />
                  )}
                  {selectedArticle.adminActions && (
                    <div className="flex flex-wrap gap-2 rounded-lg border bg-muted/40 p-3">
                      <span className="w-full text-xs font-semibold text-muted-foreground uppercase">Administrator actions</span>
                      <Button size="sm" variant="outline" onClick={() => setLocation(selectedArticle.adminActions!.capture)}>
                        <RefreshCw className="h-3.5 w-3.5 mr-1" /> Capture / regenerate
                      </Button>
                      {selectedArticle.adminActions.review && (
                        <Button size="sm" variant="outline" onClick={() => setLocation(selectedArticle.adminActions!.review!)}>
                          <FilePenLine className="h-3.5 w-3.5 mr-1" /> Review / publish in CMS
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}
              <MarkdownRenderer content={selectedArticle.content[lang]} />
              {selectedArticle.walkthrough && selectedArticle.steps && selectedArticle.steps.length > 0 && (
                <section className="mt-8" data-testid="walkthrough-steps">
                  <h2 className="text-xl font-semibold mb-4">Steps and launch points</h2>
                  <ol className="space-y-5">
                    {selectedArticle.steps.map((step, index) => (
                      <li key={`${step.path}-${index}`} className="rounded-lg border p-4">
                        <div className="flex items-start gap-3">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white">{index + 1}</span>
                          <div className="min-w-0 flex-1">
                            <h3 className="font-semibold">{step.label}</h3>
                            {step.caption && <p className="mt-1 text-sm text-muted-foreground">{step.caption}</p>}
                            {step.screenshotAssetId && (
                              <a href={`/api/media/${step.screenshotAssetId}/file`} target="_blank" rel="noreferrer">
                                <img src={`/api/media/${step.screenshotAssetId}/file`} alt={`${step.label} screenshot`} loading="lazy" className="mt-3 w-full rounded-md border" />
                              </a>
                            )}
                            <div className="mt-3">
                              {step.launchAuthorized ? (
                                <Button size="sm" variant="outline" onClick={() => setLocation(step.path)}>
                                  Launch this step <ExternalLink className="ml-1 h-3.5 w-3.5" />
                                </Button>
                              ) : (
                                <div className="flex items-start gap-2 rounded-md bg-muted p-2 text-xs text-muted-foreground">
                                  <ShieldAlert className="h-4 w-4 shrink-0" />
                                  <span>{step.restrictedReason}</span>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ol>
                </section>
              )}
              {/* Task #768: role-gated deep link into the documented feature +
                  stable shareable link to this article */}
              <div className="mt-6 flex flex-wrap items-center gap-2">
                {selectedArticle.tryItPath && (
                  <Button
                    size="sm"
                    className="gap-1.5 bg-blue-600 hover:bg-blue-700 text-white"
                    onClick={() => setLocation(selectedArticle.tryItPath!)}
                    data-testid="button-try-it-now"
                  >
                    {lang === "en" ? "Try it now" : "Pruébalo ahora"}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  data-testid="button-copy-article-link"
                  onClick={() => {
                    try {
                      const url = `${window.location.origin}${window.location.pathname}?article=${encodeURIComponent(selectedArticle.id)}`;
                      navigator.clipboard.writeText(url);
                      toast({ title: lang === "en" ? "Link copied" : "Enlace copiado" });
                    } catch {
                      // clipboard unavailable — the URL bar already holds the deep link
                    }
                  }}
                >
                  <Link2 className="h-3.5 w-3.5" />
                  {lang === "en" ? "Copy link" : "Copiar enlace"}
                </Button>
                {selectedArticle.walkthrough && typeof navigator !== "undefined" && "share" in navigator && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    data-testid="button-share-walkthrough"
                    onClick={() => {
                      const url = `${window.location.origin}${window.location.pathname}?article=${encodeURIComponent(selectedArticle.id)}`;
                      void navigator.share({ title: selectedArticle.title[lang], text: selectedArticle.summary[lang], url }).catch(() => {});
                    }}
                  >
                    <Send className="h-3.5 w-3.5" />
                    {lang === "en" ? "Share" : "Compartir"}
                  </Button>
                )}
              </div>
              {selectedArticle.sourceUrl[lang] && (
                <div className="mt-8 pt-4 border-t">
                  <a href={selectedArticle.sourceUrl[lang]} target="_blank" rel="noopener noreferrer"
                    className="text-sm text-blue-600 hover:text-blue-800 flex items-center gap-1.5 transition-colors">
                    <ExternalLink className="h-4 w-4" />
                    {t.source}
                  </a>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <TooltipProvider>
      <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 flex relative overflow-hidden">
        <div className="flex-1 min-w-0">
          <div className="container mx-auto px-4 py-8 max-w-5xl">
            <div className="flex items-center gap-3 mb-2">
              <Link href="/home">
                <Button variant="ghost" size="sm" className="gap-1.5">
                  <ArrowLeft className="h-4 w-4" />
                  Home
                </Button>
              </Link>
              <div className="flex-1" />
              <div className="flex items-center gap-2 rounded-lg border p-1 bg-background dark:bg-muted">
                <Button variant={lang === "en" ? "default" : "ghost"} size="sm" onClick={() => setLang("en")} className="gap-1 text-xs px-2 h-7">
                  🇺🇸 EN
                </Button>
                <Button variant={lang === "es" ? "default" : "ghost"} size="sm" onClick={() => setLang("es")} className="gap-1 text-xs px-2 h-7">
                  🇲🇽 ES
                </Button>
              </div>
            </div>

            <div className="text-center mb-8">
              <div className="inline-flex items-center justify-center p-3 bg-gradient-to-br from-blue-500 to-cyan-500 rounded-xl mb-4">
                <BookOpen className="h-8 w-8 text-white" />
              </div>
              <h1 className="text-3xl font-bold text-foreground mb-2">{t.title}</h1>
              <p className="text-muted-foreground max-w-xl mx-auto">{t.subtitle}</p>
              
              <div className="mt-6 inline-flex items-center gap-2 p-1 pl-4 pr-1 bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800 rounded-full shadow-sm animate-in fade-in slide-in-from-top-4 duration-500">
                <Sparkles className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <span className="text-sm font-medium text-blue-800 dark:text-blue-300">
                  {lang === "en" ? "Need a specific article?" : "¿Necesitas un artículo específico?"}
                </span>
                <Button 
                  size="sm" 
                  variant="default" 
                  className="rounded-full px-4 h-8 bg-blue-600 hover:bg-blue-700 text-xs font-semibold"
                  onClick={handleCreateWithAi}
                >
                  {lang === "en" ? "Create with AI" : "Crear con AI"}
                </Button>
              </div>
            </div>

            <Link href="/about-oxio">
              <Card
                className="mb-8 cursor-pointer hover:shadow-md transition-shadow border-blue-200 dark:border-blue-900 bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/40 dark:to-indigo-950/40"
                data-testid="card-about-oxio"
              >
                <CardContent className="p-4 flex items-center gap-4">
                  <div className="p-3 rounded-lg bg-blue-100 dark:bg-blue-900/40 border border-blue-200 dark:border-blue-800">
                    <ImageIcon className="h-5 w-5 text-blue-600 dark:text-blue-300" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-foreground">
                      {lang === "en" ? "About Dot — features at a glance" : "Acerca de Dot — funciones de un vistazo"}
                    </p>
                    <p className="text-xs text-muted-foreground line-clamp-2">
                      {lang === "en"
                        ? "See the full platform on a single visual map. Great for onboarding new teammates or briefing prospects."
                        : "Ve toda la plataforma en un solo mapa visual. Ideal para incorporar nuevos compañeros o presentaciones a prospectos."}
                    </p>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                </CardContent>
              </Card>
            </Link>

            <Card
              className="mb-8 cursor-pointer border-violet-200 bg-gradient-to-r from-violet-50 to-blue-50 transition-shadow hover:shadow-md dark:border-violet-900 dark:from-violet-950/40 dark:to-blue-950/40"
              onClick={() => { setSelectedCategory("walkthroughs"); syncUrl(null, "walkthroughs"); }}
              data-testid="walkthroughs-landing-link"
            >
              <CardContent className="p-5 flex items-center gap-4">
                <div className="rounded-xl bg-violet-600 p-3"><Clapperboard className="h-6 w-6 text-white" /></div>
                <div className="flex-1">
                  <p className="font-semibold">Interactive walkthroughs</p>
                  <p className="text-sm text-muted-foreground">Watch authenticated product demos, follow illustrated steps, and launch the routes available to your role.</p>
                </div>
                <Badge variant="secondary">{walkthroughs.length}</Badge>
                <ChevronRight className="h-5 w-5 text-muted-foreground" />
              </CardContent>
            </Card>

            <div className="space-y-6">
                <div className="max-w-2xl mx-auto mb-8">
                  <div className="relative flex items-center group">
                    <Search className="absolute left-4 h-5 w-5 text-muted-foreground transition-colors group-focus-within:text-blue-500" />
                    <Input
                      placeholder={t.searchPlaceholder}
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        if (!e.target.value) setHasSearched(false);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          handleSearch();
                        }
                      }}
                      className="pl-12 pr-14 h-14 text-base rounded-2xl shadow-md border-2 border-transparent focus-visible:border-blue-500 transition-all bg-background dark:bg-muted"
                    />
                    <div className="absolute right-2 p-1">
                      <Button 
                        size="sm" 
                        className="h-10 w-10 rounded-xl bg-blue-600 hover:bg-blue-700 text-white shadow-sm transition-transform active:scale-95"
                        onClick={handleSearch}
                        title="AI Search"
                      >
                        <ArrowRight className="h-5 w-5" />
                      </Button>
                    </div>
                  </div>
                </div>

                {hasSearched && searchQuery && (
                  <Card className="mb-8 border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20 overflow-hidden shadow-sm">
                    <CardHeader className="pb-2 flex flex-row items-center gap-2">
                      <div className={`h-2 w-2 rounded-full bg-blue-500 ${isAiLoading ? "animate-pulse" : ""}`} />
                      <CardTitle className="text-sm font-semibold text-blue-700 dark:text-blue-400 uppercase tracking-wider">
                        {lang === "en" ? "AI Assistant Answer" : "Respuesta del Asistente AI"}
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {isAiLoading ? (
                        <div className="space-y-2 py-2">
                          <div className="h-4 bg-blue-100 dark:bg-blue-900/50 rounded animate-pulse w-3/4" />
                          <div className="h-4 bg-blue-100 dark:bg-blue-900/50 rounded animate-pulse w-full" />
                          <div className="h-4 bg-blue-100 dark:bg-blue-900/50 rounded animate-pulse w-5/6" />
                        </div>
                      ) : aiError ? (
                        <p className="text-sm text-muted-foreground italic">{aiError}</p>
                      ) : aiResponse?.answer ? (
                        <div className="prose prose-sm dark:prose-invert max-w-none text-foreground">
                          {(() => {
                            const pending = Array.isArray(aiResponse?.toolInvocations)
                              ? (aiResponse.toolInvocations as Array<{ name: string; needsConfirmation?: boolean; summary?: string; message?: string }>).find(t => t.needsConfirmation)
                              : null;
                            if (!pending) return null;
                            const confirmKey = `${pending.name}::${pending.summary || pending.message || ""}`;
                            const isResolved = resolvedConfirmations.has(confirmKey);
                            return (
                              <div
                                data-testid="help-confirm-card"
                                className="not-prose mb-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-3 text-xs text-amber-900 dark:text-amber-100"
                              >
                                <div className="flex items-start gap-2">
                                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                                  <div className="min-w-0 flex-1">
                                    <div className="font-semibold">
                                      {lang === "es" ? "Se requiere confirmación" : "Confirmation required"}
                                    </div>
                                    <div className="opacity-90 break-words">
                                      {pending.summary || pending.message}
                                    </div>
                                    <div className="mt-1 opacity-75">
                                      {lang === "es" ? "Acción" : "Action"}: <span className="font-mono">{pending.name.replace(/_/g, " ")}</span>
                                    </div>
                                  </div>
                                </div>
                                {!isResolved ? (
                                  <div className="mt-2 flex gap-2">
                                    <Button
                                      data-testid="help-confirm-btn"
                                      size="sm"
                                      className="h-7 px-2.5 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                                      disabled={isAiLoading}
                                      onClick={() => {
                                        setResolvedConfirmations(prev => {
                                          const next = new Set(prev);
                                          next.add(confirmKey);
                                          return next;
                                        });
                                        const followUp = "Yes, confirm — please proceed with that action.";
                                        setSearchQuery(followUp);
                                        setHasSearched(true);
                                        pendingLogRef.current = { query: followUp, lang, resultsCount: 0 };
                                        setTimeout(() => refetchAi(), 0);
                                      }}
                                    >
                                      <Check className="h-3 w-3 mr-1" /> {lang === "es" ? "Confirmar" : "Confirm"}
                                    </Button>
                                    <Button
                                      data-testid="help-cancel-btn"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 px-2.5 text-xs"
                                      disabled={isAiLoading}
                                      onClick={() => {
                                        setResolvedConfirmations(prev => {
                                          const next = new Set(prev);
                                          next.add(confirmKey);
                                          return next;
                                        });
                                        const followUp = "Cancel — do not run that action.";
                                        setSearchQuery(followUp);
                                        setHasSearched(true);
                                        pendingLogRef.current = { query: followUp, lang, resultsCount: 0 };
                                        setTimeout(() => refetchAi(), 0);
                                      }}
                                    >
                                      <XCircle className="h-3 w-3 mr-1" /> {lang === "es" ? "Cancelar" : "Cancel"}
                                    </Button>
                                  </div>
                                ) : (
                                  <div className="mt-2 opacity-70 italic">
                                    {lang === "es" ? "Esperando seguimiento…" : "Awaiting follow-up…"}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                          {aiResponse?.lookup && (
                            <FindUserResultBlock
                              data={aiResponse.lookup as FindUserData}
                              lang={lang}
                              onRevealed={() => refetchAi()}
                            />
                          )}
                          {aiResponse?.topUsers && (
                            <TopUsersResultBlock
                              payload={aiResponse.topUsers as { tool: string; data: TopUsersData }}
                              lang={lang}
                              onRevealed={(userId) => {
                                const followUp = lang === "en"
                                  ? `Show the full activity summary for user ${userId}`
                                  : `Muestra el resumen completo de actividad del usuario ${userId}`;
                                setSearchQuery(followUp);
                                setHasSearched(true);
                                pendingLogRef.current = { query: followUp, lang, resultsCount: 0 };
                                setTimeout(() => refetchAi(), 0);
                              }}
                            />
                          )}
                          <MarkdownRenderer content={aiResponse.answer} />
                        </div>
                      ) : null}
                    </CardContent>
                  </Card>
                )}

                {selectedCategory === "walkthroughs" ? (
                  <section data-testid="walkthrough-catalog">
                    <div className="mb-5 flex items-center gap-3">
                      <Clapperboard className="h-6 w-6 text-violet-600" />
                      <div>
                        <h2 className="text-xl font-bold">Walkthroughs</h2>
                        <p className="text-sm text-muted-foreground">Video guides and route-aware, illustrated steps.</p>
                      </div>
                    </div>
                    <div className="mb-5 grid gap-2 md:grid-cols-5">
                      <Input className="md:col-span-2" placeholder="Search walkthroughs…" value={walkthroughSearch} onChange={(e) => setWalkthroughSearch(e.target.value)} />
                      <select className="h-10 rounded-md border bg-background px-3 text-sm" value={featureFilter} onChange={(e) => setFeatureFilter(e.target.value)} aria-label="Feature area">
                        <option value="all">All feature areas</option>
                        {walkthroughFeatureAreas.map((area) => <option key={area} value={area}>{area}</option>)}
                      </select>
                      <select className="h-10 rounded-md border bg-background px-3 text-sm" value={audienceFilter} onChange={(e) => setAudienceFilter(e.target.value)} aria-label="Audience">
                        <option value="all">All audiences</option>
                        <option value="support">Support</option><option value="retail">Retail</option><option value="engineer">Engineer</option>
                      </select>
                      <select className="h-10 rounded-md border bg-background px-3 text-sm" value={lifecycleFilter} onChange={(e) => setLifecycleFilter(e.target.value)} aria-label="Lifecycle">
                        <option value="all">All lifecycle states</option>
                        {Array.from(new Set(walkthroughs.map((w) => w.lifecycle).filter(Boolean))).map((state) => <option key={state} value={state!}>{state}</option>)}
                      </select>
                      <select className="h-10 rounded-md border bg-background px-3 text-sm md:col-start-5" value={freshnessFilter} onChange={(e) => setFreshnessFilter(e.target.value)} aria-label="Freshness">
                        <option value="all">All freshness</option><option value="fresh">Fresh</option><option value="stale">Stale</option><option value="uncaptured">Uncaptured</option>
                      </select>
                    </div>
                    {walkthroughsLoading ? (
                      <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin" /></div>
                    ) : filteredWalkthroughs.length === 0 ? (
                      <p className="py-12 text-center text-muted-foreground">No walkthroughs match these filters.</p>
                    ) : (
                      <div className="grid gap-4 md:grid-cols-2">
                        {filteredWalkthroughs.map((walkthrough) => (
                          <Card key={walkthrough.id} className="cursor-pointer hover:shadow-md" onClick={() => openArticle(walkthrough)} data-testid={`walkthrough-card-${walkthrough.scenarioId}`}>
                            <CardHeader className="pb-2">
                              <div className="flex flex-wrap gap-1.5">
                                <Badge variant="secondary">{walkthrough.featureArea}</Badge>
                                <Badge variant="outline">{walkthrough.audience}</Badge>
                                <Badge variant={walkthrough.status === "published" ? "default" : "outline"}>{walkthrough.lifecycle}</Badge>
                                {walkthrough.freshness === "stale" && <Badge variant="destructive">stale</Badge>}
                                {walkthrough.superseded && <Badge variant="destructive">superseded</Badge>}
                              </div>
                              <CardTitle className="pt-2 text-base">{walkthrough.title[lang]}</CardTitle>
                              <CardDescription>{walkthrough.summary[lang]}</CardDescription>
                            </CardHeader>
                            <CardContent className="flex items-center justify-between text-xs text-muted-foreground">
                              <span>{walkthrough.steps?.length || 0} steps{walkthrough.runVersion ? ` · capture v${walkthrough.runVersion}` : ""}</span>
                              <span className="flex items-center text-blue-600">Open <ChevronRight className="h-3.5 w-3.5" /></span>
                            </CardContent>
                          </Card>
                        ))}
                      </div>
                    )}
                  </section>
                ) : searchQuery && filteredArticles.length === 0 ? (
                  <div className="text-center py-12">
                    <div className="bg-muted dark:bg-muted p-3 rounded-full inline-flex mb-3">
                      <Search className="h-6 w-6 text-muted-foreground" />
                    </div>
                    <p className="text-muted-foreground">{t.noResults}</p>
                  </div>
                ) : (
                  <>
                    {categories.length > 0 && (
                      <div className="flex flex-wrap gap-2 mb-6">
                        <Button
                          variant={selectedCategory === null ? "default" : "outline"}
                          size="sm"
                          onClick={() => { setSelectedCategory(null); syncUrl(null, null); }}
                          className="text-xs"
                        >
                          {t.allCategories}
                        </Button>
                        {categories.map(cat => (
                          <Button
                            key={cat.id}
                            variant={selectedCategory === cat.slug ? "default" : "outline"}
                            size="sm"
                            data-testid={`help-category-${cat.slug}`}
                            onClick={() => {
                              const next = selectedCategory === cat.slug ? null : cat.slug;
                              setSelectedCategory(next);
                              syncUrl(null, next);
                            }}
                            className="text-xs"
                          >
                            {cat.name[lang]} ({cat.articleCount})
                          </Button>
                        ))}
                      </div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {filteredArticles.map(article => (
                        <Card key={article.id} className="hover:shadow-md transition-shadow cursor-pointer group"
                          data-testid={`help-article-card-${article.id}`}
                          onClick={() => openArticle(article)}>
                          <CardHeader className="pb-2">
                            <div className="flex items-center gap-2 mb-2">
                              <Badge variant="outline" className="text-[10px]">
                                {categories.find(c => c.slug === article.categorySlug)?.name[lang] || article.category}
                              </Badge>
                              {article.walkthrough && article.featureArea && (
                                <Badge variant="secondary" className="text-[10px]">
                                  {article.featureArea}
                                </Badge>
                              )}
                              {article.walkthrough && (
                                <PlayCircle className="h-3.5 w-3.5 text-blue-500" />
                              )}
                            </div>
                            <CardTitle className="text-base group-hover:text-blue-600 transition-colors line-clamp-2">
                              {article.title[lang]}
                            </CardTitle>
                          </CardHeader>
                          <CardContent>
                            <p className="text-xs text-muted-foreground line-clamp-3 mb-4">
                              {article.summary[lang]}
                            </p>
                            <div className="flex items-center text-xs font-medium text-blue-600">
                              {t.readMore}
                              <ChevronRight className="h-3 w-3 ml-1" />
                            </div>
                          </CardContent>
                        </Card>
                      ))}
                    </div>
                  </>
                )}

                {/* Satisfaction Rating Widget */}
                {hasSearched && !isAiLoading && currentLogId && (
                  <div className="mt-8 flex flex-col items-center gap-3 py-6 border-t">
                    {submittedRating === null ? (
                      <>
                        <p className="text-sm font-medium text-muted-foreground">
                          {lang === "en" ? "Did you find what you were looking for?" : "¿Encontraste lo que buscabas?"}
                        </p>
                        <div className="flex items-center gap-2">
                          {[
                            { value: 1, emoji: "😢", label: "Not at all" },
                            { value: 2, emoji: "😕", label: "Not really" },
                            { value: 3, emoji: "😐", label: "Somewhat" },
                            { value: 4, emoji: "🙂", label: "Mostly yes" },
                            { value: 5, emoji: "😁", label: "Exactly!" },
                          ].map(({ value, emoji, label }) => (
                            <button
                              key={value}
                              onClick={() => handleRate(value)}
                              title={label}
                              className="text-3xl transition-transform hover:scale-125 active:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-full p-1"
                              aria-label={label}
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-col items-center gap-2">
                        <p className="text-2xl">
                          {submittedRating >= 4 ? "😁" : submittedRating === 3 ? "😐" : "😕"}
                        </p>
                        <p className="text-sm font-medium text-muted-foreground">
                          {submittedRating >= 4
                            ? (lang === "en" ? "Great! Thanks for the feedback." : "¡Genial! Gracias por tu opinión.")
                            : submittedRating === 3
                              ? (lang === "en" ? "Thanks for letting us know." : "Gracias por hacérnoslo saber.")
                              : (lang === "en" ? "Sorry about that. We'll keep improving." : "Lo sentimos. Seguiremos mejorando.")}
                        </p>
                      </div>
                    )}
                  </div>
                )}
            </div>

          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
