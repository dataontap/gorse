import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Copy, Loader2, Plus } from "lucide-react";
import { PAYG_DISCOUNTS, paygCents, paygPriceLabel } from "@shared/payg-offer";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type OfferStatus = {
  offer: { percent: number; cents: number; expiresAt: string } | null;
  order: { state: string; cents: number; paidAt: string | null } | null;
  url: string;
  test: boolean;
};

const orderText: Record<string, string> = {
  paid: "Paid. The data is waiting to be added.",
  activating: "Paid. The data is being added now.",
  issued: "Paid, and the data was added.",
  review: "Paid, but adding the data needs a manual check. Ask an admin, and don't ask the customer to pay again.",
};

/** Lets support send a customer a payment link for 10 GB more, with an optional discount. */
export function StaffDataOffer({ userId }: { userId: string }) {
  const { toast } = useToast();
  const [percent, setPercent] = useState<number>(0);
  const endpoint = `/api/agent-crm/users/${encodeURIComponent(userId)}/data-offer`;
  const status = useQuery<OfferStatus>({
    queryKey: [endpoint],
    queryFn: async () => (await apiRequest("GET", endpoint)).json(),
    retry: false,
    refetchInterval: (query) => (query.state.data?.offer || ["paid", "activating"].includes(query.state.data?.order?.state ?? "") ? 15_000 : false),
  });
  const send = useMutation({
    mutationFn: async () => (await apiRequest("POST", endpoint, { percent })).json() as Promise<OfferStatus>,
    onSuccess: (data) => {
      queryClient.setQueryData([endpoint], data);
      toast({ title: "Payment link ready", description: "The customer was notified in Dot. You can also copy the link and send it to them." });
    },
    onError: (error: Error) => toast({ title: "Link not created", description: error.message, variant: "destructive" }),
  });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(status.data!.url);
      toast({ title: "Link copied" });
    } catch {
      toast({ title: "Couldn't copy", description: "Select the link and copy it yourself.", variant: "destructive" });
    }
  };
  const offer = status.data?.offer;
  const order = status.data?.order;
  const busy = ["paid", "activating", "review"].includes(order?.state ?? "");
  return (
    <Card data-testid="card-data-offer">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2"><Plus className="h-4 w-4 text-muted-foreground" /> Add 10 GB</CardTitle>
        <CardDescription className="text-xs">
          The customer pays, then the data is added to their line. The new 10 GB may replace any GLOBAL PAYG data they still have.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {status.isLoading && <Loader2 className="h-4 w-4 animate-spin" aria-label="Loading" />}
        {status.isError && <p role="alert" className="text-destructive">{status.error.message}</p>}
        {status.data?.test && <p className="text-xs text-muted-foreground">Test mode: no real charge is made and no data is added.</p>}
        {order && <p role="status" data-testid="text-data-order">Last 10 GB purchase ({paygPriceLabel(order.cents)}): {orderText[order.state] ?? order.state}</p>}
        {offer && (
          <div className="rounded-md border p-3 space-y-2" data-testid="data-offer-active">
            <p>
              Waiting for the customer to pay <strong>{paygPriceLabel(offer.cents)}</strong>
              {offer.percent > 0 && ` (${offer.percent}% off)`}. This price ends {new Date(offer.expiresAt).toLocaleDateString()}.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="text-xs break-all select-all">{status.data!.url}</code>
              <Button size="sm" variant="outline" onClick={() => void copy()} data-testid="button-copy-data-offer">
                <Copy className="h-3.5 w-3.5 mr-1.5" /> Copy link
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">The price only works when the customer signs in to their own account.</p>
          </div>
        )}
        {status.data && !busy && (
          <>
            <fieldset className="space-y-2">
              <legend className="font-medium">Discount</legend>
              <div className="flex flex-wrap gap-2">
                {PAYG_DISCOUNTS.map((value) => (
                  <Button key={value} type="button" size="sm" variant={percent === value ? "default" : "outline"} aria-pressed={percent === value}
                    onClick={() => setPercent(value)} data-testid={`button-discount-${value}`}>
                    {value === 0 ? "Full price" : `${value}% off`}
                  </Button>
                ))}
              </div>
            </fieldset>
            <Button onClick={() => send.mutate()} disabled={send.isPending} data-testid="button-send-data-offer">
              {send.isPending && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
              {offer ? "Replace this link" : "Send payment link"} · {paygPriceLabel(paygCents(percent))}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
