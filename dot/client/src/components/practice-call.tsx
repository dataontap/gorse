import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Mic, PhoneIncoming, PhoneOff, PhoneOutgoing, Plus, SendHorizontal, Square } from "lucide-react";
import type { AssistantSettings } from "@shared/voice-assistant";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";

type Direction = "inbound" | "outbound";
type Turn = { speaker: "assistant" | "person"; text: string };
type Notes = { summary: string; mood: string; tasks: { title: string; when: string }[] };
type Phase = "idle" | "ready" | "recording" | "thinking" | "speaking" | "ended";
const MAX_SPEECH_MS = 60_000;

/** A conversation with the assistant in the browser. No phone call is made. */
export function PracticeCall({ settings, greeting, prepare, speak, stopSpeaking }: {
  settings: AssistantSettings; greeting: string;
  /** Runs on the tap that starts a call: unlocks sound and saves pending edits. */
  prepare: () => Promise<boolean>;
  speak: (text: string) => Promise<void>; stopSpeaking: () => void;
}) {
  const { t, language } = useLanguage();
  const { toast } = useToast();
  const [direction, setDirection] = useState<Direction>("inbound");
  const [goal, setGoal] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [notes, setNotes] = useState<Notes | null>(null);
  const [typed, setTyped] = useState("");
  const [saved, setSaved] = useState<string[]>([]);
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  // Each call has its own number, so a late answer never lands in the next one.
  const call = useRef(0);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { end.current?.scrollIntoView?.({ block: "nearest" }); }, [turns, phase]);
  useEffect(() => () => { call.current++; release(); }, []);

  function release() {
    clearTimeout(timer.current);
    const active = recorder.current;
    recorder.current = null;
    if (active) {
      active.onstop = null;
      if (active.state !== "inactive") active.stop();
      active.stream.getTracks().forEach(track => track.stop());
    }
  }

  async function say(text: string, id: number, finished = false) {
    if (id !== call.current) return;
    setPhase("speaking");
    try { await speak(text); }
    catch { if (id === call.current) toast({ title: t("subscriber.assistant.noSound") }); }
    if (id === call.current) setPhase(finished ? "ended" : "ready");
  }

  async function exchange(history: Turn[], input: { audio?: Blob; text?: string }) {
    const id = call.current;
    setPhase("thinking");
    try {
      const form = new FormData();
      form.append("turn", JSON.stringify({
        direction, goal, language, text: input.text, history: history.slice(-30),
        localTime: new Date().toLocaleString("en-US", { dateStyle: "full", timeStyle: "short" }),
      }));
      if (input.audio) form.append("audio", input.audio, "speech");
      const res = await fetch("/api/v1/me/voice-assistant/talk", { method: "POST", credentials: "include", body: form });
      const body = await res.json().catch(() => ({}));
      if (id !== call.current) return;
      if (!res.ok) throw new Error(body.message || t("common.error"));
      setTurns([...history, ...(body.heard ? [{ speaker: "person" as const, text: body.heard }] : []), { speaker: "assistant", text: body.reply }]);
      if (body.summary || body.tasks.length) setNotes(body);
      setTyped("");
      await say(body.reply, id, body.finished);
    } catch (error) {
      if (id !== call.current) return;
      toast({ title: (error as Error).message, variant: "destructive" });
      setPhase(history.length ? "ready" : "idle");
    }
  }

  async function start() {
    const id = ++call.current;
    setPhase("thinking");
    const prepared = await prepare();
    if (id !== call.current) return;
    if (!prepared) return setPhase("idle");
    setNotes(null);
    setSaved([]);
    setTyped("");
    if (direction === "inbound") {
      setTurns([{ speaker: "assistant", text: greeting }]);
      void say(greeting, id);
    } else {
      setTurns([]);
      void exchange([], {});
    }
  }

  function hangUp() {
    call.current++;
    release();
    stopSpeaking();
    setPhase("ended");
  }

  async function record() {
    stopSpeaking();
    const id = call.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (id !== call.current) return stream.getTracks().forEach(track => track.stop());
      const type = ["audio/webm", "audio/mp4"].find(mime => MediaRecorder.isTypeSupported(mime));
      const active = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      const chunks: Blob[] = [];
      active.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      active.onstop = () => {
        release();
        void exchange(turns, { audio: new Blob(chunks, { type: active.mimeType || type }) });
      };
      recorder.current = active;
      active.start();
      setPhase("recording");
      timer.current = setTimeout(() => { if (active.state !== "inactive") active.stop(); }, MAX_SPEECH_MS);
    } catch {
      release();
      toast({ title: t("subscriber.assistant.micFailed"), variant: "destructive" });
      setPhase("ready");
    }
  }

  async function saveTask(task: Notes["tasks"][number]) {
    try {
      await apiRequest("POST", "/api/v1/me/connectivity-events", {
        kind: "scheduled_call", triggerType: "time", scheduleMode: "one_time", status: "draft",
        title: task.title, details: { purpose: [task.when, notes?.summary].filter(Boolean).join(" · ") },
      });
      setSaved(current => [...current, task.title]);
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/connectivity-events"] });
      toast({ title: t("subscriber.assistant.taskSaved") });
    } catch (error) {
      toast({ title: (error as Error).message, variant: "destructive" });
    }
  }

  const live = !["idle", "ended"].includes(phase);
  const busy = phase === "thinking" || phase === "speaking";
  return (
    <Card data-testid="card-practice-call">
      <CardHeader>
        <CardTitle className="text-lg">{t("subscriber.assistant.try")}</CardTitle>
        <CardDescription>{t(direction === "inbound" ? "subscriber.assistant.tryIn" : "subscriber.assistant.tryOut")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-2" role="group" aria-label={t("subscriber.assistant.try")}>
          {(["inbound", "outbound"] as const).map(value => {
            const Icon = value === "inbound" ? PhoneIncoming : PhoneOutgoing;
            return (
              <Button key={value} type="button" variant={direction === value ? "secondary" : "outline"} aria-pressed={direction === value} disabled={live}
                className="h-auto min-h-11 whitespace-normal" onClick={() => { setDirection(value); setTurns([]); setNotes(null); setPhase("idle"); }} data-testid={`button-practice-${value}`}>
                <Icon className="mr-2 h-4 w-4 shrink-0" />{t(value === "inbound" ? "subscriber.assistant.in" : "subscriber.assistant.out")}
              </Button>
            );
          })}
        </div>

        {direction === "outbound" && !live && (
          <div className="space-y-2">
            <Label htmlFor="practice-goal">{t("subscriber.assistant.goal")}</Label>
            <Input id="practice-goal" maxLength={300} value={goal} placeholder={t("subscriber.assistant.goalHint")} onChange={event => setGoal(event.target.value)} data-testid="input-practice-goal" />
          </div>
        )}

        {!live && (
          <Button type="button" size="lg" className="w-full sm:w-auto" onClick={() => void start()} disabled={direction === "outbound" && !goal.trim()} data-testid="button-practice-start">
            {t(phase === "ended" ? "subscriber.assistant.again" : "subscriber.assistant.start")}
          </Button>
        )}

        {(live || turns.length > 0) && (
          <div className="grid gap-4 md:grid-cols-2">
            <section className="space-y-3">
              <h3 className="text-sm font-medium">{t("subscriber.assistant.transcript")}</h3>
              <div className="max-h-80 space-y-3 overflow-y-auto rounded-lg border p-3" aria-live="polite" data-testid="practice-transcript">
                {turns.map((turn, index) => (
                  <div key={index} className={cn("max-w-[90%] rounded-lg px-3 py-2 text-sm [overflow-wrap:anywhere]", turn.speaker === "person" ? "ml-auto bg-primary text-primary-foreground" : "bg-muted")}>
                    <div className="text-xs opacity-80">{turn.speaker === "person" ? t("subscriber.assistant.you") : settings.name}</div>
                    {turn.text}
                  </div>
                ))}
                {busy && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />{phase === "thinking" ? t("subscriber.assistant.thinking") : t("subscriber.assistant.speaking", { name: settings.name })}</p>}
                <div ref={end} />
              </div>
              {live && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    {phase === "recording" ? (
                      <Button type="button" size="lg" variant="destructive" onClick={() => recorder.current?.stop()} data-testid="button-practice-send"><Square className="mr-2 h-4 w-4" />{t("subscriber.assistant.send")}</Button>
                    ) : (
                      <Button type="button" size="lg" onClick={() => void record()} disabled={busy} data-testid="button-practice-speak"><Mic className="mr-2 h-4 w-4" />{t("subscriber.assistant.speak")}</Button>
                    )}
                    <Button type="button" size="lg" variant="outline" onClick={hangUp} data-testid="button-practice-end"><PhoneOff className="mr-2 h-4 w-4" />{t("subscriber.assistant.end")}</Button>
                  </div>
                  <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (typed.trim() && phase === "ready") void exchange(turns, { text: typed.trim() }); }}>
                    <Input value={typed} maxLength={1000} onChange={event => setTyped(event.target.value)} placeholder={t("subscriber.assistant.type")} aria-label={t("subscriber.assistant.type")} data-testid="input-practice-text" />
                    <Button type="submit" size="icon" variant="outline" className="shrink-0" disabled={!typed.trim() || phase !== "ready"} aria-label={t("subscriber.assistant.sendText")} data-testid="button-practice-text"><SendHorizontal className="h-4 w-4" /></Button>
                  </form>
                </div>
              )}
            </section>
            <section className="space-y-3" data-testid="practice-notes">
              <h3 className="text-sm font-medium">{t("subscriber.assistant.notes")}</h3>
              <div className="space-y-3 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
                {!notes ? <p className="text-muted-foreground">{t("subscriber.assistant.notesEmpty")}</p> : <>
                  <Badge variant="outline">{t(`subscriber.assistant.mood.${notes.mood}`)}</Badge>
                  {notes.summary && <p>{notes.summary}</p>}
                  {notes.tasks.length > 0 && <div className="space-y-2">
                    <h4 className="font-medium">{t("subscriber.assistant.followUps")}</h4>
                    {notes.tasks.map(task => (
                      <div key={task.title} className="flex items-center justify-between gap-3">
                        <div className="min-w-0"><div>{task.title}</div>{task.when && <div className="text-xs text-muted-foreground">{task.when}</div>}</div>
                        <Button type="button" size="sm" variant="outline" disabled={saved.includes(task.title)} onClick={() => void saveTask(task)} aria-label={`${t("subscriber.assistant.saveTask")}: ${task.title}`}>
                          {saved.includes(task.title) ? <Check className="h-4 w-4" /> : <><Plus className="mr-1 h-4 w-4" />{t("subscriber.assistant.saveTask")}</>}
                        </Button>
                      </div>
                    ))}
                  </div>}
                </>}
              </div>
            </section>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
