import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2, Mic, Square, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";

// Public-domain reading passage shown while recording (Kenneth Grahame,
// "The Wind in the Willows", 1908 — public domain).
const READING_PASSAGE = `The Mole had been working very hard all the morning, spring-cleaning his little home. First with brooms, then with dusters; then on ladders and steps and chairs, with a brush and a pail of whitewash; till he had dust in his throat and eyes, and splashes of whitewash all over his black fur, and an aching back and weary arms. Spring was moving in the air above and in the earth below and around him, penetrating even his dark and lowly little house with its spirit of divine discontent and longing. It was small wonder, then, that he suddenly flung down his brush on the floor, said "Bother!" and "O blow!" and also "Hang spring-cleaning!" and bolted out of the house without even waiting to put on his coat. Something up above was calling him imperiously, and he made for the steep little tunnel which answered in his case to the gravelled carriage-drive owned by animals whose residences are nearer to the sun and air. So he scraped and scratched and scrabbled and scrooged and then he scrooged again and scrabbled and scratched and scraped, working busily with his little paws and muttering to himself, "Up we go! Up we go!" till at last, pop! his snout came out into the sunlight, and he found himself rolling in the warm grass of a great meadow.`;

const MIN_RECORD_SECONDS = 60;
const MAX_RECORD_SECONDS = 180;

