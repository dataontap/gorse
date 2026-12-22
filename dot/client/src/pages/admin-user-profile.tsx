import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useParams, Link, useLocation } from "wouter";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useForm } from "react-hook-form";
import type { User, UserProfile, UserAddress, UserPreferences, SupportTicket, TicketComment, UserSubscription, UsageRecord, Payment, Invoice, SelectUserLog, ApiCallLog, PaymentMethod } from "@shared/schema";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Form, FormField, FormItem, FormLabel, FormControl, FormMessage, FormDescription } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { 
  User as UserIcon, 
  Mail, 
  Calendar, 
  Shield, 
  Wifi, 
  BarChart3, 
  CreditCard, 
  MapPin, 
  FileCheck, 
  FileText, 
  Settings, 
  Bell, 
  RefreshCw, 
  Smartphone, 
  Clock,
  Loader2,
  ChevronLeft,
  ChevronRight,
  ChevronLeftCircle,
  ChevronRightCircle,
  Users,
  Save,
  Plus,
  Pencil,
  Trash2,
  Activity,
  Wallet,
  Star,
  UserCheck,
  AlertTriangle,
  Check,
  X,
  Eye,
  EyeOff,
  Building2,
  Phone,
  Search
} from "lucide-react";
import { AccountEventsTimeline } from "@/components/account-events-timeline";
import { Network360AgentChat } from "@/components/scoped-agents";
import { StaffLineActivation } from "@/components/staff-line-activation";
import { StaffPlanBalances } from "@/components/plan-balances";

interface OxioLineDetails {
  id: string;
  lineId: string;
  phoneNumber: string | null;
  iccid: string | null;
  activationUrl: string | null;
  activationCode: string | null;
  qrCodeUrl: string | null;
  qrCodeDataUrl: string | null;
  status: string | null;
  countryCode: string | null;
  // Task #728: activation creds are known-dead (stale post-swap code).
  simCredentialFault?: boolean;
  simFaultReason?: string | null;
}

interface UserProfileData {
  user: User;
  profile?: UserProfile;
  addresses: UserAddress[];
  preferences?: UserPreferences;
  logs: SelectUserLog[];
  apiLogs: ApiCallLog[];
  oxioLine?: OxioLineDetails | null;
}

function normalizeOxioEnvironment(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname) return null;
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

function getInitials(name?: string | null, email?: string | null) {
  if (name) {
    return name.split(" ").map(n => n[0]).join("").toUpperCase();
  }
  if (email) {
    return email[0].toUpperCase();
  }
  return "?";
}

