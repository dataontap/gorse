import { useState, useRef, useEffect } from "react";
import { useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { ThemeToggle } from "@/components/ThemeToggle";
import { LanguageSelector } from "@/components/LanguageSelector";
import { PaygOfferBanner } from "@/components/PaygOfferBanner";
import { isValidCurp, normalizeCurp, CURP_FORMAT_MESSAGE } from "@shared/curp";
import {
  IdCard,
  Loader2,
  ShieldAlert,
  Phone,
  SendHorizontal,
  Lock,
  Ban,
  CheckCircle2,
} from "lucide-react";

interface CurpLine {
  id: string;
  lineStatus: string;
  planName: string | null;
  country: string;
  phoneNumber: string | null;
  iccid: string | null;
}

interface LookupResult {
  found: boolean;
  message?: string;
  recordId?: string;
  holderName?: string;
  needsCpniAck?: boolean;
  revealed?: boolean;
  lineCount?: number;
  lines?: CurpLine[];
}

type ChatItem =
  | { kind: "bot"; text: string }
  | { kind: "user"; text: string }
  | { kind: "result"; result: LookupResult };

function statusBadge(status: string) {
  const map: Record<string, { label: string; className: string }> = {
    active: { label: "Active", className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" },
    suspended: { label: "Suspended", className: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" },
    deactivation_requested: { label: "Deactivation requested", className: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200" },
    deactivated: { label: "Deactivated", className: "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200" },
  };
  const v = map[status] ?? { label: status, className: "bg-muted text-muted-foreground" };
  return <Badge variant="secondary" className={v.className}>{v.label}</Badge>;
}

export default function CurpLookup() {
  const { toast } = useToast();
  const [curp, setCurp] = useState("");
  const [name, setName] = useState("");
  const [result, setResult] = useState<LookupResult | null>(null);
  const [chat, setChat] = useState<ChatItem[]>([
    {
      kind: "bot",
      text: "Hi! Enter your 18-character CURP and the name on the account, and I'll show the wireless lines registered to it.",
    },
  ]);
  const [deactivateFor, setDeactivateFor] = useState<CurpLine | null>(null);
  const [reason, setReason] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [chat, result]);

  const lookupMutation = useMutation({
    mutationFn: (payload: { curp: string; name?: string }) =>
      apiRequest("POST", "/api/curp/lookup", payload).then((r) => r.json() as Promise<LookupResult>),
    onSuccess: (data) => {
      setResult(data);
      setChat((c) => [
        ...c,
        data.found
          ? { kind: "bot", text: `Found ${data.lineCount} line(s) registered to this CURP. Details are hidden until you acknowledge CPNI access.` }
          : { kind: "bot", text: data.message || "No lines found." },
        ...(data.found ? [{ kind: "result", result: data } as ChatItem] : []),
      ]);
    },
    onError: (err: Error) => {
      toast({ title: "Lookup failed", description: err.message, variant: "destructive" });
      setChat((c) => [...c, { kind: "bot", text: err.message }]);
    },
  });

  const ackMutation = useMutation({
    mutationFn: (recordId: string) =>
      apiRequest("POST", "/api/curp/cpni-ack", { recordId }).then((r) => r.json()),
    onSuccess: (data) => {
      setResult((prev) =>
        prev ? { ...prev, revealed: true, needsCpniAck: false, lines: data.lines } : prev,
      );
      setChat((c) =>
        c.map((item) =>
          item.kind === "result"
            ? { kind: "result", result: { ...item.result, revealed: true, needsCpniAck: false, lines: data.lines } }
            : item,
        ),
      );
      toast({ title: "CPNI acknowledged", description: "Full line details are now visible." });
    },
    onError: (err: Error) =>
      toast({ title: "Could not acknowledge CPNI", description: err.message, variant: "destructive" }),
  });

  const deactivateMutation = useMutation({
    mutationFn: (payload: { lineId: string; reason?: string }) =>
      apiRequest("POST", "/api/curp/deactivation-requests", payload).then((r) => r.json()),
    onSuccess: () => {
      toast({ title: "Request submitted", description: "Your deactivation request is pending review." });
      if (deactivateFor) {
        const updateStatus = (l: CurpLine) =>
          l.id === deactivateFor.id ? { ...l, lineStatus: "deactivation_requested" } : l;
        setResult((prev) => (prev ? { ...prev, lines: prev.lines?.map(updateStatus) } : prev));
        setChat((c) =>
          c.map((item) =>
            item.kind === "result"
              ? { kind: "result", result: { ...item.result, lines: item.result.lines?.map(updateStatus) } }
              : item,
          ),
        );
      }
      setDeactivateFor(null);
      setReason("");
    },
    onError: (err: Error) =>
      toast({ title: "Request failed", description: err.message, variant: "destructive" }),
  });

  const submit = () => {
    const normalized = normalizeCurp(curp);
    if (!isValidCurp(normalized)) {
      toast({ title: "Invalid CURP", description: CURP_FORMAT_MESSAGE, variant: "destructive" });
      return;
    }
    if (!name.trim()) {
      toast({
        title: "Name required",
        description: "Enter the name on the account so we can match it to the CURP.",
        variant: "destructive",
      });
      return;
    }
    setChat((c) => [
      ...c,
      { kind: "user", text: `${normalized} (${name.trim()})` },
    ]);
    setResult(null);
    lookupMutation.mutate({ curp: normalized, name: name.trim() });
  };

  const exitPreview = useMutation({
    mutationFn: () => apiRequest("DELETE", "/api/auth/role-view"),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      window.location.href = "/";
    },
  });

  const renderLines = (r: LookupResult) => (
    <div className="space-y-3">
      {!r.revealed && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-3 text-sm text-amber-900 dark:text-amber-100">
          <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" />
          <div>
            <p className="font-medium">CPNI protected information</p>
            <p>Phone numbers and SIM IDs are masked. Acknowledge CPNI access to view full details for {r.holderName}.</p>
            <Button
              size="sm"
              className="mt-2 gap-1.5"
              onClick={() => r.recordId && ackMutation.mutate(r.recordId)}
              disabled={ackMutation.isPending}
              data-testid="button-curp-cpni-ack"
            >
              {ackMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Lock className="h-3.5 w-3.5" />}
              Acknowledge CPNI &amp; reveal
            </Button>
          </div>
        </div>
      )}
      {r.lines?.map((line) => (
        <div
          key={line.id}
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border p-3"
          data-testid={`row-curp-line-${line.id}`}
        >
          <div className="flex items-center gap-3">
            <Phone className="h-4 w-4 text-emerald-600 shrink-0" />
            <div>
              <div className="font-medium" data-testid={`text-curp-line-phone-${line.id}`}>
                {line.phoneNumber || "—"}
              </div>
              <div className="text-xs text-muted-foreground">
                {line.planName || "Wireless line"} · {line.country} · SIM {line.iccid || "—"}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {statusBadge(line.lineStatus)}
            {r.revealed && (line.lineStatus === "active" || line.lineStatus === "suspended") && (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={() => setDeactivateFor(line)}
                data-testid={`button-curp-deactivate-${line.id}`}
              >
                <Ban className="h-3.5 w-3.5" />
                Request deactivation
              </Button>
            )}
            {line.lineStatus === "deactivation_requested" && (
              <span className="text-xs text-muted-foreground flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5" /> Pending review
              </span>
            )}
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="min-h-screen bg-muted/30 flex flex-col">
      <header className="border-b bg-background">
        <div className="container mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <IdCard className="h-5 w-5 text-emerald-600" />
            <span className="font-semibold">CURP Self-Service</span>
          </div>
          <div className="flex items-center gap-2">
            <LanguageSelector />
            <ThemeToggle />
            <Button variant="ghost" size="sm" onClick={() => exitPreview.mutate()}>
              Exit
            </Button>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-6 flex-1 w-full max-w-2xl flex flex-col">
        {/* Task #731: flagship new-number + GLOBAL PAYG offer — renders only
            when the server positively confirms the user has no line. */}
        <PaygOfferBanner className="mb-4" />
        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto space-y-4 pb-4"
          data-testid="curp-chat-scroll"
        >
          {chat.map((item, idx) => {
            if (item.kind === "result") {
              return (
                <Card key={idx} className="border-emerald-200 dark:border-emerald-900">
                  <CardContent className="pt-4">{renderLines(item.result)}</CardContent>
                </Card>
              );
            }
            return (
              <div
                key={idx}
                className={`flex ${item.kind === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`rounded-2xl px-4 py-2 text-sm max-w-[85%] ${
                    item.kind === "user"
                      ? "bg-emerald-600 text-white rounded-br-sm"
                      : "bg-background border rounded-bl-sm"
                  }`}
                >
                  {item.text}
                </div>
              </div>
            );
          })}
          {lookupMutation.isPending && (
            <div className="flex justify-start">
              <div className="rounded-2xl px-4 py-2 text-sm bg-background border rounded-bl-sm flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching…
              </div>
            </div>
          )}
        </div>

        <Card className="mt-auto">
          <CardContent className="pt-4 space-y-2">
            <Input
              placeholder="CURP (18 characters)"
              value={curp}
              onChange={(e) => setCurp(e.target.value.toUpperCase())}
              maxLength={18}
              className="uppercase font-mono tracking-wide"
              data-testid="input-curp"
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
              }}
            />
            <div className="flex gap-2">
              <Input
                placeholder="Name (required)"
                value={name}
                onChange={(e) => setName(e.target.value)}
                data-testid="input-curp-name"
                onKeyDown={(e) => {
                  if (e.key === "Enter") submit();
                }}
              />
              <Button
                onClick={submit}
                disabled={lookupMutation.isPending}
                className="gap-1.5 shrink-0"
                data-testid="button-curp-lookup"
              >
                <SendHorizontal className="h-4 w-4" />
                Look up
              </Button>
            </div>
          </CardContent>
        </Card>
      </main>

      {deactivateFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-md">
            <CardContent className="pt-5 space-y-4">
              <div className="flex items-center gap-2">
                <Ban className="h-5 w-5 text-rose-600" />
                <h2 className="font-semibold">Request line deactivation</h2>
              </div>
              <p className="text-sm text-muted-foreground">
                You're requesting deactivation for <strong>{deactivateFor.phoneNumber}</strong>. This
                submits a request for review — the line is not deactivated immediately.
              </p>
              <Textarea
                placeholder="Reason (optional)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                data-testid="input-curp-deactivate-reason"
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setDeactivateFor(null)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  onClick={() =>
                    deactivateMutation.mutate({ lineId: deactivateFor.id, reason: reason || undefined })
                  }
                  disabled={deactivateMutation.isPending}
                  className="gap-1.5"
                  data-testid="button-curp-deactivate-confirm"
                >
                  {deactivateMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Ban className="h-4 w-4" />
                  )}
                  Submit request
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
