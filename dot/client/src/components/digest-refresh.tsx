import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";

type Period = { id: string; periodLabel: string; revision: string };
export function DigestRefresh() {
  const cache = useQueryClient();
  const [periods, setPeriods] = useState<Period[] | null>(null);
  const [results, setResults] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [source, setSource] = useState("");
  async function preview() {
    setBusy(true); setError(""); setPeriods(null); setResults([]);
    try {
      const r = await (await apiRequest("GET", "/api/platform-digests/refresh-preview")).json();
      if (!r.source.configured || r.source.error) throw new Error("GitHub source health unavailable. Check the reporting connection before refreshing.");
      setSource(`Latest observed GitHub commit: ${r.source.latestCommitDate || "unknown"}. Tip recency is not synchronization or deployment certification.`);
      setPeriods(r.periods);
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }
  async function refresh() {
    setBusy(true); setResults([]);
    for (const p of periods ?? []) {
      try {
        await apiRequest("POST", `/api/platform-digests/${p.id}/refresh`, { revision: p.revision });
        setResults(r => [...r, `${p.periodLabel}: refreshed`]);
      } catch (e: any) { setResults(r => [...r, `${p.periodLabel}: FAILED — ${e.message}. Preview again to retry.`]); }
    }
    setPeriods(null); setBusy(false);
    void cache.invalidateQueries({ queryKey: ["/api/platform-digests"] });
  }
  return <section className="border rounded p-4 my-4 space-y-3">
    <h2 className="font-semibold">Refresh completed summaries</h2>
    <p className="text-sm text-muted-foreground">Preview existing reports before replacing their Git evidence and summary. Historical operational inputs and coverage limitations stay unchanged. Existing audio remains labeled as an earlier revision.</p>
    <Button variant="outline" disabled={busy} onClick={preview}>Preview completed reports</Button>
    {error && <p role="alert">{error}</p>}
    {periods && <><p className="text-sm">{source}</p><ul className="max-h-48 overflow-auto text-sm">{periods.map(p => <li key={p.id}>{p.periodLabel}</li>)}</ul>
      <Button disabled={busy || !periods.length} onClick={refresh}>Confirm refresh of {periods.length} reports</Button></>}
    {busy && <p role="status">Processing… Keep this page open.</p>}
    <ul className="text-sm max-h-60 overflow-auto" aria-live="polite">{results.map((r, i) => <li key={i}>{r}</li>)}</ul>
  </section>;
}
