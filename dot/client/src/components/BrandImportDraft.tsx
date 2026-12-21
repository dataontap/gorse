import { useState } from "react";
import { Check, X } from "lucide-react";
import { usePortalImport, type BrandSuggestions } from "@/hooks/use-portal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { safeWorkspaceColor, WORKSPACE_FONTS } from "@/hooks/use-brand-workspace";

type SuggestionKey = keyof BrandSuggestions;
const suggestionLabels: Record<SuggestionKey, string> = { logoUrl: "Logo", primaryColor: "Primary color", secondaryColor: "Secondary color", fontFamily: "Font family" };
export function BrandImportDraft({ onApply }: { onApply: (suggestions: BrandSuggestions) => void }) {
  const [url, setUrl] = useState("");
  const [authorized, setAuthorized] = useState(false);
  const [decisions, setDecisions] = useState<Partial<Record<SuggestionKey, "applied" | "skipped">>>({});
  const suggestions = usePortalImport();
  const validUrl = (() => { try { return new URL(url).protocol === "https:"; } catch { return false; } })();
  const entries = Object.entries(suggestions.data ?? {}).filter(([key, value]) => key in suggestionLabels && typeof value === "string" && value) as [SuggestionKey, string][];
  const supported = (key: SuggestionKey, value: string) =>
    key === "logoUrl" ? /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
      : key.endsWith("Color") ? /^#[0-9a-f]{6}$/i.test(value)
        : (WORKSPACE_FONTS as readonly string[]).includes(value);
  return <section className="portal-draft space-y-3" aria-label="Import Brand Book suggestions">
    <div><h3 className="font-semibold text-sm">Start with your website</h3><p className="text-xs text-muted-foreground mt-1">Review each identity suggestion. Nothing is saved or published automatically.</p></div>
    <Label htmlFor="brand-import-url">Website URL · HTTPS only</Label>
    <Input id="brand-import-url" type="url" value={url} onChange={event => { setUrl(event.target.value); suggestions.reset(); setDecisions({}); setAuthorized(false); }} placeholder="https://your-brand.com" />
    <div className="flex items-start gap-2">
      <Checkbox id="brand-import-authorization" checked={authorized} onCheckedChange={checked => setAuthorized(checked === true)} />
      <Label htmlFor="brand-import-authorization" className="text-xs font-normal leading-relaxed">I own this website or have permission to use its brand identity and request suggestions from it.</Label>
    </div>
    <Button type="button" variant="outline" disabled={!validUrl || !authorized || suggestions.isPending} onClick={() => { setDecisions({}); suggestions.mutate(url); }}>{suggestions.isPending ? "Finding suggestions…" : "Suggest identity"}</Button>
    {suggestions.isError && <p className="text-sm text-destructive" role="alert">{suggestions.error.message} You can still enter your Brand Book manually or try again.</p>}
    {suggestions.data && <div className="space-y-3" aria-live="polite">
      <p className="text-xs font-medium uppercase tracking-wider">Suggestions · not saved</p>
      {entries.length ? <>
        <div className="divide-y rounded-md border px-3">
          {entries.map(([key, value]) => {
            const valid = supported(key, value);
            const decision = decisions[key];
            return <div key={key} className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-1"><p className="text-xs text-muted-foreground">{suggestionLabels[key]}</p>
                {key === "logoUrl" ? valid ? <img src={value} className="h-16 w-24 object-contain rounded border bg-card p-2" alt="Suggested brand logo" /> : <p className="text-xs text-muted-foreground">No supported image available.</p>
                  : <p className="flex items-center gap-2 text-sm break-all">{key.endsWith("Color") && <span className="w-4 h-4 border rounded shrink-0" style={{ backgroundColor: safeWorkspaceColor(value, "#77929a") }} />}{value}</p>}
                {!valid && key !== "logoUrl" && <p className="text-xs text-muted-foreground">Unsupported value. Enter this field manually instead.</p>}
              </div>
              <div className="flex gap-2">
                {decision ? <span className="text-xs text-muted-foreground flex items-center gap-1">{decision === "applied" ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />}{decision === "applied" ? "Applied to draft" : "Skipped"}</span> : <>
                  <Button type="button" size="sm" variant="outline" disabled={!valid} aria-label={`Apply suggested ${suggestionLabels[key].toLowerCase()}`} onClick={() => { onApply({ [key]: value }); setDecisions(old => ({ ...old, [key]: "applied" })); }}>Apply</Button>
                  <Button type="button" size="sm" variant="ghost" aria-label={`Skip suggested ${suggestionLabels[key].toLowerCase()}`} onClick={() => setDecisions(old => ({ ...old, [key]: "skipped" }))}>Skip</Button>
                </>}
              </div>
            </div>;
          })}
        </div>
        <p className="text-xs text-muted-foreground">Applied suggestions only update the draft below. Review the Brand Book, then save the brand when ready.</p>
      </> : <p className="text-sm text-muted-foreground">No identity details found. Enter your colors, logo and font below.</p>}
    </div>}
  </section>;
}