/** Record or upload the customer's own voice and create a clone of it. */
export function VoiceClonePanel({ onCreated, onCancel }: { onCreated: () => void; onCancel: () => void }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [cloneName, setCloneName] = useState("");
  const [cloneConsent, setCloneConsent] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<BlobPart[]>([]);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordSecondsRef = useRef(0);

  useEffect(() => {
    return () => {
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      const rec = mediaRecorderRef.current;
      if (rec && rec.state !== "inactive") rec.stop();
      rec?.stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, []);

  async function startRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
          ? "audio/mp4"
          : "";
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recordChunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) recordChunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(recordChunksRef.current, { type: rec.mimeType || "audio/webm" });
        setRecordedBlob(blob);
        setRecording(false);
        if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      };
      mediaRecorderRef.current = rec;
      setRecordedBlob(null);
      setUploadFile(null);
      setRecordSeconds(0);
      recordSecondsRef.current = 0;
      setRecording(true);
      rec.start(1000);
      const startedAt = Date.now();
      // Timers slow down in the background, so measure the real time.
      recordTimerRef.current = setInterval(() => {
        recordSecondsRef.current = Math.floor((Date.now() - startedAt) / 1000);
        setRecordSeconds(recordSecondsRef.current);
        if (recordSecondsRef.current >= MAX_RECORD_SECONDS) stopRecording();
      }, 1000);
    } catch {
      toast({
        title: t("common.error"),
        description: t("subscriber.advRouting.clone.micDenied"),
        variant: "destructive",
      });
    }
  }

  function stopRecording() {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") rec.stop();
    if (recordTimerRef.current) clearInterval(recordTimerRef.current);
  }

  function discardRecording() {
    setRecordedBlob(null);
    setRecordSeconds(0);
    recordSecondsRef.current = 0;
  }

  const createCloneMutation = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      if (uploadFile) fd.append("audio", uploadFile, uploadFile.name);
      else if (recordedBlob) fd.append("audio", recordedBlob, `recording.${recordedBlob.type.includes("mp4") ? "m4a" : "webm"}`);
      fd.append("name", cloneName.trim() || t("subscriber.advRouting.clone.namePlaceholder"));
      fd.append("consent", String(cloneConsent));
      const res = await fetch("/api/v1/me/advanced-routing/voice-clone", { method: "POST", credentials: "include", body: fd });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.code === "voice_not_verified" ? t("subscriber.assistant.voiceNotVerified") : body.message || t("subscriber.advRouting.clone.createFailed"));
    },
    onSuccess: () => {
      toast({ title: t("subscriber.advRouting.clone.createdTitle") });
      onCreated();
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });
  const canSubmitClone = cloneConsent && !recording && !createCloneMutation.isPending &&
    (!!uploadFile || (!!recordedBlob && recordSeconds >= MIN_RECORD_SECONDS));

  return (
                    <div className="rounded-lg border p-4 space-y-4" data-testid="clone-panel">
                      <div>
                        <h3 className="font-medium">{t("subscriber.advRouting.clone.panelTitle")}</h3>
                        <p className="text-sm text-muted-foreground mt-1">{t("subscriber.assistant.cloneHelp")}</p>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="clone-name">{t("subscriber.advRouting.clone.nameLabel")}</Label>
                        <Input id="clone-name" value={cloneName} maxLength={60} placeholder={t("subscriber.advRouting.clone.namePlaceholder")} onChange={(e) => setCloneName(e.target.value)} data-testid="input-clone-name" />
                      </div>
                      {/* Reading passage */}
                      <div className="rounded-md bg-muted/50 p-3 max-h-48 overflow-y-auto">
                        <p className="text-xs font-medium mb-1">
                          {t("subscriber.advRouting.clone.passageTitle")}
                        </p>
                        <p className="text-sm leading-relaxed whitespace-pre-line">
                          {READING_PASSAGE}
                        </p>
                        <p className="text-xs text-muted-foreground mt-2 italic">
                          {t("subscriber.advRouting.clone.passageAttribution")}
                        </p>
                      </div>

                      {/* Recorder */}
                      <div className="flex items-center gap-3 flex-wrap">
                        {!recording ? (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={startRecording}
                            disabled={createCloneMutation.isPending}
                            data-testid="button-clone-record"
                          >
                            <Mic className="h-4 w-4 mr-2 text-rose-500" />
                            {recordedBlob
                              ? t("subscriber.advRouting.clone.reRecord")
                              : t("subscriber.advRouting.clone.record")}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="destructive"
                            onClick={stopRecording}
                            data-testid="button-clone-stop"
                          >
                            <Square className="h-4 w-4 mr-2" />
                            {t("subscriber.advRouting.clone.stop")}
                          </Button>
                        )}
                        {(recording || recordedBlob) && (
                          <span
                            className={`text-sm tabular-nums ${
                              recording ? "text-rose-500 font-medium" : "text-muted-foreground"
                            }`}
                            data-testid="text-clone-timer"
                          >
                            {Math.floor(recordSeconds / 60)}:
                            {String(recordSeconds % 60).padStart(2, "0")} /{" "}
                            {Math.floor(MIN_RECORD_SECONDS / 60)}:
                            {String(MIN_RECORD_SECONDS % 60).padStart(2, "0")}{" "}
                            {t("subscriber.advRouting.clone.minLabel")}
                          </span>
                        )}
                        {recordedBlob && !recording && recordSeconds < MIN_RECORD_SECONDS && (
                          <span className="text-xs text-destructive">
                            {t("subscriber.advRouting.clone.tooShort")}
                          </span>
                        )}
                        {recordedBlob && !recording && recordSeconds >= MIN_RECORD_SECONDS && (
                          <Badge className="bg-emerald-500/10 text-emerald-600 border-emerald-500/20">
                            {t("subscriber.advRouting.clone.recordingReady")}
                          </Badge>
                        )}
                      </div>

                      {/* OR upload */}
                      <div className="space-y-2">
                        <Label className="text-xs text-muted-foreground">
                          {t("subscriber.advRouting.clone.orUpload")}
                        </Label>
                        <div className="flex items-center gap-3 flex-wrap">
                          <Input
                            type="file"
                            accept="audio/*"
                            className="max-w-xs"
                            onChange={(e) => {
                              const f = e.target.files?.[0] || null;
                              setUploadFile(f);
                              if (f) discardRecording();
                            }}
                            data-testid="input-clone-file"
                          />
                          {uploadFile && (
                            <span className="text-xs text-muted-foreground flex items-center gap-1">
                              <Upload className="h-3 w-3" />
                              {uploadFile.name}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Consent */}
                      <label className="flex items-start gap-2 text-sm cursor-pointer">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={cloneConsent}
                          onChange={(e) => setCloneConsent(e.target.checked)}
                          data-testid="checkbox-clone-consent"
                        />
                        <span className="text-xs text-muted-foreground">
                          {t("subscriber.advRouting.clone.consent")}
                        </span>
                      </label>

                      <div className="flex flex-wrap items-center gap-3">
                        <Button type="button" onClick={() => createCloneMutation.mutate()} disabled={!canSubmitClone} data-testid="button-clone-submit">
                          {createCloneMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                          {createCloneMutation.isPending ? t("subscriber.advRouting.clone.creating") : t("subscriber.advRouting.clone.submit")}
                        </Button>
                        <Button type="button" variant="ghost" onClick={onCancel} disabled={createCloneMutation.isPending} data-testid="button-clone-cancel">
                          {t("common.cancel")}
                        </Button>
                      </div>
                    </div>
  );
}
