import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import type { UserSubscription } from "@shared/schema";
import { Smartphone } from "lucide-react";
import {
  Wifi,
  Router as RouterIcon,
  Calendar,
  Truck,
  Wrench,
  CheckCircle2,
  Loader2,
  ArrowRight,
} from "lucide-react";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { BroadbandDevice, BroadbandSubscription } from "@shared/schema";

const STEPS: Array<{ key: string; label: string; icon: any }> = [
  { key: "pending", label: "Order received", icon: CheckCircle2 },
  { key: "scheduled", label: "Install scheduled", icon: Calendar },
  { key: "shipped", label: "Gateway shipped", icon: Truck },
  { key: "installed", label: "Installed", icon: Wrench },
  { key: "active", label: "Active", icon: Wifi },
];

type BroadbandSub = BroadbandSubscription & {
  planName: string | null;
  planPrice: string | null;
  wirelessSubscriptionStatus: string | null;
  device: BroadbandDevice | null;
};

export default function BroadbandSubscriptionPage() {
  const { id } = useParams<{ id: string }>();
  const { toast } = useToast();

  const subQuery = useQuery<BroadbandSub>({
    queryKey: ["/api/v1/me/broadband/subscriptions", id],
  });

  // Task #230: cross-service coexistence — when this user is broadband-only
  // (no wireless subscription on the account), surface a CTA pointing them
  // back to the wireless plan catalog so they can add a wireless line.
  const allSubsQuery = useQuery<UserSubscription[]>({
    queryKey: ["/api/v1/me/subscriptions"],
  });
  const hasWirelessLine = (allSubsQuery.data || []).some(
    (s) => (s.serviceType ?? "wireless") === "wireless",
  );

  const advance = useMutation({
    mutationFn: async () =>
      apiRequest("POST", `/api/v1/me/broadband/subscriptions/${id}/advance-install`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/broadband/subscriptions", id] });
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/broadband/subscriptions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/subscriptions"] });
    },
    onError: (e: any) =>
      toast({ title: "Could not advance install", description: e.message, variant: "destructive" }),
  });

  const sub = subQuery.data;
  const currentStepIdx = sub ? STEPS.findIndex((s) => s.key === sub.installStatus) : -1;

  return (
    <SubscriberLayout>
      <div className="space-y-6 max-w-3xl">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-broadband-sub">
            Home Internet
          </h1>
          <p className="text-muted-foreground mt-1">
            Track your install and manage your home gateway.
          </p>
        </div>

        {subQuery.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : !sub ? (
          <Card>
            <CardContent className="pt-6 text-sm text-muted-foreground">
              Subscription not found.
            </CardContent>
          </Card>
        ) : (
          <>
            <Card data-testid="card-broadband-overview">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle data-testid="text-broadband-plan">{sub.planName}</CardTitle>
                    <CardDescription>
                      {sub.contractTermMonths > 0
                        ? `${sub.contractTermMonths}-month contract`
                        : "Month-to-month"}
                    </CardDescription>
                  </div>
                  <div className="text-2xl font-bold" data-testid="text-broadband-price">
                    ${parseFloat(sub.planPrice || "0").toFixed(0)}/mo
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {STEPS.map((step, idx) => {
                    const Icon = step.icon;
                    const done = idx <= currentStepIdx;
                    const current = idx === currentStepIdx;
                    return (
                      <div
                        key={step.key}
                        className="flex items-center gap-3"
                        data-testid={`step-${step.key}`}
                      >
                        <div
                          className={`h-8 w-8 rounded-full flex items-center justify-center ${
                            done
                              ? "bg-emerald-600 text-white"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          <Icon className="h-4 w-4" />
                        </div>
                        <div className="flex-1">
                          <div className={`text-sm font-medium ${done ? "" : "text-muted-foreground"}`}>
                            {step.label}
                          </div>
                          {current && step.key === "scheduled" && sub.installScheduledAt && (
                            <div className="text-xs text-muted-foreground">
                              {new Date(sub.installScheduledAt).toLocaleDateString()}
                            </div>
                          )}
                        </div>
                        {current && (
                          <Badge data-testid={`badge-current-${step.key}`}>Current</Badge>
                        )}
                      </div>
                    );
                  })}
                </div>
                {sub.installStatus !== "active" && (
                  <Button
                    className="mt-4"
                    onClick={() => advance.mutate()}
                    disabled={advance.isPending}
                    data-testid="button-advance-install"
                  >
                    {advance.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {sub.installStatus === "pending" && "Schedule install"}
                    {sub.installStatus === "scheduled" && "Mark as shipped"}
                    {sub.installStatus === "shipped" && "Confirm gateway delivered"}
                    {sub.installStatus === "installed" && "Activate service"}
                    <ArrowRight className="ml-2 h-4 w-4" />
                  </Button>
                )}
              </CardContent>
            </Card>

            {!hasWirelessLine && (
              <Card data-testid="card-add-wireless-line">
                <CardHeader>
                  <div className="flex items-center gap-2">
                    <Smartphone className="h-5 w-5 text-muted-foreground" />
                    <CardTitle className="text-base">Add a wireless line</CardTitle>
                  </div>
                  <CardDescription>
                    You're enjoying Home Internet — pair it with a wireless plan
                    on the same account.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Link to="/me/plans">
                    <Button variant="outline" data-testid="button-add-wireless-line">
                      Browse wireless plans <ArrowRight className="ml-2 h-4 w-4" />
                    </Button>
                  </Link>
                </CardContent>
              </Card>
            )}

            {sub.device && (
              <Card data-testid="card-broadband-device">
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <RouterIcon className="h-5 w-5 text-muted-foreground" />
                      <CardTitle className="text-base">{sub.device.model}</CardTitle>
                    </div>
                    <Badge
                      variant={sub.device.status === "online" ? "default" : "secondary"}
                      data-testid={`badge-device-${sub.device.status}`}
                    >
                      {sub.device.status}
                    </Badge>
                  </div>
                  <CardDescription className="font-mono text-xs">
                    MAC {sub.device.macAddress} · S/N {sub.device.serialNumber}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Link to={`/me/broadband/device/${sub.device.id}`}>
                    <Button variant="outline" data-testid="button-configure-device">
                      Configure WiFi & device <ArrowRight className="ml-2 h-4 w-4" />
                    </Button>
                  </Link>
                </CardContent>
              </Card>
            )}
          </>
        )}
      </div>
    </SubscriberLayout>
  );
}
