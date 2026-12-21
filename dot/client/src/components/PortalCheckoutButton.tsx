import { useMutation } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { usePortalContext } from "@/hooks/use-portal";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import type { Plan } from "@shared/schema";

export function PortalCheckoutButton({ plan, disabled }: { plan: Plan; disabled?: boolean }) {
  const portal = usePortalContext();
  const checkout = useMutation({
    mutationFn: async () => {
      const result = await (await apiRequest("POST", "/api/portal/checkout", { planId: plan.id })).json() as { url: string };
      const destination = new URL(result.url, window.location.origin);
      if (destination.protocol !== "https:" && destination.origin !== window.location.origin) throw new Error("Checkout returned an invalid destination.");
      window.location.assign(destination.href);
    },
  });
  // Only offer checkout inside a resolved brand portal. The server remains
  // authoritative for template, account, payment and plan eligibility.
  if (!portal.data?.brand || plan.status !== "active" || (plan.brandId && plan.brandId !== portal.data.brand.id)) return null;
  const status = portal.data.checkoutStatus.toLowerCase();
  const ready = ["ready", "test", "live", "test_ready", "live_ready", "test-ready", "live-ready", "enabled"].includes(status);
  if (!ready) return <div className="mt-3 space-y-2">
    <Button variant="outline" className="w-full" disabled data-testid={`button-portal-checkout-${plan.id}`}>Checkout unavailable</Button>
    <p className="text-xs text-muted-foreground text-center">Hosted payments are not ready for this portal. Your existing services are unchanged.</p>
  </div>;
  return <div className="mt-3 space-y-2">
    <Button variant="outline" className="w-full" onClick={() => checkout.mutate()} disabled={disabled || checkout.isPending} data-testid={`button-portal-checkout-${plan.id}`}>
      {checkout.isPending ? "Opening secure checkout…" : "Secure checkout"}<ArrowUpRight className="h-4 w-4 ml-2" />
    </Button>
    {checkout.isError && <p role="alert" className="text-xs text-destructive">{checkout.error.message} Please try again.</p>}
  </div>;
}
