import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";

type Recording = { id: string; current: boolean; voiceName: string; status: string; completed: number; total: number; error?: string };
type AudioState = { revision: string; recordings: Recording[] };

export function DigestAudio({ id, generatedAt }: { id: string; generatedAt: string }) {
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);
  const [voice, setVoice] = useState("AA_Voice2");
  const voices = useQuery<{ voices: { id: string; name: string }[]; issue?: string }>({ queryKey: ["/api/platform-digests/audio-voices"] });
  const key = ["/api/platform-digests", id, "audio", generatedAt];
  const audio = useQuery<AudioState>({
    queryKey: key, queryFn: async () => {
      const r = await apiRequest("GET", `/api/platform-digests/${id}/audio`);
      return r.json();
    }, refetchInterval: busy ? 2000 : 10000,
  });
  const current = audio.data?.recordings.find(r => r.current && r.voiceName === voice);
  async function generate() {
    if (!audio.data) return;
    setBusy(true); setError("");
    try {
      for (let i = 0; i < 20; i++) {
        const res = await apiRequest("POST", `/api/platform-digests/${id}/audio`, { revision: audio.data.revision, consent, voice, voiceId: voices.data?.voices[0]?.id });
        const state: AudioState = await res.json();
        cache.setQueryData(key, state);
        const job = state.recordings.find(r => r.current && r.voiceName === voice);
        if (!job || job.status !== "pending") break;
      }
    } catch (e: any) { setError(e.message || "Generation failed. Reload and retry."); }
    finally { setBusy(false); void audio.refetch(); }
  }
  function player(r: Recording) {
    const url = `/api/platform-digests/${id}/audio/${r.id}.mp3`;
    return <div key={r.id} className="space-y-2">
      <audio className="w-full" controls preload="none" src={url} aria-label={`${r.current ? "Current" : "Earlier revision"} summary audio`} />
      <a className="text-sm underline" href={`${url}?download=1`} download>Download saved audio</a>
    </div>;
  }
  return <section className="rounded border p-3 space-y-3" aria-label="Spoken summary">
    <h3 className="font-semibold">Spoken summary</h3>
    <label className="block text-sm">Voice
      <select className="block border rounded bg-background p-2 w-full" value={voice} onChange={e => setVoice(e.target.value)}>
        <option value="AA_Voice2">AA_Voice2{!voices.data?.voices.length ? " — unavailable" : ""}</option>
      </select>
    </label>
    {(voices.data?.issue || voices.isError) && <p role="alert" className="text-sm">{voices.data?.issue || "Voice inventory could not be loaded."} <button className="underline" onClick={() => voices.refetch()}>Retry voice check</button></p>}
    {current?.status === "ready" ? player(current) : <>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
        Generate speech by sending this saved summary and its coverage warnings to ElevenLabs. Provider usage may be charged.</label>
      <Button disabled={busy || !consent || !voices.data?.voices.length || !audio.data || current?.status === "generating" || current?.status === "uncertain"} onClick={generate}>
        {busy ? "Generating…" : current?.status === "pending" ? "Continue generation" : current?.status === "failed" ? "Retry generation" : "Generate audio"}
      </Button>
    </>}
    {current && current.status !== "ready" && <p role="status" className="text-sm">{current.status}: {current.completed} / {current.total} sections saved. {current.error}
      {current.status === "uncertain" && !current.error && "Generation was interrupted. Ask an administrator to reconcile provider usage before retrying to avoid duplicate charges."}</p>}
    {(error || audio.isError) && <p role="alert" className="text-sm">{error || "Saved audio could not be loaded."} <button className="underline" onClick={() => audio.refetch()}>Reload audio status</button></p>}
    {!!audio.data?.recordings.some(r => !r.current && r.status === "ready") && <details>
      <summary className="text-sm cursor-pointer">Saved audio from earlier revisions — not the current summary</summary>
      {audio.data.recordings.filter(r => !r.current && r.status === "ready").map(player)}
    </details>}
  </section>;
}
