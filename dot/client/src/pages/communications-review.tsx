import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AudioLines, Check, Loader2, Mic, PhoneIncoming, PhoneOutgoing, Play, Trash2 } from "lucide-react";
import { Link } from "wouter";
import { ASSISTANT_VOICES, defaultAssistantSettings, type AssistantSettings } from "@shared/voice-assistant";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { ConnectivityEventTiles } from "@/components/connectivity-event-tiles";
import { PracticeCall } from "@/components/practice-call";
import { VoiceClonePanel } from "@/components/voice-clone-panel";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";

const KEY = ["/api/v1/me/voice-assistant"];
type Loaded = { settings: AssistantSettings; clone: { name: string; status: string } | null };
// A silent clip: playing it on the first tap lets phones play the reply later.
const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

/** One audio player for the page, so voices never talk over each other. */
function useSpeech() {
  const audio = useRef<HTMLAudioElement>();
  const url = useRef("");
  const finish = useRef<() => void>();
  const request = useRef<AbortController>();
  function stop() {
    request.current?.abort();
    audio.current?.pause();
    finish.current?.();
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = "";
  }
  useEffect(() => stop, []);
  function unlock() {
    const player = audio.current ??= new Audio();
    if (!player.src) { player.src = SILENCE; void player.play().catch(() => {}); }
    return player;
  }
  async function speak(text: string, voice: string) {
    stop();
    const player = unlock();
    const controller = request.current = new AbortController();
    const res = await fetch("/api/v1/me/voice-assistant/speak", {
      method: "POST", credentials: "include", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, voice }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message);
    const blob = await res.blob();
    if (controller.signal.aborted) return;
    url.current = URL.createObjectURL(blob);
    await new Promise<void>((resolve, reject) => {
      finish.current = resolve;
      player.onended = () => resolve();
      player.onerror = () => reject(new Error());
      player.src = url.current;
      player.play().catch(error => controller.signal.aborted ? resolve() : reject(error));
    });
  }
  return { speak, stop, unlock };
}

export default function CommunicationsReviewPage() {
  const { t } = useLanguage();
  const query = useQuery<Loaded>({ queryKey: KEY });
  return (
    <SubscriberLayout>
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <header className="space-y-2">
          <h1 className="flex items-center gap-2 text-2xl font-bold"><AudioLines className="h-6 w-6 shrink-0 text-primary" />{t("subscriber.assistant.title")}</h1>
          <p className="text-muted-foreground">{t("subscriber.assistant.intro")}</p>
        </header>
        <section className="grid gap-4 sm:grid-cols-3">
          {([["in", PhoneIncoming], ["out", PhoneOutgoing], ["live", AudioLines]] as const).map(([key, Icon]) => (
            <div key={key} className="flex gap-3 sm:block sm:space-y-2">
              <Icon className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <div><h2 className="font-medium">{t(`subscriber.assistant.${key}`)}</h2><p className="text-sm text-muted-foreground">{t(`subscriber.assistant.${key}Text`)}</p></div>
            </div>
          ))}
        </section>
        <p className="rounded-md bg-muted px-4 py-3 text-sm" role="note" data-testid="text-calls-status">{t("subscriber.assistant.status")}</p>
        {query.isLoading ? <div className="space-y-4"><Skeleton className="h-64" /><Skeleton className="h-48" /></div>
          : query.isError || !query.data ? <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border p-4 text-sm">{t("subscriber.assistant.loadFailed")}<Button size="sm" variant="outline" onClick={() => void query.refetch()}>{t("subscriber.assistant.retry")}</Button></div>
          : <Assistant initial={query.data.settings} clone={query.data.clone} />}
        <ConnectivityEventTiles alwaysShowEmpty />
        <footer className="space-y-2 border-t pt-4 text-xs text-muted-foreground">
          <p>{t("subscriber.assistant.privacy")}</p>
          <Link href="/communications-review/rules" className="underline underline-offset-4" data-testid="link-call-rules">{t("subscriber.assistant.rules")}</Link>
        </footer>
      </div>
    </SubscriberLayout>
  );
}

