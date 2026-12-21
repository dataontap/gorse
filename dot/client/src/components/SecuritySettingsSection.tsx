// Task #549: Step-up security section on the subscriber Settings page.
//
// Sensitive settings (recovery configuration, real geolocation) are locked
// behind a short-lived elevated window. The user unlocks it via an email
// one-time code (baseline) or, when their account has registered eSIM auth
// keys, a device-signed JWS challenge (high assurance). The elevation lives
// server-side on the session (30 min) and dies on logout.
import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  ShieldCheck,
  Shield,
  Lock,
  Unlock,
  Mail,
  Smartphone,
  MapPin,
  Loader2,
  CheckCircle2,
  Radio,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useCountdown } from "@/hooks/use-countdown";

const BASE = "/api/v1/me/security";

interface StepUpStatus {
  elevated: boolean;
  expiresAt: number | null;
  method: string | null;
  methods: { emailOtp: boolean; esim: boolean };
  sensorSignal: { active: boolean; lastConnected?: string; networkType?: string };
}

interface RecoveryConfig {
  backupEmail: string | null;
  backupEmailVerified: boolean;
  backupPhone: string | null;
  backupPhoneVerified: boolean;
}

// ---------------------------------------------------------------------------
// Step-up verification dialog
// ---------------------------------------------------------------------------
function StepUpDialog({
  open,
  onOpenChange,
  status,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  status: StepUpStatus;
}) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [mode, setMode] = useState<"pick" | "email" | "esim">("pick");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [nonce, setNonce] = useState<string | null>(null);
  const [jws, setJws] = useState("");

  const reset = () => {
    setMode("pick");
    setCode("");
    setSentTo(null);
    setDevCode(null);
    setNonce(null);
    setJws("");
  };

  const onSuccess = async () => {
    await queryClient.invalidateQueries({ queryKey: [`${BASE}/step-up/status`] });
    toast({ title: t("security.stepUp.unlocked") });
    onOpenChange(false);
    reset();
  };

  const startEmail = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `${BASE}/step-up/email/start`, {});
      return res.json();
    },
    onSuccess: (data: any) => {
      setSentTo(data.sentTo ?? null);
      setDevCode(data.devCode ?? null);
      setMode("email");
    },
    onError: (e: Error) =>
      toast({ title: t("common.error"), description: e.message, variant: "destructive" }),
  });

  const verifyEmail = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `${BASE}/step-up/email/verify`, { code });
      return res.json();
    },
    onSuccess,
    onError: (e: Error) =>
      toast({ title: t("common.error"), description: e.message, variant: "destructive" }),
  });

  const startEsim = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `${BASE}/step-up/esim/challenge`, {});
      return res.json();
    },
    onSuccess: (data: any) => {
      setNonce(data.nonce);
      setMode("esim");
    },
    onError: (e: Error) =>
      toast({ title: t("common.error"), description: e.message, variant: "destructive" }),
  });

  const verifyEsim = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `${BASE}/step-up/esim/verify`, { jws: jws.trim() });
      return res.json();
    },
    onSuccess,
    onError: (e: Error) =>
      toast({ title: t("common.error"), description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) reset();
      }}
    >
      <DialogContent data-testid="dialog-step-up">
        <DialogHeader>
          <DialogTitle>{t("security.stepUp.title")}</DialogTitle>
          <DialogDescription>{t("security.stepUp.desc")}</DialogDescription>
        </DialogHeader>

        {mode === "pick" && (
          <div className="space-y-3">
            <button
              className="w-full flex items-start gap-3 rounded-md border p-3 text-left hover-elevate"
              onClick={() => startEmail.mutate()}
              disabled={startEmail.isPending}
              data-testid="button-method-email"
            >
              <Mail className="h-5 w-5 mt-0.5 text-muted-foreground" />
              <div>
                <div className="font-medium flex items-center gap-2">
                  {t("security.stepUp.emailMethod")}
                  {startEmail.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                </div>
                <div className="text-sm text-muted-foreground">{t("security.stepUp.emailMethodDesc")}</div>
              </div>
            </button>
            <button
              className="w-full flex items-start gap-3 rounded-md border p-3 text-left hover-elevate disabled:opacity-50"
              onClick={() => startEsim.mutate()}
              disabled={!status.methods.esim || startEsim.isPending}
              data-testid="button-method-esim"
            >
              <Smartphone className="h-5 w-5 mt-0.5 text-muted-foreground" />
              <div>
                <div className="font-medium flex items-center gap-2">
                  {t("security.stepUp.esimMethod")}
                  <Badge variant="secondary">{t("security.stepUp.highAssurance")}</Badge>
                  {startEsim.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                </div>
                <div className="text-sm text-muted-foreground">
                  {status.methods.esim
                    ? t("security.stepUp.esimMethodDesc")
                    : t("security.stepUp.esimUnavailable")}
                </div>
              </div>
            </button>
            {status.sensorSignal.active && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground rounded-md bg-muted p-2">
                <Radio className="h-4 w-4 text-green-600" />
                {t("security.stepUp.sensorActive")}
              </div>
            )}
          </div>
        )}

        {mode === "email" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {t("security.stepUp.codeSentTo", { email: sentTo ?? "" })}
            </p>
            {devCode && (
              <p className="text-xs rounded-md bg-muted p-2 font-mono" data-testid="text-dev-code">
                {t("security.stepUp.devCode")}: {devCode}
              </p>
            )}
            <div>
              <Label htmlFor="step-up-code">{t("security.stepUp.codeLabel")}</Label>
              <Input
                id="step-up-code"
                className="mt-1.5 font-mono tracking-widest"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                data-testid="input-step-up-code"
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setMode("pick")}>
                {t("common.back")}
              </Button>
              <Button
                onClick={() => verifyEmail.mutate()}
                disabled={code.length !== 6 || verifyEmail.isPending}
                data-testid="button-verify-email-code"
              >
                {verifyEmail.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                {t("security.stepUp.verify")}
              </Button>
            </DialogFooter>
          </div>
        )}

        {mode === "esim" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{t("security.stepUp.esimInstructions")}</p>
            <div>
              <Label>{t("security.stepUp.challengeNonce")}</Label>
              <p className="mt-1 rounded-md bg-muted p-2 font-mono text-xs break-all" data-testid="text-esim-nonce">
                {nonce}
              </p>
            </div>
            <div>
              <Label htmlFor="esim-jws">{t("security.stepUp.jwsLabel")}</Label>
              <Textarea
                id="esim-jws"
                className="mt-1.5 font-mono text-xs"
                rows={4}
                value={jws}
                onChange={(e) => setJws(e.target.value)}
                data-testid="input-esim-jws"
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setMode("pick")}>
                {t("common.back")}
              </Button>
              <Button
                onClick={() => verifyEsim.mutate()}
                disabled={jws.trim().length < 20 || verifyEsim.isPending}
                data-testid="button-verify-esim"
              >
                {verifyEsim.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                {t("security.stepUp.verify")}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Recovery configuration (visible only while elevated)
// ---------------------------------------------------------------------------
function RecoveryCard() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const recoveryQuery = useQuery<RecoveryConfig>({ queryKey: [`${BASE}/recovery`] });

  const [emailDraft, setEmailDraft] = useState("");
  const [phoneDraft, setPhoneDraft] = useState("");
  const [pending, setPending] = useState<null | { kind: "email" | "phone"; sentTo: string; devCode?: string }>(null);
  const [code, setCode] = useState("");

  const startChange = useMutation({
    mutationFn: async (input: { kind: "email" | "phone"; value: string }) => {
      const path = input.kind === "email" ? `${BASE}/recovery/backup-email` : `${BASE}/recovery/backup-phone`;
      const body = input.kind === "email" ? { email: input.value } : { phone: input.value };
      const res = await apiRequest("POST", path, body);
      return { kind: input.kind, data: await res.json() };
    },
    onSuccess: ({ kind, data }) => {
      setPending({ kind, sentTo: data.sentTo, devCode: data.devCode });
      setCode("");
    },
    onError: (e: Error) =>
      toast({ title: t("common.error"), description: e.message, variant: "destructive" }),
  });

  const verifyChange = useMutation({
    mutationFn: async () => {
      if (!pending) throw new Error("No pending verification");
      const path =
        pending.kind === "email"
          ? `${BASE}/recovery/backup-email/verify`
          : `${BASE}/recovery/backup-phone/verify`;
      const res = await apiRequest("POST", path, { code });
      return res.json();
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [`${BASE}/recovery`] });
      toast({ title: t("security.recovery.updated") });
      setPending(null);
      setCode("");
      setEmailDraft("");
      setPhoneDraft("");
    },
    onError: (e: Error) =>
      toast({ title: t("common.error"), description: e.message, variant: "destructive" }),
  });

  if (recoveryQuery.isLoading) return <Skeleton className="h-48 w-full" />;
  const r = recoveryQuery.data;

  return (
    <Card data-testid="card-recovery">
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-muted-foreground" />
          <CardTitle>{t("security.recovery.title")}</CardTitle>
        </div>
        <CardDescription>{t("security.recovery.desc")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label>{t("security.recovery.backupEmail")}</Label>
            {r?.backupEmail && (
              <Badge variant={r.backupEmailVerified ? "default" : "secondary"} data-testid="badge-backup-email">
                {r.backupEmailVerified ? (
                  <span className="flex items-center gap-1">
                    <CheckCircle2 className="h-3 w-3" /> {t("security.recovery.verified")}
                  </span>
                ) : (
                  t("security.recovery.unverified")
                )}
              </Badge>
            )}
          </div>
          {r?.backupEmail && (
            <p className="text-sm text-muted-foreground" data-testid="text-backup-email">{r.backupEmail}</p>
          )}
          <div className="flex gap-2">
            <Input
              type="email"
              placeholder={t("security.recovery.newBackupEmail")}
              value={emailDraft}
              onChange={(e) => setEmailDraft(e.target.value)}
              data-testid="input-backup-email"
            />
            <Button
              variant="outline"
              onClick={() => startChange.mutate({ kind: "email", value: emailDraft.trim() })}
              disabled={!emailDraft.trim() || startChange.isPending}
              data-testid="button-change-backup-email"
            >
              {startChange.isPending && startChange.variables?.kind === "email" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
              )}
              {t("security.recovery.change")}
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label>{t("security.recovery.backupPhone")}</Label>
            {r?.backupPhone && (
              <Badge variant={r.backupPhoneVerified ? "default" : "secondary"} data-testid="badge-backup-phone">
                {r.backupPhoneVerified ? (
                  <span className="flex items-center gap-1">
                    <CheckCircle2 className="h-3 w-3" /> {t("security.recovery.verified")}
                  </span>
                ) : (
                  t("security.recovery.unverified")
                )}
              </Badge>
            )}
          </div>
          {r?.backupPhone && (
            <p className="text-sm text-muted-foreground" data-testid="text-backup-phone">{r.backupPhone}</p>
          )}
          <div className="flex gap-2">
            <Input
              type="tel"
              placeholder={t("security.recovery.newBackupPhone")}
              value={phoneDraft}
              onChange={(e) => setPhoneDraft(e.target.value)}
              data-testid="input-backup-phone"
            />
            <Button
              variant="outline"
              onClick={() => startChange.mutate({ kind: "phone", value: phoneDraft.trim() })}
              disabled={!phoneDraft.trim() || startChange.isPending}
              data-testid="button-change-backup-phone"
            >
              {startChange.isPending && startChange.variables?.kind === "phone" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
              )}
              {t("security.recovery.change")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t("security.recovery.phoneCodeNote")}</p>
        </div>

        {pending && (
          <div className="rounded-md border p-3 space-y-3" data-testid="panel-recovery-verify">
            <p className="text-sm">{t("security.stepUp.codeSentTo", { email: pending.sentTo })}</p>
            {pending.devCode && (
              <p className="text-xs rounded-md bg-muted p-2 font-mono" data-testid="text-recovery-dev-code">
                {t("security.stepUp.devCode")}: {pending.devCode}
              </p>
            )}
            <div className="flex gap-2">
              <Input
                className="font-mono tracking-widest"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                data-testid="input-recovery-code"
              />
              <Button
                onClick={() => verifyChange.mutate()}
                disabled={code.length !== 6 || verifyChange.isPending}
                data-testid="button-verify-recovery"
              >
                {verifyChange.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                {t("security.stepUp.verify")}
              </Button>
              <Button variant="ghost" onClick={() => setPending(null)}>
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Real geolocation (visible only while elevated)
// ---------------------------------------------------------------------------
function GeolocationCard() {
  const { t } = useLanguage();
  const geoQuery = useQuery<any>({ queryKey: [`${BASE}/geolocation`] });

  if (geoQuery.isLoading) return <Skeleton className="h-40 w-full" />;
  const g = geoQuery.data;

  return (
    <Card data-testid="card-geolocation">
      <CardHeader>
        <div className="flex items-center gap-2">
          <MapPin className="h-5 w-5 text-muted-foreground" />
          <CardTitle>{t("security.geo.title")}</CardTitle>
        </div>
        <CardDescription>{t("security.geo.desc")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {g?.devicePosition ? (
          <div data-testid="text-device-position">
            <span className="font-medium">{t("security.geo.devicePosition")}: </span>
            {g.devicePosition.lat.toFixed(5)}, {g.devicePosition.lon.toFixed(5)}
            {g.devicePosition.at && (
              <span className="text-muted-foreground"> · {new Date(g.devicePosition.at).toLocaleString()}</span>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground">{t("security.geo.noDevicePosition")}</p>
        )}
        {g?.networkLocation && (g.networkLocation.city || g.networkLocation.region) && (
          <div data-testid="text-network-location">
            <span className="font-medium">{t("security.geo.networkLocation")}: </span>
            {[g.networkLocation.city, g.networkLocation.region, g.networkLocation.country]
              .filter(Boolean)
              .join(", ")}
          </div>
        )}
        {g?.ipLocation && (g.ipLocation.city || g.ipLocation.country) && (
          <div data-testid="text-ip-location">
            <span className="font-medium">{t("security.geo.ipLocation")}: </span>
            {[g.ipLocation.city, g.ipLocation.country].filter(Boolean).join(", ")}
            {g.ipLocation.isp && <span className="text-muted-foreground"> · {g.ipLocation.isp}</span>}
          </div>
        )}
        <div className="flex items-center gap-2 text-muted-foreground" data-testid="text-sensor-signal">
          <Radio className={`h-4 w-4 ${g?.sensorSignal?.active ? "text-green-600" : ""}`} />
          {g?.sensorSignal?.active
            ? t("security.geo.sensorOnline", { network: g.sensorSignal.networkType ?? "" })
            : t("security.geo.sensorOffline")}
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Section root
// ---------------------------------------------------------------------------
export function SecuritySettingsSection() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);

  const statusQuery = useQuery<StepUpStatus>({
    queryKey: [`${BASE}/step-up/status`],
    refetchInterval: 60_000,
  });
  const status = statusQuery.data;
  const countdown = useCountdown(status?.elevated ? status.expiresAt : null);

  // When the countdown hits zero, refresh status so the UI re-locks.
  useEffect(() => {
    if (status?.elevated && countdown === "0:00") {
      queryClient.invalidateQueries({ queryKey: [`${BASE}/step-up/status`] });
    }
  }, [countdown, status?.elevated]);

  const lockNow = useMutation({
    mutationFn: async () => apiRequest("POST", `${BASE}/step-up/clear`, {}),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [`${BASE}/step-up/status`] });
      toast({ title: t("security.stepUp.locked") });
    },
  });

  if (statusQuery.isLoading || !status) return <Skeleton className="h-64 w-full" />;

  return (
    <div className="space-y-4">
      <Card data-testid="card-step-up-status">
        <CardHeader>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              {status.elevated ? (
                <Unlock className="h-5 w-5 text-green-600" />
              ) : (
                <Lock className="h-5 w-5 text-muted-foreground" />
              )}
              <CardTitle>{t("security.title")}</CardTitle>
            </div>
            {status.elevated ? (
              <div className="flex items-center gap-2">
                <Badge variant="default" data-testid="badge-elevated">
                  {t("security.stepUp.unlockedFor", { time: countdown ?? "" })}
                </Badge>
                <Button size="sm" variant="outline" onClick={() => lockNow.mutate()} data-testid="button-lock-now">
                  {t("security.stepUp.lockNow")}
                </Button>
              </div>
            ) : (
              <Button size="sm" onClick={() => setDialogOpen(true)} data-testid="button-unlock">
                <Shield className="h-3.5 w-3.5 mr-1.5" />
                {t("security.stepUp.unlock")}
              </Button>
            )}
          </div>
          <CardDescription>
            {status.elevated
              ? t("security.elevatedDesc", { method: status.method === "esim" ? "eSIM" : t("security.stepUp.emailMethod") })
              : t("security.lockedDesc")}
          </CardDescription>
        </CardHeader>
      </Card>

      {status.elevated ? (
        <>
          <RecoveryCard />
          <GeolocationCard />
        </>
      ) : (
        <Card className="border-dashed" data-testid="card-locked-placeholder">
          <CardContent className="py-10 text-center text-muted-foreground">
            <Lock className="h-8 w-8 mx-auto mb-3 opacity-50" />
            <p>{t("security.lockedPlaceholder")}</p>
          </CardContent>
        </Card>
      )}

      <StepUpDialog open={dialogOpen} onOpenChange={setDialogOpen} status={status} />
    </div>
  );
}
