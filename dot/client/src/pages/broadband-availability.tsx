import { useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Wifi, MapPin, Loader2, CheckCircle2, XCircle, ArrowRight } from "lucide-react";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { UserAddress, BroadbandAvailabilityCheck, Plan } from "@shared/schema";

// Form schema covers both the availability check and the subsequent
// subscribe action; the same selected address & contract term are reused.
const broadbandFormSchema = z.object({
  addressId: z.string().min(1, "Please choose an address"),
  contractTermMonths: z.enum(["0", "12", "24", "36"]),
});
type BroadbandFormValues = z.infer<typeof broadbandFormSchema>;

export default function BroadbandAvailability() {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  // Task #231: ?planId=... selects which broadband tier the user is
  // subscribing to (Basic, Premium, etc.). Falls back to the first
  // active broadband plan when the param is missing or invalid.
  const search = useSearch();
  const requestedPlanId = new URLSearchParams(search).get("planId");

  const form = useForm<BroadbandFormValues>({
    resolver: zodResolver(broadbandFormSchema),
    defaultValues: { addressId: "", contractTermMonths: "0" },
  });
  const selectedAddressId = form.watch("addressId");

  const addressesQuery = useQuery<UserAddress[]>({
    queryKey: ["/api/v1/me/addresses"],
  });
  const plansQuery = useQuery<Plan[]>({
    queryKey: ["/api/v1/catalog/plans"],
  });
  const broadbandPlans = (plansQuery.data || []).filter(
    (p) => p.serviceType === "broadband",
  );
  const broadbandPlan =
    (requestedPlanId && broadbandPlans.find((p) => p.id === requestedPlanId)) ||
    broadbandPlans[0];

  // Pre-fill the contract term from the plan's default when known.
  // Supports any term offered in the plan wizard (0 / 12 / 24 / 36).
  const SUPPORTED_TERMS = ["0", "12", "24", "36"] as const;
  useEffect(() => {
    const planTerm = broadbandPlan?.contractTermMonths;
    if (planTerm != null) {
      const t = String(planTerm);
      if ((SUPPORTED_TERMS as readonly string[]).includes(t)) {
        form.setValue("contractTermMonths", t as (typeof SUPPORTED_TERMS)[number]);
      }
    }
  }, [broadbandPlan?.id]);

  const availabilityQuery = useQuery<BroadbandAvailabilityCheck | null>({
    queryKey: ["/api/v1/me/broadband/availability", selectedAddressId],
    enabled: !!selectedAddressId,
  });

  const checkMutation = useMutation({
    mutationFn: async (addressId: number) =>
      apiRequest("POST", "/api/v1/me/broadband/availability", { addressId }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["/api/v1/me/broadband/availability", selectedAddressId],
      });
    },
    onError: (e: any) =>
      toast({ title: "Check failed", description: e.message, variant: "destructive" }),
  });

  const subscribeMutation = useMutation({
    mutationFn: async (values: BroadbandFormValues) => {
      if (!broadbandPlan) throw new Error("Broadband plan not available");
      return apiRequest("POST", "/api/v1/me/broadband/subscribe", {
        planId: broadbandPlan.id,
        addressId: parseInt(values.addressId),
        contractTermMonths: parseInt(values.contractTermMonths),
      });
    },
    onSuccess: async (res: any) => {
      const body = await res.json();
      toast({ title: "Subscribed", description: "Your home internet order is in." });
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/subscriptions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/broadband/subscriptions"] });
      navigate(`/me/broadband/${body.broadband.id}`);
    },
    onError: (e: any) =>
      toast({ title: "Subscribe failed", description: e.message, variant: "destructive" }),
  });

  const addresses = addressesQuery.data || [];
  const isAvailable = availabilityQuery.data?.status === "available";
  const isUnavailable = availabilityQuery.data?.status === "not_available";

  const onSubscribe = form.handleSubmit((values) => subscribeMutation.mutate(values));

  return (
    <SubscriberLayout>
      <div className="space-y-6 max-w-3xl">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-broadband-availability">
            Home Internet
          </h1>
          <p className="text-muted-foreground mt-1">
            Check whether Dot Home Internet is available at your address.
          </p>
        </div>

        <Form {...form}>
          <form onSubmit={onSubscribe} className="space-y-6">
            <Card data-testid="card-address-picker">
              <CardHeader>
                <div className="flex items-center gap-2">
                  <MapPin className="h-5 w-5 text-muted-foreground" />
                  <CardTitle className="text-base">Service address</CardTitle>
                </div>
                <CardDescription>
                  We use the address on your account to look up coverage.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {addressesQuery.isLoading ? (
                  <Skeleton className="h-10 w-full" />
                ) : addresses.length === 0 ? (
                  <div className="text-sm text-muted-foreground">
                    No address on file yet.{" "}
                    <a href="/me/settings" className="underline" data-testid="link-add-address">
                      Add one in Settings
                    </a>{" "}
                    first.
                  </div>
                ) : (
                  <>
                    <FormField
                      control={form.control}
                      name="addressId"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Address</FormLabel>
                          <Select value={field.value} onValueChange={field.onChange}>
                            <FormControl>
                              <SelectTrigger data-testid="select-address">
                                <SelectValue placeholder="Choose an address" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {addresses.map((a) => (
                                <SelectItem key={a.id} value={String(a.id)}>
                                  {[a.line1, a.city, a.state, a.postalCode]
                                    .filter(Boolean)
                                    .join(", ")}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <Button
                      type="button"
                      onClick={() =>
                        selectedAddressId && checkMutation.mutate(parseInt(selectedAddressId))
                      }
                      disabled={!selectedAddressId || checkMutation.isPending}
                      data-testid="button-check-availability"
                    >
                      {checkMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      Check availability
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>

            {selectedAddressId && availabilityQuery.data && (
              <Card data-testid="card-availability-result">
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Wifi className="h-5 w-5 text-muted-foreground" />
                      <CardTitle className="text-base">Result</CardTitle>
                    </div>
                    {isAvailable && (
                      <Badge data-testid="badge-available" className="bg-emerald-600">
                        <CheckCircle2 className="h-3 w-3 mr-1" /> Available
                      </Badge>
                    )}
                    {isUnavailable && (
                      <Badge variant="destructive" data-testid="badge-unavailable">
                        <XCircle className="h-3 w-3 mr-1" /> Not available
                      </Badge>
                    )}
                  </div>
                </CardHeader>
                <CardContent>
                  {isAvailable ? (
                    <div className="space-y-3">
                      <div className="text-sm text-muted-foreground">
                        Up to {availabilityQuery.data.maxDownMbps} Mbps down /{" "}
                        {availabilityQuery.data.maxUpMbps} Mbps up.
                      </div>
                      {broadbandPlan && (
                        <div className="rounded-md border p-4 space-y-3">
                          <div className="flex items-center justify-between">
                            <div>
                              <div className="font-semibold" data-testid="text-broadband-plan-name">
                                {broadbandPlan.name}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {broadbandPlan.description}
                              </div>
                            </div>
                            <div className="text-2xl font-bold" data-testid="text-broadband-plan-price">
                              ${parseFloat(broadbandPlan.price || "0").toFixed(0)}/mo
                            </div>
                          </div>
                          <FormField
                            control={form.control}
                            name="contractTermMonths"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>Contract term</FormLabel>
                                <Select value={field.value} onValueChange={field.onChange}>
                                  <FormControl>
                                    <SelectTrigger data-testid="select-contract-term">
                                      <SelectValue />
                                    </SelectTrigger>
                                  </FormControl>
                                  <SelectContent>
                                    <SelectItem value="0">Month-to-month (no contract)</SelectItem>
                                    <SelectItem value="12">12 months</SelectItem>
                                    <SelectItem value="24">24 months</SelectItem>
                                    <SelectItem value="36">36 months</SelectItem>
                                  </SelectContent>
                                </Select>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          <Button
                            type="submit"
                            className="w-full"
                            disabled={subscribeMutation.isPending}
                            data-testid="button-subscribe-broadband"
                          >
                            {subscribeMutation.isPending && (
                              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            )}
                            Subscribe — ${parseFloat(broadbandPlan.price || "0").toFixed(0)}/mo
                            <ArrowRight className="ml-2 h-4 w-4" />
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      We're not yet serving this address. We'll let you know when coverage expands.
                    </p>
                  )}
                </CardContent>
              </Card>
            )}
          </form>
        </Form>
      </div>
    </SubscriberLayout>
  );
}