function Assistant({ initial, clone }: { initial: AssistantSettings; clone: Loaded["clone"] }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [draft, setDraft] = useState(initial);
  const [cloning, setCloning] = useState(false);
  const [playing, setPlaying] = useState("");
  const speech = useSpeech();
  const latest = useRef(draft);
  latest.current = draft;
  const ready = clone?.status === "ready";
  const name = draft.name.trim() || defaultAssistantSettings.name;
  const greeting = draft.greeting.trim() || t("subscriber.assistant.defaultGreeting", { name });
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  const save = useMutation({
    mutationFn: async (next: AssistantSettings) => (await apiRequest("PUT", KEY[0], { ...next, name: next.name.trim() || defaultAssistantSettings.name })).json() as Promise<{ settings: AssistantSettings }>,
    onSuccess: ({ settings }) => {
      queryClient.setQueryData<Loaded>(KEY, current => current && { ...current, settings });
      toast({ title: t("subscriber.assistant.saved") });
    },
    onError: (error: Error) => {
      setDraft(current => ({ ...current, voice: initial.voice }));
      toast({ title: t("common.error"), description: error.message, variant: "destructive" });
    },
  });
  // A voice is saved as soon as it is chosen. Unsaved text stays in the form.
  const chooseVoice = (voice: string) => {
    setDraft(current => ({ ...current, voice }));
    save.mutate({ ...initial, voice });
  };
  const removeClone = useMutation({
    mutationFn: () => apiRequest("DELETE", "/api/v1/me/advanced-routing/voice-clone"),
    onSuccess: async () => {
      if (latest.current.voice === "my_voice") setDraft(current => ({ ...current, voice: defaultAssistantSettings.voice }));
      await queryClient.invalidateQueries({ queryKey: KEY });
    },
    onError: (error: Error) => toast({ title: t("common.error"), description: error.message, variant: "destructive" }),
  });
  async function listen(voice: string) {
    setPlaying(voice);
    try { await speech.speak(greeting, voice); }
    catch (error) { if ((error as Error).name !== "AbortError") toast({ title: (error as Error).message || t("common.error"), variant: "destructive" }); }
    finally { setPlaying(current => current === voice ? "" : current); }
  }

  const option = (id: string, label: string, detail: string) => (
    <div key={id} className={cn("flex items-center rounded-lg border", draft.voice === id && "border-primary bg-primary/5")}>
      <button type="button" className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-l-lg px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-pressed={draft.voice === id} disabled={save.isPending} onClick={() => draft.voice !== id && chooseVoice(id)} data-testid={`button-voice-${id}`}>
        <span className={cn("flex h-5 w-5 shrink-0 items-center justify-center rounded-full border", draft.voice === id && "border-primary bg-primary text-primary-foreground")}>{draft.voice === id && <Check className="h-3 w-3" />}</span>
        <span className="min-w-0"><span className="block truncate text-sm font-medium">{label}</span><span className="block text-xs text-muted-foreground">{detail}</span></span>
      </button>
      <Button type="button" size="icon" variant="ghost" className="mr-1 h-11 w-11 shrink-0" onClick={() => void listen(id)} aria-label={t("subscriber.assistant.listen", { name: label })} data-testid={`button-listen-${id}`}>
        {playing === id ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Play className="h-4 w-4" />}
      </Button>
    </div>
  );

  return <>
    <Card>
      <CardHeader><CardTitle className="text-lg">{t("subscriber.assistant.voice")}</CardTitle><CardDescription>{t("subscriber.assistant.voiceText")}</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-3">
          {ready && option("my_voice", clone!.name, t("subscriber.assistant.mine"))}
          {!cloning && <div className="flex flex-wrap gap-2">
            <Button type="button" variant={ready ? "outline" : "default"} onClick={() => setCloning(true)} data-testid="button-clone-start"><Mic className="mr-2 h-4 w-4" />{t(ready ? "subscriber.advRouting.clone.reRecord" : "subscriber.advRouting.clone.create")}</Button>
            {clone && <AlertDialog>
              <AlertDialogTrigger asChild><Button type="button" variant="ghost" disabled={removeClone.isPending} data-testid="button-clone-delete"><Trash2 className="mr-2 h-4 w-4" />{t("common.delete")}</Button></AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader><AlertDialogTitle>{t("subscriber.assistant.deleteVoice")}</AlertDialogTitle><AlertDialogDescription>{t("subscriber.assistant.deleteVoiceText")}</AlertDialogDescription></AlertDialogHeader>
                <AlertDialogFooter><AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel><AlertDialogAction onClick={() => removeClone.mutate()}>{t("common.delete")}</AlertDialogAction></AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>}
          </div>}
          {cloning && <VoiceClonePanel onCancel={() => setCloning(false)} onCreated={async () => {
            setCloning(false);
            await queryClient.invalidateQueries({ queryKey: KEY });
            chooseVoice("my_voice");
          }} />}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">{ASSISTANT_VOICES.map(voice => option(voice.id, voice.name, t(`subscriber.assistant.v.${voice.id}`)))}</div>
      </CardContent>
    </Card>

    <Card>
      <CardHeader><CardTitle className="text-lg">{t("subscriber.assistant.setup")}</CardTitle></CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); save.mutate(draft); }}>
          <div className="space-y-2"><Label htmlFor="assistant-name">{t("subscriber.assistant.name")}</Label><Input id="assistant-name" maxLength={40} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} data-testid="input-assistant-name" /></div>
          <div className="space-y-2"><Label htmlFor="assistant-greeting">{t("subscriber.assistant.greeting")}</Label><Textarea id="assistant-greeting" rows={2} maxLength={300} value={draft.greeting} placeholder={t("subscriber.assistant.defaultGreeting", { name })} onChange={event => setDraft({ ...draft, greeting: event.target.value })} data-testid="input-assistant-greeting" /></div>
          <div className="space-y-2"><Label htmlFor="assistant-instructions">{t("subscriber.assistant.instructions")}</Label><Textarea id="assistant-instructions" rows={4} maxLength={1500} value={draft.instructions} placeholder={t("subscriber.assistant.instructionsHint")} onChange={event => setDraft({ ...draft, instructions: event.target.value })} data-testid="input-assistant-instructions" /></div>
          <Button type="submit" disabled={!dirty || save.isPending} data-testid="button-assistant-save">{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{t("common.save")}</Button>
        </form>
      </CardContent>
    </Card>

    <PracticeCall settings={{ ...draft, name }} greeting={greeting}
      prepare={async () => {
        speech.unlock();
        if (!dirty) return true;
        try { await save.mutateAsync(draft); return true; } catch { return false; }
      }}
      speak={text => speech.speak(text, draft.voice)} stopSpeaking={speech.stop} />
  </>;
}
