import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { User as UserIcon, MapPin, Bell, Save, Plus, Trash2, Loader2, ShieldCheck, QrCode, Copy, Check, XCircle } from "lucide-react";
import { SecuritySettingsSection } from "@/components/SecuritySettingsSection";
import { AutoReloadSettings } from "@/components/AutoReloadSettings";
import { MyNetworkAgentChat } from "@/components/scoped-agents";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useCountdown } from "@/hooks/use-countdown";
import type { UserProfile, UserPreferences, UserAddress } from "@shared/schema";

const profileSchema = z.object({
  phone: z.string().optional(),
  secondaryEmail: z.string().email().or(z.literal("")).optional(),
  company: z.string().optional(),
  jobTitle: z.string().optional(),
});
type ProfileForm = z.infer<typeof profileSchema>;

const addressSchema = z.object({
  addressType: z.enum(["billing", "shipping", "notification"]),
  label: z.string().optional(),
  line1: z.string().min(1, "Address required"),
  line2: z.string().optional(),
  city: z.string().min(1, "City required"),
  state: z.string().optional(),
  postalCode: z.string().optional(),
  country: z.string().default("US"),
  isPrimary: z.boolean().default(false),
});
type AddressForm = z.infer<typeof addressSchema>;

function ProfileSection() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const profileQuery = useQuery<UserProfile | null>({ queryKey: ["/api/v1/me/profile"] });

  const form = useForm<ProfileForm>({
    resolver: zodResolver(profileSchema),
    defaultValues: { phone: "", secondaryEmail: "", company: "", jobTitle: "" },
  });

  useEffect(() => {
    if (profileQuery.data) {
      form.reset({
        phone: profileQuery.data.phone ?? "",
        secondaryEmail: profileQuery.data.secondaryEmail ?? "",
        company: profileQuery.data.company ?? "",
        jobTitle: profileQuery.data.jobTitle ?? "",
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileQuery.data]);

  const save = useMutation({
    mutationFn: async (data: ProfileForm) => apiRequest("PUT", "/api/v1/me/profile", data),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/profile"] });
      toast({ title: t("subscriber.settings.profileSaved") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  if (profileQuery.isLoading) return <Skeleton className="h-48 w-full" />;

  return (
    <Card data-testid="card-profile">
      <CardHeader>
        <div className="flex items-center gap-2">
          <UserIcon className="h-5 w-5 text-muted-foreground" />
          <CardTitle>{t("subscriber.settings.profile")}</CardTitle>
        </div>
        <CardDescription>{t("subscriber.settings.profileDesc")}</CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit((d) => save.mutate(d))} className="space-y-3">
            <FormField
              control={form.control}
              name="phone"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("subscriber.settings.phone")}</FormLabel>
                  <FormControl>
                    <Input {...field} data-testid="input-phone" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="secondaryEmail"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("subscriber.settings.secondaryEmail")}</FormLabel>
                  <FormControl>
                    <Input type="email" {...field} data-testid="input-secondary-email" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid grid-cols-2 gap-3">
              <FormField
                control={form.control}
                name="company"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("subscriber.settings.company")}</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-company" />
                    </FormControl>
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="jobTitle"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("subscriber.settings.jobTitle")}</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-job-title" />
                    </FormControl>
                  </FormItem>
                )}
              />
            </div>
            <Button type="submit" disabled={save.isPending} data-testid="button-save-profile">
              {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              <Save className="h-3.5 w-3.5 mr-1.5" />
              {t("common.save")}
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}

// Task #671: personal referral QR code + link, revealed on demand. Clicking
// the QR or the link expands the My Network agent chat seeded with an
// invite-a-friend prompt so the invite can be sent conversationally.
// Task #745: QR is visible for exactly 60 seconds with a live countdown, then
// auto-hides. Clicking the button again re-fetches fresh data.
function ReferralCard() {
  const { toast } = useToast();
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [expired, setExpired] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const countdown = useCountdown(expiresAt);

  const referralQuery = useQuery<{ code: string; url: string; qrDataUrl: string }>({
    queryKey: ["/api/v1/me/referral"],
    enabled: expiresAt !== null,
  });

  // Task #676: pending/accepted counts of invites attributed to this user.
  // Task #748: also carries cap (10) and used (pending+accepted count).
  const summaryQuery = useQuery<{
    pending: number;
    accepted: number;
    total: number;
    used: number;
    cap: number;
    invites: Array<{ id: string; email: string; status: string; createdAt: string | null }>;
  }>({
    queryKey: ["/api/v1/me/referral/summary"],
    enabled: expiresAt !== null,
  });

  // Task #751 — retract a pending referral invite.
  const retract = useMutation({
    mutationFn: async (inviteId: string) =>
      apiRequest("DELETE", `/api/v1/me/referral/invites/${inviteId}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/referral/summary"] });
      toast({ title: "Invite retracted" });
    },
    onError: (err: Error) =>
      toast({ title: "Could not retract invite", description: err.message, variant: "destructive" }),
  });

  // Auto-hide after 60 s; briefly show "Expired" message before fully hiding.
  useEffect(() => {
    if (!expiresAt) return;
    const id = setTimeout(() => {
      setExpired(true);
      setTimeout(() => {
        setExpiresAt(null);
        setExpired(false);
        queryClient.removeQueries({ queryKey: ["/api/v1/me/referral"] });
        queryClient.removeQueries({ queryKey: ["/api/v1/me/referral/summary"] });
      }, 500);
    }, 60_000);
    return () => clearTimeout(id);
  }, [expiresAt]);

  const reveal = () => {
    setExpiresAt(Date.now() + 60_000);
    setExpired(false);
  };

  const copyLink = async () => {
    if (!referralQuery.data?.url) return;
    try {
      await navigator.clipboard.writeText(referralQuery.data.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: "Could not copy link", variant: "destructive" });
    }
  };

  const isHidden = expiresAt === null;

  return (
    <Card data-testid="card-referral">
      <CardHeader>
        <div className="flex items-center gap-2">
          <QrCode className="h-5 w-5 text-muted-foreground" />
          <CardTitle>Invite a friend</CardTitle>
        </div>
        <CardDescription>
          Share your personal referral QR code or link. Friends who scan it can request an
          invitation — they always join as regular users.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isHidden ? (
          <Button variant="outline" onClick={reveal} data-testid="button-reveal-referral">
            <QrCode className="h-3.5 w-3.5 mr-1.5" />
            My referral QR code
          </Button>
        ) : referralQuery.isLoading ? (
          <Skeleton className="h-64 w-full" />
        ) : referralQuery.isError || !referralQuery.data ? (
          <p className="text-sm text-destructive">Could not load your referral code. Please try again.</p>
        ) : (
          <div className="space-y-3">
            {/* Countdown / expired badge */}
            <div>
              {expired ? (
                <span
                  className="inline-block bg-amber-100 text-amber-800 rounded-full px-2 py-0.5 text-xs font-mono"
                  data-testid="badge-referral-expired"
                >
                  Expired — press reveal to refresh
                </span>
              ) : countdown !== null && (
                <span
                  className="inline-block bg-amber-100 text-amber-800 rounded-full px-2 py-0.5 text-xs font-mono"
                  data-testid="badge-referral-countdown"
                >
                  {countdown === "0:00"
                    ? "Expired — press reveal to refresh"
                    : `Expires in ${countdown}`}
                </span>
              )}
            </div>
            <div className="flex flex-col sm:flex-row gap-4 items-start">
              <button
                type="button"
                onClick={() => setChatOpen(true)}
                title="Open the invite assistant"
                className="rounded-lg border p-2 bg-white hover:ring-2 hover:ring-sky-400 transition-shadow"
                data-testid="img-referral-qr"
              >
                <img src={referralQuery.data.qrDataUrl} alt="My referral QR code" className="h-48 w-48" />
              </button>
              <div className="space-y-2 min-w-0 flex-1">
                <p className="text-sm text-muted-foreground">
                  Anyone who scans this code lands on your personal referral page and can enter
                  their email to receive an invitation attributed to you.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setChatOpen(true)}
                    className="text-xs font-mono text-sky-700 dark:text-sky-300 underline underline-offset-2 truncate text-left"
                    data-testid="link-referral-url"
                  >
                    {referralQuery.data.url}
                  </button>
                  <Button size="sm" variant="outline" onClick={copyLink} data-testid="button-copy-referral">
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Tip: click the QR code or the link to invite a friend right here with your
                  network assistant.
                </p>
              </div>
            </div>
            <div className="rounded-md border p-3 space-y-2" data-testid="section-referral-summary">
              <p className="text-sm font-medium">Your referrals</p>
              {summaryQuery.isLoading ? (
                <Skeleton className="h-10 w-full" />
              ) : summaryQuery.isError || !summaryQuery.data ? (
                <p className="text-xs text-muted-foreground">Could not load your referral stats.</p>
              ) : (
                <>
                  {/* Task #748: cap usage indicator */}
                  <p
                    className="text-xs text-muted-foreground"
                    data-testid="text-referral-cap-usage"
                  >
                    <span className="font-semibold text-foreground">
                      {summaryQuery.data.used}
                    </span>{" "}
                    / {summaryQuery.data.cap} invites used
                  </p>
                  {summaryQuery.data.used >= summaryQuery.data.cap && (
                    <p
                      className="text-xs text-amber-600 dark:text-amber-400"
                      data-testid="text-referral-cap-reached"
                    >
                      Invite limit reached — slots free up when pending invites expire.
                    </p>
                  )}
                  {summaryQuery.data.total === 0 ? (
                    <p className="text-xs text-muted-foreground" data-testid="text-referral-empty">
                      No invites yet — share your link to get started.
                    </p>
                  ) : (
                    <>
                      <div className="flex items-center gap-4 text-sm">
                        <span data-testid="text-referral-pending">
                          <span className="font-semibold">{summaryQuery.data.pending}</span>{" "}
                          <span className="text-muted-foreground">pending</span>
                        </span>
                        <span data-testid="text-referral-accepted">
                          <span className="font-semibold">{summaryQuery.data.accepted}</span>{" "}
                          <span className="text-muted-foreground">joined</span>
                        </span>
                      </div>
                      <ul className="space-y-1">
                        {summaryQuery.data.invites.slice(0, 5).map((inv, i) => (
                          <li
                            key={`${inv.email}-${i}`}
                            className="flex items-center justify-between gap-2 text-xs"
                            data-testid={`row-referral-invite-${i}`}
                          >
                            <span className="truncate font-mono">{inv.email}</span>
                            <div className="flex items-center gap-1 shrink-0">
                              <span
                                className={
                                  inv.status === "accepted"
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : inv.status === "pending"
                                      ? "text-amber-600 dark:text-amber-400"
                                      : "text-muted-foreground"
                                }
                              >
                                {inv.status === "accepted" ? "joined" : inv.status}
                              </span>
                              {inv.status === "pending" && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-5 px-1 text-xs text-muted-foreground hover:text-destructive"
                                  disabled={retract.isPending}
                                  onClick={() => retract.mutate(inv.id)}
                                  data-testid={`button-retract-invite-${i}`}
                                  title="Retract this invite"
                                >
                                  {retract.isPending ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <XCircle className="h-3 w-3" />
                                  )}
                                  <span className="ml-0.5">Retract</span>
                                </Button>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                      {summaryQuery.data.total > 5 && (
                        <p className="text-xs text-muted-foreground">
                          +{summaryQuery.data.total - 5} more
                        </p>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
            {/* Task #748: suppress the invite chat when the cap is reached */}
            {chatOpen && !(summaryQuery.data && summaryQuery.data.used >= summaryQuery.data.cap) && (
              <MyNetworkAgentChat
                initiallyExpanded
                seedAssistantMessage={
                  "Let's invite a friend! Their email is waiting to be entered — type your friend's email address below and I'll prepare the invitation (you'll get to confirm before it's sent)."
                }
              />
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AddressesSection() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const addressesQuery = useQuery<UserAddress[]>({ queryKey: ["/api/v1/me/addresses"] });
  const [open, setOpen] = useState(false);

  const form = useForm<AddressForm>({
    resolver: zodResolver(addressSchema),
    defaultValues: {
      addressType: "billing",
      label: "",
      line1: "",
      line2: "",
      city: "",
      state: "",
      postalCode: "",
      country: "US",
      isPrimary: false,
    },
  });

  const add = useMutation({
    mutationFn: async (data: AddressForm) => apiRequest("POST", "/api/v1/me/addresses", data),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/addresses"] });
      setOpen(false);
      form.reset();
      toast({ title: t("subscriber.settings.addressAdded") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/v1/me/addresses/${id}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/addresses"] });
      toast({ title: t("subscriber.settings.addressRemoved") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  return (
    <Card data-testid="card-addresses">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MapPin className="h-5 w-5 text-muted-foreground" />
            <CardTitle>{t("subscriber.settings.addresses")}</CardTitle>
          </div>
          <Button size="sm" onClick={() => setOpen(true)} data-testid="button-add-address">
            <Plus className="h-3.5 w-3.5 mr-1.5" />
            {t("subscriber.settings.addAddress")}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {addressesQuery.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : (addressesQuery.data?.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">
            {t("subscriber.settings.noAddresses")}
          </p>
        ) : (
          <div className="space-y-2">
            {(addressesQuery.data || []).map((a) => (
              <div
                key={a.id}
                className="flex items-start justify-between gap-2 p-3 border rounded-md"
                data-testid={`row-address-${a.id}`}
              >
                <div className="text-sm">
                  <div className="font-medium capitalize">
                    {a.addressType}
                    {a.label && <span className="text-muted-foreground"> · {a.label}</span>}
                  </div>
                  <div className="text-muted-foreground">
                    {a.line1}
                    {a.line2 && `, ${a.line2}`}, {a.city}
                    {a.state && `, ${a.state}`} {a.postalCode}, {a.country}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => remove.mutate(a.id)}
                  disabled={remove.isPending}
                  data-testid={`button-remove-address-${a.id}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-testid="dialog-add-address">
          <DialogHeader>
            <DialogTitle>{t("subscriber.settings.addAddress")}</DialogTitle>
          </DialogHeader>
          <Form {...form}>
            <form onSubmit={form.handleSubmit((d) => add.mutate(d))} className="space-y-3">
              <FormField
                control={form.control}
                name="addressType"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("subscriber.settings.addressType")}</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger data-testid="select-address-type">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="billing">Billing</SelectItem>
                        <SelectItem value="shipping">Shipping</SelectItem>
                        <SelectItem value="notification">Notification</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="line1"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("subscriber.settings.line1")}</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-line1" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="line2"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("subscriber.settings.line2")}</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-line2" />
                    </FormControl>
                  </FormItem>
                )}
              />
              <div className="grid grid-cols-2 gap-3">
                <FormField
                  control={form.control}
                  name="city"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("subscriber.settings.city")}</FormLabel>
                      <FormControl>
                        <Input {...field} data-testid="input-city" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="state"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("subscriber.settings.state")}</FormLabel>
                      <FormControl>
                        <Input {...field} data-testid="input-state" />
                      </FormControl>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="postalCode"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("subscriber.settings.postalCode")}</FormLabel>
                      <FormControl>
                        <Input {...field} data-testid="input-postal" />
                      </FormControl>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="country"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("subscriber.settings.country")}</FormLabel>
                      <FormControl>
                        <Input {...field} data-testid="input-country" />
                      </FormControl>
                    </FormItem>
                  )}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={add.isPending} data-testid="button-submit-address">
                  {add.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                  {t("common.save")}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function PreferencesSection() {
  const { t, setLanguage } = useLanguage();
  const { toast } = useToast();
  const prefsQuery = useQuery<UserPreferences | null>({ queryKey: ["/api/v1/me/preferences"] });

  const [emailNotifications, setEmailNotifications] = useState(true);
  const [smsNotifications, setSmsNotifications] = useState(false);
  const [pushNotifications, setPushNotifications] = useState(true);
  const [marketingEmails, setMarketingEmails] = useState(false);
  const [billingAlerts, setBillingAlerts] = useState(true);
  const [language, setLanguageLocal] = useState("en");

  useEffect(() => {
    if (prefsQuery.data) {
      setEmailNotifications(prefsQuery.data.emailNotifications ?? true);
      setSmsNotifications(prefsQuery.data.smsNotifications ?? false);
      setPushNotifications(prefsQuery.data.pushNotifications ?? true);
      setMarketingEmails(prefsQuery.data.marketingEmails ?? false);
      setBillingAlerts(prefsQuery.data.billingAlerts ?? true);
      setLanguageLocal(prefsQuery.data.language ?? "en");
    }
  }, [prefsQuery.data]);

  const save = useMutation({
    mutationFn: async () =>
      apiRequest("PUT", "/api/v1/me/preferences", {
        emailNotifications,
        smsNotifications,
        pushNotifications,
        marketingEmails,
        billingAlerts,
        language,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/preferences"] });
      if (language === "en" || language === "es" || language === "fr") {
        setLanguage(language);
      }
      toast({ title: t("subscriber.settings.prefsSaved") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  if (prefsQuery.isLoading) return <Skeleton className="h-48 w-full" />;

  return (
    <Card data-testid="card-preferences">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-muted-foreground" />
          <CardTitle>{t("subscriber.settings.preferences")}</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <Label htmlFor="lang">{t("subscriber.settings.language")}</Label>
          <Select value={language} onValueChange={setLanguageLocal}>
            <SelectTrigger id="lang" className="mt-1.5" data-testid="select-language">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="en">English</SelectItem>
              <SelectItem value="es">Español</SelectItem>
              <SelectItem value="fr">Français</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <Label htmlFor="email-notif">{t("subscriber.settings.emailNotifications")}</Label>
            <Switch id="email-notif" checked={emailNotifications} onCheckedChange={setEmailNotifications} data-testid="switch-email-notif" />
          </div>
          <div className="flex items-center justify-between">
            <Label htmlFor="sms-notif">{t("subscriber.settings.smsNotifications")}</Label>
            <Switch id="sms-notif" checked={smsNotifications} onCheckedChange={setSmsNotifications} data-testid="switch-sms-notif" />
          </div>
          <div className="flex items-center justify-between">
            <Label htmlFor="push-notif">{t("subscriber.settings.pushNotifications")}</Label>
            <Switch id="push-notif" checked={pushNotifications} onCheckedChange={setPushNotifications} data-testid="switch-push-notif" />
          </div>
          <div className="flex items-center justify-between">
            <Label htmlFor="billing-alerts">{t("subscriber.settings.billingAlerts")}</Label>
            <Switch id="billing-alerts" checked={billingAlerts} onCheckedChange={setBillingAlerts} data-testid="switch-billing-alerts" />
          </div>
          <div className="flex items-center justify-between">
            <Label htmlFor="marketing">{t("subscriber.settings.marketingEmails")}</Label>
            <Switch id="marketing" checked={marketingEmails} onCheckedChange={setMarketingEmails} data-testid="switch-marketing" />
          </div>
        </div>
        <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-prefs">
          {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
          <Save className="h-3.5 w-3.5 mr-1.5" />
          {t("common.save")}
        </Button>
      </CardContent>
    </Card>
  );
}

export default function MeSettings() {
  const { t } = useLanguage();
  return (
    <SubscriberLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-me-settings">
            {t("subscriber.settings.title")}
          </h1>
          <p className="text-muted-foreground mt-1">{t("subscriber.settings.subtitle")}</p>
        </div>

        <Tabs defaultValue="profile">
          <TabsList>
            <TabsTrigger value="profile" data-testid="tab-profile">{t("subscriber.settings.profile")}</TabsTrigger>
            <TabsTrigger value="addresses" data-testid="tab-addresses">{t("subscriber.settings.addresses")}</TabsTrigger>
            <TabsTrigger value="preferences" data-testid="tab-preferences">{t("subscriber.settings.preferences")}</TabsTrigger>
            <TabsTrigger value="security" data-testid="tab-security">
              <ShieldCheck className="h-3.5 w-3.5 mr-1.5" />
              {t("security.tab")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="profile" className="mt-4 space-y-4">
            <ProfileSection />
            <ReferralCard />
          </TabsContent>
          <TabsContent value="addresses" className="mt-4">
            <AddressesSection />
          </TabsContent>
          <TabsContent value="preferences" className="mt-4 space-y-4">
            <PreferencesSection />
            <AutoReloadSettings />
          </TabsContent>
          <TabsContent value="security" className="mt-4">
            <SecuritySettingsSection />
          </TabsContent>
        </Tabs>
      </div>
    </SubscriberLayout>
  );
}