function OxioAgentActions({ user }: { user: User }) {
  const { toast } = useToast();
  const [confirm, setConfirm] = useState<null | { id: string; title: string; description: string; run: () => void }>(null);
  const [dialog, setDialog] = useState<null | "sim-swap" | "number-change" | "port-in" | "send-sms" | "profile">(null);

  // SIM swap form state
  const [simType, setSimType] = useState<"EMBEDDED" | "PHYSICAL">("EMBEDDED");
  const [simIccid, setSimIccid] = useState("");
  const [simImei, setSimImei] = useState("");
  // Number change form state
  const [numPhone, setNumPhone] = useState("");
  const [numAreaCode, setNumAreaCode] = useState("");
  // Port-in form state
  const [portPhone, setPortPhone] = useState("");
  const [portPin, setPortPin] = useState("");
  const [portAccount, setPortAccount] = useState("");
  // SMS form state
  const [smsBody, setSmsBody] = useState("");
  const [smsCategory, setSmsCategory] = useState<"SYSTEM" | "PROMOTIONAL">("SYSTEM");
  // Profile form state
  const [pfFirst, setPfFirst] = useState(user.firstName || "");
  const [pfLast, setPfLast] = useState(user.lastName || "");
  const [pfEmail, setPfEmail] = useState(user.email || "");
  const [pfPhone, setPfPhone] = useState("");

  const post = useMutation({
    mutationFn: async ({ path, body }: { path: string; body?: Record<string, unknown> }) => {
      const res = await apiRequest("POST", `/api/admin/users/${user.id}/oxio/${path}`, body);
      return res.json().catch(() => ({} as { message?: string }));
    },
    onSuccess: (data: { message?: string }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", user.id] });
      queryClient.invalidateQueries({ queryKey: ["/api/agent-actions/kpis"] });
      toast({ title: "Done", description: data?.message || "Action completed." });
      setDialog(null);
      setConfirm(null);
    },
    onError: (err: Error) => {
      toast({ title: "Action failed", description: err.message, variant: "destructive" });
    },
  });

  const noLine = !user.oxioLineId && !user.oxioEndUserId;

  return (
    <div className="rounded-md border bg-background p-3 space-y-3" data-testid="oxio-agent-actions">
      <div className="flex items-center gap-2">
        <Smartphone className="h-4 w-4 text-muted-foreground" />
        <span className="text-sm font-medium">Agent Actions</span>
      </div>
      {noLine ? (
        <p className="text-xs text-muted-foreground">
          This subscriber has no Dot line yet. Activate a line first to enable these actions.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={post.isPending}
            data-testid="action-resend-esim"
            onClick={() =>
              setConfirm({
                id: "resend-esim",
                title: "Resend eSIM download?",
                description:
                  "Re-fetches this subscriber's eSIM activation (LPA) from Dot and regenerates the QR/download link. These details are sensitive.",
                run: () => post.mutate({ path: "resend-esim" }),
              })
            }
          >
            Resend eSIM
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={post.isPending}
            data-testid="action-suspend"
            onClick={() =>
              setConfirm({
                id: "suspend",
                title: "Suspend service?",
                description: "Pauses this subscriber's Dot line. They will lose service until reactivated.",
                run: () => post.mutate({ path: "service-status", body: { action: "service.suspend" } }),
              })
            }
          >
            Suspend
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={post.isPending}
            data-testid="action-reactivate"
            onClick={() =>
              setConfirm({
                id: "reactivate",
                title: "Reactivate line?",
                description: "Reactivates this subscriber's suspended or expired Dot line.",
                run: () => post.mutate({ path: "service-status", body: { action: "line.reactivate" } }),
              })
            }
          >
            Reactivate
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="text-red-600 hover:text-red-700"
            disabled={post.isPending}
            data-testid="action-deactivate"
            onClick={() =>
              setConfirm({
                id: "deactivate",
                title: "Deactivate service?",
                description:
                  "Permanently deactivates this subscriber's Dot line. This is a destructive action.",
                run: () => post.mutate({ path: "service-status", body: { action: "service.deactivate" } }),
              })
            }
          >
            Deactivate
          </Button>
          <Button size="sm" variant="outline" disabled={post.isPending} data-testid="action-sim-swap" onClick={() => setDialog("sim-swap")}>
            SIM Swap
          </Button>
          <Button size="sm" variant="outline" disabled={post.isPending} data-testid="action-number-change" onClick={() => setDialog("number-change")}>
            Change Number
          </Button>
          <Button size="sm" variant="outline" disabled={post.isPending} data-testid="action-port-in" onClick={() => setDialog("port-in")}>
            Port In
          </Button>
          <Button size="sm" variant="outline" disabled={post.isPending} data-testid="action-profile" onClick={() => setDialog("profile")}>
            Update Dot Profile
          </Button>
          <Button size="sm" variant="outline" disabled={post.isPending} data-testid="action-send-sms" onClick={() => setDialog("send-sms")}>
            Send SMS
          </Button>
        </div>
      )}

      {/* Simple confirm gate for destructive / no-input actions */}
      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent data-testid="oxio-action-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirm?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="oxio-action-confirm-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="oxio-action-confirm-ok"
              disabled={post.isPending}
              onClick={(e) => {
                e.preventDefault();
                confirm?.run();
              }}
            >
              {post.isPending ? "Working…" : "Confirm"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* SIM swap */}
      <Dialog open={dialog === "sim-swap"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent data-testid="dialog-sim-swap">
          <DialogHeader>
            <DialogTitle>SIM Swap</DialogTitle>
            <DialogDescription>Swap the SIM on this subscriber's Dot line. A physical SIM requires its ICCID.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>New SIM type</Label>
              <Select value={simType} onValueChange={(v) => setSimType(v as "EMBEDDED" | "PHYSICAL")}>
                <SelectTrigger data-testid="sim-swap-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="EMBEDDED">eSIM (Embedded)</SelectItem>
                  <SelectItem value="PHYSICAL">Physical SIM</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {simType === "PHYSICAL" && (
              <div>
                <Label>New ICCID</Label>
                <Input value={simIccid} onChange={(e) => setSimIccid(e.target.value)} placeholder="ICCID of the new physical SIM" data-testid="sim-swap-iccid" />
              </div>
            )}
            <div>
              <Label>Device IMEI (optional)</Label>
              <Input value={simImei} onChange={(e) => setSimImei(e.target.value)} placeholder="IMEI" data-testid="sim-swap-imei" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button
              data-testid="sim-swap-submit"
              disabled={post.isPending || (simType === "PHYSICAL" && !simIccid.trim())}
              onClick={() =>
                post.mutate({
                  path: "sim-swap",
                  body: {
                    newSimType: simType,
                    newIccid: simIccid.trim() || undefined,
                    imei: simImei.trim() || undefined,
                  },
                })
              }
            >
              {post.isPending ? "Working…" : "Swap SIM"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Number change */}
      <Dialog open={dialog === "number-change"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent data-testid="dialog-number-change">
          <DialogHeader>
            <DialogTitle>Change Number</DialogTitle>
            <DialogDescription>
              Assign a new Dot-issued number. Provide an exact number, or just an area code to let Dot pick. This is
              staging-limited (PROD-773) — the real outcome will be shown.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Exact new number (E.164, +1XXXXXXXXXX)</Label>
              <Input value={numPhone} onChange={(e) => setNumPhone(e.target.value)} placeholder="+15551234567" data-testid="number-change-phone" />
            </div>
            <div className="text-xs text-muted-foreground text-center">— or —</div>
            <div>
              <Label>Preferred area code (3 digits)</Label>
              <Input value={numAreaCode} onChange={(e) => setNumAreaCode(e.target.value)} placeholder="415" maxLength={3} data-testid="number-change-areacode" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button
              data-testid="number-change-submit"
              disabled={post.isPending || (!numPhone.trim() && !numAreaCode.trim())}
              onClick={() =>
                post.mutate({
                  path: "number-change",
                  body: {
                    phoneNumber: numPhone.trim() || undefined,
                    preferredAreaCode: numAreaCode.trim() || undefined,
                  },
                })
              }
            >
              {post.isPending ? "Working…" : "Change Number"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Port-in */}
      <Dialog open={dialog === "port-in"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent data-testid="dialog-port-in">
          <DialogHeader>
            <DialogTitle>Submit Port-In</DialogTitle>
            <DialogDescription>
              Bring an existing number from another carrier onto this line. Porting is asynchronous — the live status
              will be returned, never assumed complete.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Number to port in (E.164)</Label>
              <Input value={portPhone} onChange={(e) => setPortPhone(e.target.value)} placeholder="+15551234567" data-testid="port-in-phone" />
            </div>
            <div>
              <Label>Losing-carrier transfer PIN</Label>
              <Input value={portPin} onChange={(e) => setPortPin(e.target.value)} placeholder="PIN" data-testid="port-in-pin" />
            </div>
            <div>
              <Label>Losing-carrier account number (US)</Label>
              <Input value={portAccount} onChange={(e) => setPortAccount(e.target.value)} placeholder="Account number" data-testid="port-in-account" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button
              data-testid="port-in-submit"
              disabled={post.isPending || !portPhone.trim() || !portPin.trim()}
              onClick={() =>
                post.mutate({
                  path: "port-in",
                  body: {
                    phoneNumber: portPhone.trim(),
                    pin: portPin.trim(),
                    accountNumber: portAccount.trim() || undefined,
                  },
                })
              }
            >
              {post.isPending ? "Working…" : "Submit Port-In"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Update Dot profile */}
      <Dialog open={dialog === "profile"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent data-testid="dialog-profile">
          <DialogHeader>
            <DialogTitle>Update Dot Profile</DialogTitle>
            <DialogDescription>Update the subscriber's Dot end-user profile. Leave a field blank to keep it unchanged.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>First name</Label>
              <Input value={pfFirst} onChange={(e) => setPfFirst(e.target.value)} data-testid="profile-first" />
            </div>
            <div>
              <Label>Last name</Label>
              <Input value={pfLast} onChange={(e) => setPfLast(e.target.value)} data-testid="profile-last" />
            </div>
            <div className="col-span-2">
              <Label>Email</Label>
              <Input value={pfEmail} onChange={(e) => setPfEmail(e.target.value)} data-testid="profile-email" />
            </div>
            <div className="col-span-2">
              <Label>Contact phone number</Label>
              <Input value={pfPhone} onChange={(e) => setPfPhone(e.target.value)} placeholder="+15551234567" data-testid="profile-phone" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button
              data-testid="profile-submit"
              disabled={post.isPending}
              onClick={() =>
                post.mutate({
                  path: "profile",
                  body: {
                    firstName: pfFirst.trim() || undefined,
                    lastName: pfLast.trim() || undefined,
                    email: pfEmail.trim() || undefined,
                    contactPhoneNumber: pfPhone.trim() || undefined,
                  },
                })
              }
            >
              {post.isPending ? "Working…" : "Update Profile"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Send SMS */}
      <Dialog open={dialog === "send-sms"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent data-testid="dialog-send-sms">
          <DialogHeader>
            <DialogTitle>Send SMS</DialogTitle>
            <DialogDescription>Send a text message to this subscriber via Dot. Dot has no email channel — SMS only.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Category</Label>
              <Select value={smsCategory} onValueChange={(v) => setSmsCategory(v as "SYSTEM" | "PROMOTIONAL")}>
                <SelectTrigger data-testid="sms-category"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="SYSTEM">System</SelectItem>
                  <SelectItem value="PROMOTIONAL">Promotional</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Message ({smsBody.length}/500)</Label>
              <Textarea value={smsBody} maxLength={500} onChange={(e) => setSmsBody(e.target.value)} placeholder="Message body" data-testid="sms-body" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button
              data-testid="sms-submit"
              disabled={post.isPending || !smsBody.trim()}
              onClick={() => post.mutate({ path: "send-sms", body: { body: smsBody.trim(), category: smsCategory } })}
            >
              {post.isPending ? "Working…" : "Send SMS"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface LinePlanStatus {
  rowId: string;
  lineId: string;
  lineStatus: string | null;
  subscriptionId: number | null;
  storedPlanId: string | null;
  lastError: string | null;
  userPlans: Array<{ planId: string | null; planName: string | null; status: string | null }>;
  lookupError: string | null;
}

function UserOxioPanel({ user, line }: { user: User; line?: OxioLineDetails | null }) {
  const { toast } = useToast();
  const status = user.oxioSyncStatus || "pending";
  const oxioStatus = useQuery<{ baseUrl: string | null }>({
    queryKey: ["/api/admin/developer/oxio/status"],
    staleTime: 30_000,
  });
  const storedEnvironment = normalizeOxioEnvironment(user.oxioLastSyncEnv);
  const activeEnvironment = normalizeOxioEnvironment(oxioStatus.data?.baseUrl);
  const identityCurrent =
    !!user.oxioEndUserId &&
    !!storedEnvironment &&
    !!activeEnvironment &&
    storedEnvironment === activeEnvironment;
  // Task #698: Dot-reported plan status (live user-plans) so local-vs-Dot
  // drift is visible. Only fetched when the user has a Dot identity.
  const planStatus = useQuery<{ lines: LinePlanStatus[] }>({
    queryKey: [`/api/admin/users/${user.id}/oxio-plan-status`],
    enabled: !!user.oxioEndUserId,
    staleTime: 60_000,
  });
  const attachPlan = useMutation({
    mutationFn: () => apiRequest("POST", `/api/admin/users/${user.id}/oxio-plan-attach`),
    onSuccess: async (res) => {
      const data = await res.json().catch(() => ({ results: [] as Array<{ outcome: string; detail: string }> }));
      const results: Array<{ outcome: string; detail: string }> = data?.results ?? [];
      const worst = results.find((r) => r.outcome === "failed") || results[0];
      queryClient.invalidateQueries({ queryKey: [`/api/admin/users/${user.id}/oxio-plan-status`] });
      toast({
        title: worst?.outcome === "failed" ? "Plan attach failed" : "Plan reconcile finished",
        description: worst ? `${worst.outcome}: ${worst.detail}` : "No lines to reconcile",
        variant: worst?.outcome === "failed" ? "destructive" : undefined,
      });
    },
    onError: (err: Error) => toast({ title: "Reconcile failed", description: err.message, variant: "destructive" }),
  });
  const retry = useMutation({
    mutationFn: () => apiRequest("POST", `/api/crm/users/${user.id}/oxio/retry`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", user.id] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      toast({ title: "Dot sync triggered" });
    },
    onError: (err: Error) => toast({ title: "Retry failed", description: err.message, variant: "destructive" }),
  });
  const rebind = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/developer/oxio/rebind/${user.id}`);
      return res.json() as Promise<{ status: string; changed?: boolean; message?: string }>;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", user.id] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/oxio/status"] });
      toast({
        title: "Identity re-synced",
        description: data.message || (data.changed ? "The active Dot identity was rebound." : "The Dot identity was verified."),
      });
    },
    onError: (err: Error) =>
      toast({ title: "Identity re-sync failed", description: err.message, variant: "destructive" }),
  });

  // Re-retrieve line(s) from Dot and persist them. Heals cases where a line
  // was activated at Dot but never saved to our DB after the original
  // activation, which left the profile showing no line details.
  const syncLine = useMutation({
    mutationFn: () => apiRequest("POST", `/api/admin/oxio-lines/refresh`, { userId: user.id }),
    onSuccess: async (res) => {
      const data = await res.json().catch(() => ({} as { upserted?: number }));
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", user.id] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/oxio-lines"] });
      toast({
        title: "Synced from Dot",
        description: `${data?.upserted ?? 0} line(s) reconciled`,
      });
    },
    onError: (err: Error) => toast({ title: "Sync failed", description: err.message, variant: "destructive" }),
  });

  const badge =
    status === "linked" ? (
      <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Linked</Badge>
    ) : status === "failed" ? (
      <Badge className="bg-red-100 text-red-800 hover:bg-red-100">Failed</Badge>
    ) : (
      <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">Pending</Badge>
    );

  // Prefer the authoritative oxio_lines row; fall back to the denormalized
  // fields on the user record so the panel still shows something if the line
  // table is empty but the user was synced.
  // Task #728: a flagged SIM credential fault means the stored activation
  // code is known-dead (post-swap ICCID changed but the code did not). Never
  // fall back to the user's denormalized copies of those credentials either.
  const faulted = !!line?.simCredentialFault;
  const phone = line?.phoneNumber || user.oxioPhoneNumber || null;
  const iccid = line?.iccid || user.oxioIccid || null;
  const activationUrl = faulted ? null : line?.activationUrl || user.oxioActivationUrl || null;
  const activationCode = faulted ? null : line?.activationCode || user.oxioActivationCode || null;
  const lineStatus = line?.status || (user as { oxioLineStatus?: string | null }).oxioLineStatus || null;
  const qrSrc = faulted ? null : line?.qrCodeUrl || line?.qrCodeDataUrl || user.oxioQrCodeUrl || null;
  const lpaLink = activationUrl
    ? activationUrl.startsWith("LPA:")
      ? activationUrl
      : `LPA:${activationUrl}`
    : activationCode
      ? `LPA:${activationCode}`
      : null;
  const hasLine = !!(phone || iccid || activationUrl || activationCode);

  return (
    <div className="mt-3 p-3 rounded-md border bg-background space-y-3" data-testid="oxio-user-panel">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-medium">Dot:</span>
        {badge}
        {user.oxioEndUserId ? (
          <code className="text-xs font-mono text-muted-foreground">{user.oxioEndUserId}</code>
        ) : (
          <span className="text-xs text-muted-foreground">Not provisioned</span>
        )}
        {user.oxioLastSyncAt && (
          <span className="text-xs text-muted-foreground">
            Last sync {new Date(user.oxioLastSyncAt as string | Date).toLocaleString()}
          </span>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={rebind.isPending}
          onClick={() => rebind.mutate()}
          data-testid="oxio-user-rebind"
          title="Find and verify this user by exact email under the active Dot credentials"
        >
          <RefreshCw className={`mr-1 h-3 w-3 ${rebind.isPending ? "animate-spin" : ""}`} />
          {rebind.isPending ? "Re-syncing…" : "Re-sync identity"}
        </Button>
        {(status === "failed" || status === "pending") && (
          <Button
            size="sm"
            variant="outline"
            disabled={retry.isPending}
            onClick={() => retry.mutate()}
            data-testid="oxio-user-retry"
          >
            {retry.isPending ? "Retrying…" : "Retry sync"}
          </Button>
        )}
        {user.oxioEndUserId && (
          <Button
            size="sm"
            variant="outline"
            disabled={syncLine.isPending}
            onClick={() => syncLine.mutate()}
            data-testid="oxio-user-sync-line"
            title="Re-retrieve this user's eSIM line(s) from Dot and save them"
          >
            <RefreshCw className={`mr-1 h-3 w-3 ${syncLine.isPending ? "animate-spin" : ""}`} />
            {syncLine.isPending ? "Syncing…" : "Sync line from Dot"}
          </Button>
        )}
        {!oxioStatus.isLoading && !identityCurrent && (
          <div className="w-full rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200" data-testid="oxio-user-identity-warning">
            <strong>Identity re-sync required before line provisioning.</strong>{" "}
            {!user.oxioEndUserId
              ? "No Dot end-user identity is stored."
              : !storedEnvironment
                ? "The stored sync environment is missing, blank, or invalid."
                : !activeEnvironment
                  ? "The active Dot environment could not be validated."
                  : "The stored identity belongs to a different Dot environment."}
          </div>
        )}
        {user.oxioLastError && (
          <span className="text-xs text-red-600 w-full break-words" data-testid="oxio-user-last-error">
            {user.oxioLastError}
          </span>
        )}
      </div>

      {hasLine ? (
        <div className="rounded-md border bg-muted/30 p-3" data-testid="oxio-line-details">
          <div className="flex items-center gap-2 mb-2">
            <Smartphone className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm font-medium">eSIM Line</span>
            {lineStatus && <Badge variant="outline" className="text-xs">{lineStatus}</Badge>}
            {faulted && (
              <Badge className="bg-red-100 text-red-800 hover:bg-red-100 text-xs" data-testid="oxio-line-sim-fault-badge">
                Dead activation code
              </Badge>
            )}
          </div>
          {faulted && (
            <div className="mb-3 rounded-md border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-800 p-2 text-xs text-red-800 dark:text-red-200" data-testid="oxio-line-sim-fault-reason">
              {line?.simFaultReason ||
                "The SIM swap changed the ICCID but the carrier kept the old, already-consumed activation code. The QR/LPA is withheld — escalate to Dot support or re-run the SIM swap."}
            </div>
          )}
          <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 text-sm">
            <div>
              <p className="text-xs text-muted-foreground">Phone Number</p>
              <p data-testid="oxio-line-phone">{phone || "—"}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">ICCID</p>
              <p className="font-mono text-xs break-all" data-testid="oxio-line-iccid">{iccid || "—"}</p>
            </div>
            <div className="sm:col-span-2">
              <p className="text-xs text-muted-foreground">Activation Code</p>
              <code className="text-xs break-all" data-testid="oxio-line-activation-code">{activationCode || "—"}</code>
            </div>
            {lpaLink && (
              <div className="sm:col-span-2">
                <p className="text-xs text-muted-foreground">LPA Link</p>
                <a
                  href={lpaLink}
                  className="text-primary inline-flex items-center gap-1 break-all text-xs"
                  data-testid="oxio-line-lpa"
                >
                  {lpaLink}
                </a>
              </div>
            )}
          </div>
          {qrSrc && (
            <div className="flex flex-col items-center pt-3">
              <img
                src={qrSrc}
                alt="LPA QR Code"
                className="border rounded bg-white"
                width={180}
                height={180}
                data-testid="oxio-line-qr"
              />
            </div>
          )}
          <p className="text-xs text-amber-700 dark:text-amber-400 pt-2">
            These activation details are sensitive — anyone with them can install this eSIM. Share only via a secure channel.
          </p>
        </div>
      ) : user.oxioEndUserId ? (
        <p className="text-xs text-muted-foreground" data-testid="oxio-line-empty">
          No eSIM line saved for this user. If a line was activated, click "Sync line from Dot" to retrieve it.
        </p>
      ) : null}

      {/* Task #698: carrier-reported plan status (live Dot user-plans). */}
      {user.oxioEndUserId && (
        <div className="rounded-md border bg-muted/30 p-3" data-testid="oxio-plan-status">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="text-sm font-medium">Carrier plan (Dot-reported)</span>
            <Button
              size="sm"
              variant="outline"
              disabled={attachPlan.isPending}
              onClick={() => attachPlan.mutate()}
              data-testid="oxio-plan-attach-retry"
              title="Re-run the safeguarded plan reconcile for this user's lines (never duplicates a live plan)"
            >
              <RefreshCw className={`mr-1 h-3 w-3 ${attachPlan.isPending ? "animate-spin" : ""}`} />
              {attachPlan.isPending ? "Reconciling…" : "Reconcile plan"}
            </Button>
          </div>
          {planStatus.isLoading ? (
            <p className="text-xs text-muted-foreground">Checking live plan status with Dot…</p>
          ) : !planStatus.data?.lines?.length ? (
            <p className="text-xs text-muted-foreground" data-testid="oxio-plan-status-empty">
              No current-environment line to report plans for.
            </p>
          ) : (
            <div className="space-y-2">
              {planStatus.data.lines.map((l) => (
                <div key={l.rowId} className="text-sm" data-testid={`oxio-plan-line-${l.lineId}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="text-xs font-mono text-muted-foreground">{l.lineId.slice(0, 8)}…</code>
                    {l.lookupError ? (
                      <span className="text-xs text-red-600">Live lookup failed: {l.lookupError}</span>
                    ) : l.userPlans.length === 0 ? (
                      <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">No live plan on carrier</Badge>
                    ) : (
                      l.userPlans.map((p, i) => (
                        <Badge
                          key={i}
                          className={
                            p.status === "USERPLAN_ACTIVE"
                              ? "bg-green-100 text-green-800 hover:bg-green-100"
                              : "bg-amber-100 text-amber-800 hover:bg-amber-100"
                          }
                        >
                          {p.planName || p.planId?.slice(0, 8) || "Unknown plan"} ·{" "}
                          {(p.status || "unknown").replace(/^USERPLAN_/, "").toLowerCase()}
                        </Badge>
                      ))
                    )}
                  </div>
                  {l.lastError && (
                    <p className="text-xs text-red-600 mt-0.5" data-testid="oxio-plan-last-error">{l.lastError}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <OxioAgentActions user={user} />
    </div>
  );
}

function getRoleBadge(role: string) {
  switch (role) {
    case "owner":
      return <Badge className="bg-purple-100 text-purple-700 border-purple-200">Owner</Badge>;
    case "admin":
      return <Badge className="bg-blue-100 text-blue-700 border-blue-200">Admin</Badge>;
    default:
      return <Badge variant="secondary">User</Badge>;
  }
}

function OverviewTab({ data, userId }: { data: UserProfileData; userId: string }) {
  const { user, profile, preferences } = data;
  const { toast } = useToast();
  const { data: currentUser } = useQuery<User>({ queryKey: ["/api/auth/user"] });
  const isOwner = currentUser?.role === "owner";

  const form = useForm({
    defaultValues: {
      name: user.name || "",
      email: user.email || "",
      role: user.role || "user",
      jobTitle: profile?.jobTitle || "",
      company: profile?.company || "",
      phoneNumber: profile?.phone || "",
      alternateEmail: profile?.secondaryEmail || "",
      language: preferences?.language || "en",
      notes: profile?.notes || "",
      commsGroupId: preferences?.commsGroupId || "",
      linkedAccountIds: Array.isArray(preferences?.linkedAccountIds) ? preferences.linkedAccountIds.join(", ") : (preferences?.linkedAccountIds || ""),
    }
  });

  const updateMutation = useMutation({
    mutationFn: async (values: any) => {
      const { commsGroupId, linkedAccountIds, role, name, email, ...profileData } = values;
      const linkedAccountIdsArray = linkedAccountIds ? linkedAccountIds.split(",").map((s: string) => s.trim()).filter(Boolean) : [];

      // Update user role, name, and email on the users table
      await apiRequest("PUT", `/api/crm/users/${userId}`, {
        role,
        name,
        email,
      });

      // Update profile
      await apiRequest("PUT", `/api/crm/users/${userId}/profile`, profileData);

      // Update preferences (for group features)
      await apiRequest("PUT", `/api/crm/users/${userId}/preferences`, {
        ...preferences,
        userId,
        commsGroupId,
        linkedAccountIds: linkedAccountIdsArray
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", userId] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      toast({ title: "Profile updated", description: "The user profile has been updated successfully." });
    },
    onError: (error: Error) => {
      toast({ title: "Update failed", description: error.message, variant: "destructive" });
    }
  });

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit((v) => updateMutation.mutate(v))} className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Account Information</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Full Name</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email Address</FormLabel>
                    <FormControl>
                      <Input {...field} type="email" readOnly={user.role === "owner"} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="role"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>User Role</FormLabel>
                    <Select disabled={user.role === "owner"} onValueChange={field.onChange} defaultValue={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select role" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="user">Standard User</SelectItem>
                        <SelectItem value="tester">Tester</SelectItem>
                        <SelectItem value="admin">Administrator</SelectItem>
                        {user.role === "owner" && (
                          <SelectItem value="owner">System Owner (locked)</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Professional Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField
                control={form.control}
                name="jobTitle"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Job Title</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="company"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Company</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="phoneNumber"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Phone Number</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="commsGroupId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Comms Group ID</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder="Group Identifier" />
                    </FormControl>
                    <FormDescription>Used for shared notifications and pooled plans</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="linkedAccountIds"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Linked Account IDs</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder="ID1, ID2, ID3" />
                    </FormControl>
                    <FormDescription>Comma-separated user IDs for group management</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>
        </div>

        <div className="flex justify-end">
          <Button type="submit" disabled={updateMutation.isPending}>
            {updateMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            Save Changes
          </Button>
        </div>
      </form>
    </Form>
  );
}

interface EnrichedSubscription extends UserSubscription {
  planName: string | null;
  planPrice: string | null;
  planCurrency: string | null;
  planClass: string | null;
  recurrence: string | null;
  duration: string | null;
}

function getStatusBadgeClass(status: string) {
  switch (status) {
    case "active":
      return "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400";
    case "suspended":
      return "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400";
    case "cancelled":
      return "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400";
    case "expired":
      return "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400";
    default:
      return "";
  }
}

function formatDuration(duration: string | null) {
  if (!duration) return null;
  switch (duration) {
    case "CalendarMonth": return "Monthly";
    case "30Days": return "30 Days";
    case "7Days": return "Weekly";
    case "Custom": return "Custom";
    default: return duration;
  }
}

function ServicePlansTab({ userId }: { userId: string }) {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  // Task #713: admin-triggered Global PAYG data top-up. Two-step confirm —
  // carrier attachment is non-idempotent; payment approval is mock only.
  const [topUpArmed, setTopUpArmed] = useState(false);
  const { data: subscriptions, isLoading } = useQuery<EnrichedSubscription[]>({
    queryKey: ["/api/crm/users", userId, "subscriptions"],
  });
  const topUp = useMutation({
    mutationFn: () => apiRequest("POST", `/api/admin/users/${userId}/topup`),
    onSuccess: async (res) => {
      const data = await res.json().catch(() => ({} as any));
      setTopUpArmed(false);
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", userId, "subscriptions"] });
      queryClient.invalidateQueries({ queryKey: [`/api/admin/users/${userId}/oxio-plan-status`] });
      toast({
        title: "Top-up added",
        description: data?.oxioPlan?.detail || "Top-up subscription created",
      });
    },
    onError: (err: Error) => {
      setTopUpArmed(false);
      toast({ title: "Top-up failed", description: err.message, variant: "destructive" });
    },
  });

  if (isLoading) return <Loader2 className="h-8 w-8 animate-spin mx-auto mt-12" />;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <CardTitle>Active Subscriptions</CardTitle>
          <Button
            size="sm"
            variant={topUpArmed ? "destructive" : "outline"}
            disabled={topUp.isPending}
            onClick={() => (topUpArmed ? topUp.mutate() : setTopUpArmed(true))}
            data-testid="button-admin-top-up"
            title="Add another Global PAYG allotment (+10GB) with mock payment approval; no money is collected. Requires an active Global PAYG subscription and line."
          >
            {topUp.isPending ? (
              <Loader2 className="h-4 w-4 mr-1 animate-spin" />
            ) : null}
            {topUpArmed ? "Confirm +10GB (mock payment)" : "Top up +10GB"}
          </Button>
        </div>
        {topUpArmed && <p className="text-xs text-muted-foreground">Test payment only: no money is collected. Carrier delivery is confirmed separately.</p>}
      </CardHeader>
      <CardContent>
        {!subscriptions || subscriptions.length === 0 ? (
          <p className="text-muted-foreground py-8 text-center">No active service plans for this user.</p>
        ) : (
          <div className="space-y-4">
            {subscriptions.map(sub => (
              <div key={sub.id} className="flex items-center justify-between p-4 border rounded-lg">
                <div className="flex items-center gap-4">
                  <div className="p-2 bg-blue-100 dark:bg-blue-900/30 rounded-full">
                    <Wifi className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                  </div>
                  <div>
                    <h3 className="font-semibold flex items-center gap-2">
                      {sub.planName || sub.planId}
                      {/* Task #713: top-up subscriptions are labeled distinctly. */}
                      {(sub.metadata as Record<string, unknown> | null)?.topUp === true && (
                        <Badge variant="outline" className="text-xs" data-testid={`badge-admin-topup-${sub.id}`}>
                          Top-up
                        </Badge>
                      )}
                    </h3>
                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                      {sub.planPrice && (
                        <span className="text-sm font-medium text-foreground">
                          {sub.planCurrency || "USD"} {parseFloat(sub.planPrice).toFixed(2)}
                        </span>
                      )}
                      {sub.planClass && (
                        <Badge variant="outline" className="text-xs">{sub.planClass}</Badge>
                      )}
                      {sub.recurrence && (
                        <Badge variant="secondary" className="text-xs">{sub.recurrence}</Badge>
                      )}
                      {sub.duration && (
                        <span className="text-xs text-muted-foreground">{formatDuration(sub.duration)}</span>
                      )}
                    </div>
                    {sub.msisdn && (
                      <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                        <Smartphone className="h-3 w-3" />
                        {sub.msisdn}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <Badge className={getStatusBadgeClass(sub.status)}>{sub.status}</Badge>
                    <p className="text-xs text-muted-foreground mt-1">
                      {sub.expiresAt
                        ? `Expires: ${new Date(sub.expiresAt).toLocaleDateString()}`
                        : sub.billingCycleEnd
                          ? `Renews: ${new Date(sub.billingCycleEnd).toLocaleDateString()}`
                          : ""}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setLocation(`/create-plan?id=${encodeURIComponent(sub.planId)}&mode=view&from=${encodeURIComponent(`/admin/users/${userId}`)}`)}

                  >
                    <FileText className="h-4 w-4 mr-1" />
                    View Plan
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function UsageTab({ userId }: { userId: string }) {
  const { data: usage, isLoading } = useQuery<UsageRecord[]>({
    queryKey: ["/api/crm/users", userId, "usage"],
  });

  if (isLoading) return <Loader2 className="h-8 w-8 animate-spin mx-auto mt-12" />;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Data Usage</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">12.4 GB</div>
            <p className="text-xs text-muted-foreground">+2.1 GB from last month</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Voice Minutes</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">452 min</div>
            <p className="text-xs text-muted-foreground">-12 min from last month</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">SMS Count</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">892</div>
            <p className="text-xs text-muted-foreground">+45 from last month</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent Usage Details</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Type</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Plan</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!usage || usage.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-center py-8 text-muted-foreground">No usage records found.</TableCell>
                </TableRow>
              ) : (
                usage.map(record => (
                  <TableRow key={record.id}>
                    <TableCell className="capitalize">{record.recordType}</TableCell>
                    <TableCell>{record.amount} {record.unit}</TableCell>
                    <TableCell>{new Date(record.periodStart).toLocaleDateString()}</TableCell>
                    <TableCell>N/A</TableCell>
                    <TableCell>{record.subscriptionId}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function PaymentsTab({ userId }: { userId: string }) {
  const { data: payments, isLoading } = useQuery<Payment[]>({
    queryKey: ["/api/crm/users", userId, "payments"],
  });

  if (isLoading) return <Loader2 className="h-8 w-8 animate-spin mx-auto mt-12" />;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Payment History</CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Transaction ID</TableHead>
              <TableHead>Amount</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Mode</TableHead>
              <TableHead>Method</TableHead>
              <TableHead>Date</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!payments || payments.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">No payment history found.</TableCell>
              </TableRow>
            ) : (
              payments.map(payment => (
                  <TableRow key={payment.id}>
                  <TableCell className="font-mono text-xs">{payment.transactionId || payment.simulationReference || "—"}</TableCell>
                  <TableCell className="font-semibold">{payment.currency} {payment.amount}</TableCell>
                  <TableCell>
                    <Badge className={payment.status === "succeeded" || payment.status === "completed" ? "bg-green-100 text-green-700" : ""}>{payment.status}</Badge>
                  </TableCell>
                  <TableCell>
                    {payment.paymentMode === "test" ? (
                      <Badge variant="outline" className="border-amber-500 text-amber-700 dark:text-amber-400" data-testid={`payment-test-mode-${payment.id}`}>
                        Simulated · no money
                      </Badge>
                    ) : (
                      <Badge variant="outline">Live</Badge>
                    )}
                  </TableCell>
                  <TableCell className="capitalize">{payment.paymentMethod}</TableCell>
                  <TableCell>{payment.paidAt ? new Date(payment.paidAt).toLocaleDateString() : "N/A"}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function getCardBrandIcon(brand?: string | null) {
  const b = (brand || "").toLowerCase();
  if (b.includes("visa")) return "💳 Visa";
  if (b.includes("master")) return "💳 Mastercard";
  if (b.includes("amex") || b.includes("american")) return "💳 Amex";
  if (b.includes("discover")) return "💳 Discover";
  return "💳 " + (brand || "Card");
}

function PaymentMethodsTab({ userId }: { userId: string }) {
  const { toast } = useToast();
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);

  const { data: methods, isLoading } = useQuery<PaymentMethod[]>({
    queryKey: ["/api/crm/users", userId, "payment-methods"],
  });

  const addMutation = useMutation({
    mutationFn: async (data: Record<string, any>) => {
      const res = await apiRequest("POST", `/api/crm/users/${userId}/payment-methods`, data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", userId, "payment-methods"] });
      setShowAddForm(false);
      toast({ title: "Payment method added" });
    },
    onError: (err: any) => {
      toast({ title: "Failed to add", description: err.message, variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: number; data: Record<string, any> }) => {
      const res = await apiRequest("PUT", `/api/crm/users/${userId}/payment-methods/${id}`, data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", userId, "payment-methods"] });
      setEditingId(null);
      toast({ title: "Payment method updated" });
    },
    onError: (err: any) => {
      toast({ title: "Failed to update", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/crm/users/${userId}/payment-methods/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", userId, "payment-methods"] });
      setDeleteConfirmId(null);
      toast({ title: "Payment method removed" });
    },
    onError: (err: any) => {
      toast({ title: "Failed to remove", description: err.message, variant: "destructive" });
    },
  });

  const setDefaultMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await apiRequest("PUT", `/api/crm/users/${userId}/payment-methods/${id}`, { isDefault: true });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", userId, "payment-methods"] });
      toast({ title: "Default payment method updated" });
    },
  });

  if (isLoading) return <Loader2 className="h-8 w-8 animate-spin mx-auto mt-12" />;

  const activeMethods = (methods || []).filter(m => m.status === "active");
  const inactiveMethods = (methods || []).filter(m => m.status !== "active");
  const thirdPartyPayers = (methods || []).filter(m => m.isThirdPartyPayer);
  const hasThirdPartyPayer = thirdPartyPayers.length > 0;

  return (
    <div className="space-y-6">
      {hasThirdPartyPayer && (
        <Card className="border-blue-200 bg-blue-50/50 dark:bg-blue-950/20 dark:border-blue-800">
          <CardContent className="pt-5 pb-4">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-full bg-blue-100 dark:bg-blue-900/40 flex items-center justify-center shrink-0">
                <UserCheck className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              </div>
              <div className="flex-1">
                <h3 className="text-sm font-semibold text-blue-900 dark:text-blue-200">Third-Party Payer Active</h3>
                <p className="text-sm text-blue-700 dark:text-blue-300 mt-0.5">
                  Someone else is paying for this user's service. Charges are billed to the third-party payer below.
                </p>
                <div className="mt-3 space-y-2">
                  {thirdPartyPayers.map(tp => (
                    <div key={tp.id} className="flex items-center gap-4 text-sm bg-white dark:bg-gray-900 rounded-lg p-3 border border-blue-100 dark:border-blue-800">
                      <div className="flex-1">
                        <span className="font-medium">{tp.thirdPartyPayerName || "Unknown Payer"}</span>
                        {tp.thirdPartyPayerRelationship && (
                          <Badge variant="outline" className="ml-2 text-[10px]">{tp.thirdPartyPayerRelationship}</Badge>
                        )}
                        {tp.thirdPartyPayerEmail && (
                          <span className="text-muted-foreground ml-3">{tp.thirdPartyPayerEmail}</span>
                        )}
                        {tp.thirdPartyPayerPhone && (
                          <span className="text-muted-foreground ml-3 flex items-center gap-1 inline-flex">
                            <Phone className="h-3 w-3" /> {tp.thirdPartyPayerPhone}
                          </span>
                        )}
                      </div>
                      {tp.cardLast4 && (
                        <span className="text-xs text-muted-foreground font-mono">•••• {tp.cardLast4}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Wallet className="h-5 w-5" />
                Payment Methods
              </CardTitle>
              <CardDescription>
                Manage saved credit cards, debit cards, and billing arrangements
              </CardDescription>
            </div>
            <Button size="sm" onClick={() => { setShowAddForm(true); setEditingId(null); }}>
              <Plus className="h-4 w-4 mr-2" />
              Add Method
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {activeMethods.length === 0 && !showAddForm ? (
            <div className="py-12 text-center text-muted-foreground">
              <CreditCard className="h-12 w-12 mx-auto mb-3 opacity-20" />
              <p className="text-lg font-medium">No payment methods</p>
              <p className="text-sm">Add a credit card or set up a third-party payer.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {activeMethods.map(method => (
                <PaymentMethodCard
                  key={method.id}
                  method={method}
                  isEditing={editingId === method.id}
                  onEdit={() => setEditingId(method.id)}
                  onCancelEdit={() => setEditingId(null)}
                  onSave={(data) => updateMutation.mutate({ id: method.id, data })}
                  onDelete={() => setDeleteConfirmId(method.id)}
                  onSetDefault={() => setDefaultMutation.mutate(method.id)}
                  isSaving={updateMutation.isPending}
                />
              ))}
            </div>
          )}

          {showAddForm && (
            <div className="mt-4">
              <Separator className="mb-4" />
              <PaymentMethodForm
                onSave={(data) => addMutation.mutate(data)}
                onCancel={() => setShowAddForm(false)}
                isSaving={addMutation.isPending}
              />
            </div>
          )}
        </CardContent>
      </Card>

      {inactiveMethods.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm text-muted-foreground flex items-center gap-2">
              <AlertTriangle className="h-4 w-4" />
              Expired / Inactive Methods ({inactiveMethods.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {inactiveMethods.map(method => (
                <div key={method.id} className="flex items-center justify-between p-3 rounded-lg border border-dashed opacity-60">
                  <div className="flex items-center gap-3">
                    <CreditCard className="h-4 w-4 text-muted-foreground" />
                    <span className="text-sm">{getCardBrandIcon(method.cardBrand)}</span>
                    <span className="font-mono text-sm">•••• {method.cardLast4 || "----"}</span>
                    <Badge variant="secondary" className="text-[10px]">{method.status}</Badge>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => setDeleteConfirmId(method.id)}>
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <AlertDialog open={deleteConfirmId !== null} onOpenChange={() => setDeleteConfirmId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Payment Method</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to remove this payment method? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteConfirmId && deleteMutation.mutate(deleteConfirmId)}
              className="bg-destructive text-destructive-foreground"
            >
              {deleteMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function PaymentMethodCard({
  method,
  isEditing,
  onEdit,
  onCancelEdit,
  onSave,
  onDelete,
  onSetDefault,
  isSaving,
}: {
  method: PaymentMethod;
  isEditing: boolean;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSave: (data: Record<string, any>) => void;
  onDelete: () => void;
  onSetDefault: () => void;
  isSaving: boolean;
}) {
  if (isEditing) {
    return (
      <PaymentMethodForm
        initial={method}
        onSave={onSave}
        onCancel={onCancelEdit}
        isSaving={isSaving}
      />
    );
  }

  const isExpired = method.cardExpMonth && method.cardExpYear && (() => {
    const now = new Date();
    const expDate = new Date(method.cardExpYear, method.cardExpMonth, 0);
    return expDate < now;
  })();

  return (
    <div className={`flex items-center gap-4 p-4 rounded-lg border ${method.isDefault ? "border-primary bg-primary/5" : ""}`}>
      <div className="h-12 w-12 rounded-lg bg-muted flex items-center justify-center">
        <CreditCard className="h-6 w-6 text-muted-foreground" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-sm">
            {getCardBrandIcon(method.cardBrand)}
          </span>
          <span className="font-mono text-sm">•••• {method.cardLast4 || "----"}</span>
          {method.isDefault && (
            <Badge className="bg-primary/10 text-primary text-[10px]">
              <Star className="h-3 w-3 mr-1" /> Default
            </Badge>
          )}
          {method.isThirdPartyPayer && (
            <Badge className="bg-blue-100 text-blue-700 text-[10px]">
              <UserCheck className="h-3 w-3 mr-1" /> Third-Party
            </Badge>
          )}
          {isExpired && (
            <Badge variant="destructive" className="text-[10px]">Expired</Badge>
          )}
        </div>
        <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
          {method.holderName && <span>{method.holderName}</span>}
          {method.cardExpMonth && method.cardExpYear && (
            <span>Expires {String(method.cardExpMonth).padStart(2, "0")}/{method.cardExpYear}</span>
          )}
          {method.nickname && <span className="italic">"{method.nickname}"</span>}
          {method.type && method.type !== "credit_card" && (
            <Badge variant="outline" className="text-[10px] capitalize">{method.type.replace(/_/g, " ")}</Badge>
          )}
        </div>
        {method.isThirdPartyPayer && method.thirdPartyPayerName && (
          <div className="mt-1.5 text-xs text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
            <UserCheck className="h-3 w-3" />
            Paid by {method.thirdPartyPayerName}
            {method.thirdPartyPayerRelationship && <span>({method.thirdPartyPayerRelationship})</span>}
          </div>
        )}
      </div>
      <div className="flex items-center gap-1">
        {!method.isDefault && (
          <Button variant="ghost" size="sm" onClick={onSetDefault} title="Set as default">
            <Star className="h-4 w-4" />
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onEdit}>
          <Pencil className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="sm" onClick={onDelete}>
          <Trash2 className="h-4 w-4 text-destructive" />
        </Button>
      </div>
    </div>
  );
}

function PaymentMethodForm({
  initial,
  onSave,
  onCancel,
  isSaving,
}: {
  initial?: PaymentMethod;
  onSave: (data: Record<string, any>) => void;
  onCancel: () => void;
  isSaving: boolean;
}) {
  const [type, setType] = useState(initial?.type || "credit_card");
  const [cardBrand, setCardBrand] = useState(initial?.cardBrand || "");
  const [cardLast4, setCardLast4] = useState(initial?.cardLast4 || "");
  const [cardExpMonth, setCardExpMonth] = useState(initial?.cardExpMonth?.toString() || "");
  const [cardExpYear, setCardExpYear] = useState(initial?.cardExpYear?.toString() || "");
  const [holderName, setHolderName] = useState(initial?.holderName || "");
  const [billingAddress, setBillingAddress] = useState(initial?.billingAddress || "");
  const [nickname, setNickname] = useState(initial?.nickname || "");
  const [isDefault, setIsDefault] = useState(initial?.isDefault || false);
  const [isThirdPartyPayer, setIsThirdPartyPayer] = useState(initial?.isThirdPartyPayer || false);
  const [thirdPartyPayerName, setThirdPartyPayerName] = useState(initial?.thirdPartyPayerName || "");
  const [thirdPartyPayerEmail, setThirdPartyPayerEmail] = useState(initial?.thirdPartyPayerEmail || "");
  const [thirdPartyPayerPhone, setThirdPartyPayerPhone] = useState(initial?.thirdPartyPayerPhone || "");
  const [thirdPartyPayerRelationship, setThirdPartyPayerRelationship] = useState(initial?.thirdPartyPayerRelationship || "");

  const handleSubmit = () => {
    onSave({
      type,
      cardBrand: cardBrand || null,
      cardLast4: cardLast4 || null,
      cardExpMonth: cardExpMonth ? parseInt(cardExpMonth) : null,
      cardExpYear: cardExpYear ? parseInt(cardExpYear) : null,
      holderName: holderName || null,
      billingAddress: billingAddress || null,
      nickname: nickname || null,
      isDefault,
      isThirdPartyPayer,
      thirdPartyPayerName: isThirdPartyPayer ? thirdPartyPayerName || null : null,
      thirdPartyPayerEmail: isThirdPartyPayer ? thirdPartyPayerEmail || null : null,
      thirdPartyPayerPhone: isThirdPartyPayer ? thirdPartyPayerPhone || null : null,
      thirdPartyPayerRelationship: isThirdPartyPayer ? thirdPartyPayerRelationship || null : null,
      status: "active",
    });
  };

  return (
    <Card className="border-dashed">
      <CardContent className="pt-5 space-y-4">
        <h3 className="text-sm font-semibold">{initial ? "Edit Payment Method" : "Add New Payment Method"}</h3>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label className="text-xs">Type</Label>
            <Select value={type} onValueChange={setType}>
              <SelectTrigger className="h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="credit_card">Credit Card</SelectItem>
                <SelectItem value="debit_card">Debit Card</SelectItem>
                <SelectItem value="bank_account">Bank Account</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label className="text-xs">Card Brand</Label>
            <Select value={cardBrand} onValueChange={setCardBrand}>
              <SelectTrigger className="h-9">
                <SelectValue placeholder="Select brand..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="visa">Visa</SelectItem>
                <SelectItem value="mastercard">Mastercard</SelectItem>
                <SelectItem value="amex">American Express</SelectItem>
                <SelectItem value="discover">Discover</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label className="text-xs">Last 4 Digits</Label>
            <Input
              value={cardLast4}
              onChange={(e) => setCardLast4(e.target.value.replace(/\D/g, "").slice(0, 4))}
              placeholder="1234"
              maxLength={4}
              className="h-9 font-mono"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-2">
              <Label className="text-xs">Exp Month</Label>
              <Select value={cardExpMonth} onValueChange={setCardExpMonth}>
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="MM" />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 12 }, (_, i) => (
                    <SelectItem key={i + 1} value={String(i + 1)}>
                      {String(i + 1).padStart(2, "0")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs">Exp Year</Label>
              <Select value={cardExpYear} onValueChange={setCardExpYear}>
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="YYYY" />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 10 }, (_, i) => {
                    const year = new Date().getFullYear() + i;
                    return (
                      <SelectItem key={year} value={String(year)}>
                        {year}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <Label className="text-xs">Cardholder Name</Label>
            <Input
              value={holderName}
              onChange={(e) => setHolderName(e.target.value)}
              placeholder="Name on card"
              className="h-9"
            />
          </div>

          <div className="space-y-2">
            <Label className="text-xs">Nickname (optional)</Label>
            <Input
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="e.g. Personal Visa"
              className="h-9"
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label className="text-xs">Billing Address</Label>
          <Input
            value={billingAddress}
            onChange={(e) => setBillingAddress(e.target.value)}
            placeholder="123 Main St, City, State, ZIP"
            className="h-9"
          />
        </div>

        <div className="flex items-center gap-3">
          <Switch checked={isDefault} onCheckedChange={setIsDefault} />
          <Label className="text-sm">Set as default payment method</Label>
        </div>

        <Separator />

        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <Switch checked={isThirdPartyPayer} onCheckedChange={setIsThirdPartyPayer} />
            <div>
              <Label className="text-sm">Third-party payer</Label>
              <p className="text-xs text-muted-foreground">Someone else is responsible for paying this user's bills</p>
            </div>
          </div>

          {isThirdPartyPayer && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pl-6 border-l-2 border-blue-200 dark:border-blue-800">
              <div className="space-y-2">
                <Label className="text-xs">Payer Name</Label>
                <Input
                  value={thirdPartyPayerName}
                  onChange={(e) => setThirdPartyPayerName(e.target.value)}
                  placeholder="Full name"
                  className="h-9"
                />
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Payer Email</Label>
                <Input
                  value={thirdPartyPayerEmail}
                  onChange={(e) => setThirdPartyPayerEmail(e.target.value)}
                  placeholder="email@example.com"
                  type="email"
                  className="h-9"
                />
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Payer Phone</Label>
                <Input
                  value={thirdPartyPayerPhone}
                  onChange={(e) => setThirdPartyPayerPhone(e.target.value)}
                  placeholder="+1 555 123 4567"
                  className="h-9"
                />
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Relationship</Label>
                <Select value={thirdPartyPayerRelationship} onValueChange={setThirdPartyPayerRelationship}>
                  <SelectTrigger className="h-9">
                    <SelectValue placeholder="Select..." />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="employer">Employer</SelectItem>
                    <SelectItem value="parent">Parent / Guardian</SelectItem>
                    <SelectItem value="spouse">Spouse / Partner</SelectItem>
                    <SelectItem value="company">Company</SelectItem>
                    <SelectItem value="organization">Organization</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 pt-2">
          <Button size="sm" onClick={handleSubmit} disabled={isSaving}>
            {isSaving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            <Save className="h-4 w-4 mr-2" />
            {initial ? "Update" : "Add Payment Method"}
          </Button>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function AddressesTab({ data, userId }: { data: UserProfileData; userId: string }) {
  const { addresses } = data;
  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <h2 className="text-xl font-bold">Contact Addresses</h2>
        <Button size="sm">
          <Plus className="h-4 w-4 mr-2" />
          Add Address
        </Button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {addresses.length === 0 ? (
          <Card className="col-span-full">
            <CardContent className="py-12 text-center text-muted-foreground">No addresses configured.</CardContent>
          </Card>
        ) : (
          addresses.map(addr => (
            <Card key={addr.id}>
              <CardHeader className="pb-2">
                <div className="flex justify-between items-start">
                  <Badge variant="outline" className="capitalize">{addr.addressType}</Badge>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon" className="h-8 w-8"><Pencil className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive"><Trash2 className="h-4 w-4" /></Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-1">
                <p className="font-medium">{addr.line1}</p>
                {addr.line2 && <p className="text-sm">{addr.line2}</p>}
                <p className="text-sm">{addr.city}, {addr.state} {addr.postalCode}</p>
                <p className="text-sm">{addr.country}</p>
              </CardContent>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}

function TicketsTab({ data, userId }: { data: UserProfileData; userId: string }) {
  const { data: tickets, isLoading } = useQuery<SupportTicket[]>({
    queryKey: ["/api/crm/users", userId, "tickets"],
  });

  if (isLoading) return <Loader2 className="h-8 w-8 animate-spin mx-auto mt-12" />;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Support Tickets</CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Ticket #</TableHead>
              <TableHead>Subject</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Priority</TableHead>
              <TableHead>Created</TableHead>
              <TableHead className="w-32"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!tickets || tickets.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">No support tickets found.</TableCell>
              </TableRow>
            ) : (
              tickets.map(ticket => (
                <TableRow key={ticket.id}>
                  <TableCell className="font-mono text-xs">{ticket.ticketNumber}</TableCell>
                  <TableCell>{ticket.subject}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{ticket.status}</Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">{ticket.priority}</Badge>
                  </TableCell>
                  <TableCell>{ticket.createdAt && new Date(ticket.createdAt).toLocaleDateString()}</TableCell>
                  <TableCell>
                    <InvestigateTicketButton ticket={ticket} userId={userId} />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function PreferencesTab({ data, userId }: { data: UserProfileData; userId: string }) {
  const { preferences } = data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>User Preferences</CardTitle>
        <CardDescription>Notification and communication preferences.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <Label>Email Notifications</Label>
            <Switch checked={preferences?.emailNotifications ?? true} />
          </div>
          <div className="flex items-center justify-between">
            <Label>SMS Notifications</Label>
            <Switch checked={preferences?.smsNotifications ?? true} />
          </div>
          <div className="flex items-center justify-between">
            <Label>Push Notifications</Label>
            <Switch checked={preferences?.pushNotifications ?? true} />
          </div>
          <div className="flex items-center justify-between">
            <Label>Marketing Communications</Label>
            <Switch checked={preferences?.marketingEmails ?? false} />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function CommsTab({ data, userId }: { data: UserProfileData; userId: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Communication History</CardTitle>
      </CardHeader>
      <CardContent className="py-12 text-center text-muted-foreground">
        <Mail className="h-12 w-12 mx-auto mb-3 opacity-20" />
        <p>No recent communications found.</p>
      </CardContent>
    </Card>
  );
}

function DeviceHistoryTab({ userId }: { userId: string }) {
  const { data: history, isLoading } = useQuery<any[]>({
    queryKey: ["/api/crm/users", userId, "devices"],
  });

  if (isLoading) return <Loader2 className="h-8 w-8 animate-spin mx-auto mt-12" />;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Device History</CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Device Model</TableHead>
              <TableHead>IMEI</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Activated</TableHead>
              <TableHead>Deactivated</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!history || history.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center py-8 text-muted-foreground">No device history found.</TableCell>
              </TableRow>
            ) : (
              history.map(item => (
                <TableRow key={item.id}>
                  <TableCell>{item.deviceModel}</TableCell>
                  <TableCell className="font-mono text-xs">{item.imei}</TableCell>
                  <TableCell>
                    <Badge variant={item.isActive ? "default" : "secondary"}>{item.isActive ? "Active" : "Inactive"}</Badge>
                  </TableCell>
                  <TableCell>{item.activatedAt ? new Date(item.activatedAt).toLocaleDateString() : "-"}</TableCell>
                  <TableCell>{item.deactivatedAt ? new Date(item.deactivatedAt).toLocaleDateString() : "-"}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function LogsTab({ data, userId }: { data: UserProfileData; userId: string }) {
  const { logs } = data;
  const [apiLogPage, setApiLogPage] = useState(0);
  const [apiLogLimit] = useState(10);
  const [apiLogTimeframe, setApiLogTimeframe] = useState("all");

  const { data: apiLogsData, isLoading: apiLogsLoading } = useQuery<{
    logs: any[];
    total: number;
    limit: number;
    offset: number;
  }>({
    queryKey: ["/api/admin/users", userId, "api-logs", apiLogPage, apiLogTimeframe],
    queryFn: async () => {
      const res = await fetch(`/api/admin/users/${userId}/api-logs?limit=${apiLogLimit}&offset=${apiLogPage * apiLogLimit}&timeframe=${apiLogTimeframe}`);
      if (!res.ok) throw new Error("Failed to fetch API logs");
      return res.json();
    },
    enabled: !!userId,
  });

  const apiLogs = apiLogsData?.logs || [];
  const apiLogsTotal = apiLogsData?.total || 0;
  const totalPages = Math.ceil(apiLogsTotal / apiLogLimit);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2 text-lg">
              <Clock className="h-5 w-5" />
              Activity Logs
            </CardTitle>
            <CardDescription>
              User login/logout and session activity.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Action</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Timestamp</TableHead>
                  <TableHead>IP Address</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>ISP</TableHead>
                  <TableHead>Connection</TableHead>
                  <TableHead>Device/Browser</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logs.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center py-8 text-muted-foreground">
                      No activity logs found for this user.
                    </TableCell>
                  </TableRow>
                ) : (
                  logs.map((log: any) => (
                    <TableRow key={log.id}>
                      <TableCell className="font-medium">{log.action}</TableCell>
                      <TableCell>
                        <Badge variant={log.status === "success" ? "secondary" : "destructive"} className={log.status === "success" ? "bg-green-100 text-green-800" : ""}>
                          {log.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {log.timestamp ? new Date(log.timestamp).toLocaleString() : "N/A"}
                      </TableCell>
                      <TableCell className="font-mono text-xs">{log.ipAddress || "Unknown"}</TableCell>
                      <TableCell>{log.location || "Unknown"}</TableCell>
                      <TableCell className="max-w-[150px] truncate" title={log.isp || ""}>
                        {log.isp || "Unknown"}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={
                          log.connectionType === "5G" ? "border-blue-300 text-blue-700" :
                          log.connectionType === "LTE" ? "border-orange-300 text-orange-700" :
                          log.connectionType === "WiFi" ? "border-green-300 text-green-700" :
                          "border-gray-300 text-gray-700"
                        }>
                          {log.connectionType || "Unknown"}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-[200px] truncate" title={log.deviceInfo || log.userAgent || ""}>
                        {log.deviceInfo || log.userAgent || "Unknown"}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-4">
          <div>
            <CardTitle className="flex items-center gap-2 text-lg">
              <BarChart3 className="h-5 w-5" />
              API Call History
            </CardTitle>
            <CardDescription>
              Detailed history of API requests made by this user.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Select value={apiLogTimeframe} onValueChange={(v) => { setApiLogTimeframe(v); setApiLogPage(0); }}>
              <SelectTrigger className="w-[150px]">
                <SelectValue placeholder="Timeframe" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Time</SelectItem>
                <SelectItem value="1h">Last Hour</SelectItem>
                <SelectItem value="6h">Last 6 Hours</SelectItem>
                <SelectItem value="24h">Last 24 Hours</SelectItem>
                <SelectItem value="48h">Last 48 Hours</SelectItem>
                <SelectItem value="30d">Last 30 Days</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          <div className="rounded-md border mb-4">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Method</TableHead>
                  <TableHead>Endpoint</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Duration</TableHead>
                  <TableHead>Timestamp</TableHead>
                  <TableHead>IP Address</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {apiLogsLoading ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8">
                      <Loader2 className="h-6 w-6 animate-spin mx-auto text-muted-foreground" />
                    </TableCell>
                  </TableRow>
                ) : apiLogs.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                      No API call logs found for this timeframe.
                    </TableCell>
                  </TableRow>
                ) : (
                  apiLogs.map((log: any) => (
                    <TableRow key={log.id}>
                      <TableCell>
                        <Badge variant="outline" className="font-mono">
                          {log.method}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{log.endpoint}</TableCell>
                      <TableCell>
                        <Badge 
                          variant={log.statusCode < 400 ? "secondary" : "destructive"}
                          className={log.statusCode < 400 ? "bg-green-100 text-green-800" : ""}
                        >
                          {log.statusCode}
                        </Badge>
                      </TableCell>
                      <TableCell>{log.duration}ms</TableCell>
                      <TableCell>
                        {log.createdAt ? new Date(log.createdAt).toLocaleString() : "N/A"}
                      </TableCell>
                      <TableCell className="font-mono text-xs">{log.ipAddress || "Unknown"}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between">
              <div className="text-sm text-muted-foreground">
                Showing {apiLogPage * apiLogLimit + 1} to {Math.min((apiLogPage + 1) * apiLogLimit, apiLogsTotal)} of {apiLogsTotal} logs
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setApiLogPage(p => Math.max(0, p - 1))}
                  disabled={apiLogPage === 0}
                >
                  <ChevronLeftCircle className="h-4 w-4 mr-1" />
                  Previous
                </Button>
                <div className="text-sm font-medium">
                  Page {apiLogPage + 1} of {totalPages}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setApiLogPage(p => Math.min(totalPages - 1, p + 1))}
                  disabled={apiLogPage >= totalPages - 1}
                >
                  Next
                  <ChevronRightCircle className="h-4 w-4 ml-1" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function GroupTab({ data, userId }: { data: UserProfileData; userId: string }) {
  const { preferences } = data;
  const { toast } = useToast();

  const form = useForm({
    defaultValues: {
      commsGroupId: preferences?.commsGroupId || "",
      linkedAccountIds: Array.isArray(preferences?.linkedAccountIds) ? preferences.linkedAccountIds.join(", ") : (preferences?.linkedAccountIds || ""),
    }
  });

  const updateMutation = useMutation({
    mutationFn: async (values: any) => {
      const linkedAccountIdsArray = values.linkedAccountIds ? values.linkedAccountIds.split(",").map((s: string) => s.trim()).filter(Boolean) : [];
      await apiRequest("PUT", `/api/crm/users/${userId}/preferences`, {
        ...preferences,
        userId,
        commsGroupId: values.commsGroupId,
        linkedAccountIds: linkedAccountIdsArray,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", userId] });
      toast({ title: "Group settings updated", description: "The user's account grouping has been updated successfully." });
    },
    onError: (error: Error) => {
      toast({ title: "Update failed", description: error.message, variant: "destructive" });
    }
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Users className="h-5 w-5" />
          Linked Accounts & Group
        </CardTitle>
        <CardDescription>
          Manage account grouping for shared/pooled notifications and plans.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit((v) => updateMutation.mutate(v))} className="space-y-6">
            <div className="space-y-4">
              <FormField
                control={form.control}
                name="commsGroupId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Comms Group ID</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder="e.g. GRP-FAMILY-001" />
                    </FormControl>
                    <p className="text-sm text-muted-foreground mt-1">
                      Users with the same Group ID share notification policies and pooled plan alerts.
                    </p>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="linkedAccountIds"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Linked Account IDs</FormLabel>
                    <FormControl>
                      <Textarea {...field} placeholder="Comma-separated user IDs, e.g. usr_abc123, usr_def456" />
                    </FormControl>
                    <p className="text-sm text-muted-foreground mt-1">
                      Other accounts linked for grouped billing, shared usage alerts, and family plan notifications.
                    </p>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <div className="flex justify-end pt-4">
              <Button type="submit" disabled={updateMutation.isPending}>
                {updateMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                Save Changes
              </Button>
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}

export default function AdminUserProfile() {
  const params = useParams<{ id: string }>();
  const [location] = useLocation();
  const userId = params.id;

  const queryParams = new URLSearchParams(location.split("?")[1]);
  const defaultTab = queryParams.get("tab") || "overview";

  const { data, isLoading, error } = useQuery<UserProfileData>({
    queryKey: ["/api/crm/users", userId],
    enabled: !!userId,
    refetchInterval: 15000,
  });

  if (isLoading) {
    return (
      <div className="min-h-screen bg-muted flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-muted">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <Link href="/admin/users">
            <Button variant="ghost" size="sm" className="gap-1 text-muted-foreground hover:text-foreground mb-4">
              <ChevronLeft className="h-4 w-4" />
              Back to Users
            </Button>
          </Link>
          <Card>
            <CardContent className="py-12 text-center text-muted-foreground">
              <UserIcon className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
              <p className="text-lg font-medium">User not found</p>
              <p className="text-sm">The requested user could not be loaded.</p>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  const { user, oxioLine } = data;

  return (
    <div className="min-h-screen bg-muted">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <Link href="/admin/users">
          <Button variant="ghost" size="sm" className="gap-1 text-muted-foreground hover:text-foreground mb-6">
            <ChevronLeft className="h-4 w-4" />
            Back to Users
          </Button>
        </Link>

        <Card className="mb-6">
          <CardContent className="pt-6">
            <div className="flex items-center gap-6">
              {user.profileImage ? (
                <img
                  src={user.profileImage}
                  alt={user.name || user.email}
                  className="h-20 w-20 rounded-full object-cover border-2 border-border"
                />
              ) : (
                <div className="h-20 w-20 rounded-full border flex items-center justify-center text-2xl font-bold text-muted-foreground border-2 border-border">
                  {getInitials(user.name, user.email)}
                </div>
              )}
              <div className="flex-1">
                <div className="flex items-center gap-3 mb-1 flex-wrap">
                  <h1 className="text-2xl font-bold">{user.name || "Unnamed User"}</h1>
                  {getRoleBadge(user.role)}
                </div>
                <p className="text-muted-foreground flex items-center gap-2">
                  <Mail className="h-4 w-4" />
                  {user.email}
                </p>
                <p className="text-sm text-muted-foreground flex items-center gap-2 mt-1">
                  <Calendar className="h-4 w-4" />
                  Member since {user.createdAt ? new Date(user.createdAt).toLocaleDateString() : "Unknown"}
                </p>
                <UserOxioPanel user={user} line={oxioLine} />
              </div>
            </div>
          </CardContent>
        </Card>
        <div className="mb-6">
          <StaffLineActivation userId={user.id} base="/api/crm/users" />
        </div>

        <Network360AgentChat />

        <div className="mb-6">
          <StaffPlanBalances userId={user.id} />
        </div>

        <Tabs defaultValue={defaultTab}>
          <TabsList className="mb-6 flex-wrap h-auto gap-1">
            <TabsTrigger value="overview" className="gap-2">
              <UserIcon className="h-4 w-4" />
              Overview
            </TabsTrigger>
            <TabsTrigger value="plans" className="gap-2">
              <Wifi className="h-4 w-4" />
              Service Plans
            </TabsTrigger>
            <TabsTrigger value="events" className="gap-2">
              <Activity className="h-4 w-4" />
              Events
            </TabsTrigger>
            <TabsTrigger value="usage" className="gap-2">
              <BarChart3 className="h-4 w-4" />
              Usage
            </TabsTrigger>
            <TabsTrigger value="payments" className="gap-2">
              <CreditCard className="h-4 w-4" />
              Payments
            </TabsTrigger>
            <TabsTrigger value="payment-methods" className="gap-2">
              <Wallet className="h-4 w-4" />
              Payment Methods
            </TabsTrigger>
            <TabsTrigger value="addresses" className="gap-2">
              <MapPin className="h-4 w-4" />
              Contact & Addresses
            </TabsTrigger>
            <TabsTrigger value="contracts" className="gap-2">
              <FileCheck className="h-4 w-4" />
              Contracts
            </TabsTrigger>
            <TabsTrigger value="tickets" className="gap-2">
              <FileText className="h-4 w-4" />
              Tickets
            </TabsTrigger>
            <TabsTrigger value="preferences" className="gap-2">
              <Settings className="h-4 w-4" />
              Preferences
            </TabsTrigger>
            <TabsTrigger value="comms" className="gap-2">
              <Bell className="h-4 w-4" />
              Comms
            </TabsTrigger>
            <TabsTrigger value="devices" className="gap-2">
              <Smartphone className="h-4 w-4" />
              Devices
            </TabsTrigger>
            <TabsTrigger value="logs" className="gap-2">
              <Clock className="h-4 w-4" />
              Logs
            </TabsTrigger>
            <TabsTrigger value="group" className="gap-2">
              <Users className="h-4 w-4" />
              Groups
            </TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <OverviewTab data={data} userId={userId!} />
          </TabsContent>
          <TabsContent value="plans">
            <ServicePlansTab userId={userId!} />
          </TabsContent>
          <TabsContent value="events">
            <AccountEventsTimeline userId={userId!} />
          </TabsContent>
          <TabsContent value="usage">
            <UsageTab userId={userId!} />
          </TabsContent>
          <TabsContent value="payments">
            <PaymentsTab userId={userId!} />
          </TabsContent>
          <TabsContent value="payment-methods">
            <PaymentMethodsTab userId={userId!} />
          </TabsContent>
          <TabsContent value="addresses">
            <AddressesTab data={data} userId={userId!} />
          </TabsContent>
          <TabsContent value="tickets">
            <TicketsTab data={data} userId={userId!} />
          </TabsContent>
          <TabsContent value="contracts">
            <DeviceHistoryTab userId={userId!} />
          </TabsContent>
          <TabsContent value="preferences">
            <PreferencesTab data={data} userId={userId!} />
          </TabsContent>
          <TabsContent value="comms">
            <CommsTab data={data} userId={userId!} />
          </TabsContent>
          <TabsContent value="devices">
            <DeviceHistoryTab userId={userId!} />
          </TabsContent>
          <TabsContent value="logs">
            <LogsTab data={data} userId={userId!} />
          </TabsContent>
          <TabsContent value="group">
            <GroupTab data={data} userId={userId!} />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

function InvestigateTicketButton({ ticket, userId }: { ticket: SupportTicket; userId: string }) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const mutation = useMutation({
    mutationFn: async () => {
      const body = {
        title: `Investigate: ${ticket.subject}`,
        severity: ticket.priority === "urgent" ? "critical" : ticket.priority === "high" ? "high" : "medium",
        subscriberId: userId,
        ticketId: ticket.id,
        summary: `Investigation opened from support ticket ${ticket.ticketNumber}.`,
        tags: [ticket.priority || "ticket"].filter(Boolean),
      };
      const res = await apiRequest("POST", "/api/investigations", body);
      return res.json();
    },
    onSuccess: (created: { id: string }) => {
      toast({ title: "Investigation created" });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations"] });
      navigate(`/admin/investigations/${created.id}`);
    },
    onError: (err: any) =>
      toast({ title: "Failed to start investigation", description: err?.message, variant: "destructive" }),
  });
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => mutation.mutate()}
      disabled={mutation.isPending}
      className="gap-1 h-7"
      data-testid={`button-investigate-ticket-${ticket.id}`}
    >
      <Search className="h-3.5 w-3.5" />
      Investigate
    </Button>
  );
}
