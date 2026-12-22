import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Receipt, CreditCard, Plus, Star, Trash2, Loader2 } from "lucide-react";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { RewardsCard } from "@/dot/Rewards";
import { MetricInfo } from "@/components/metric-info";
import type { Invoice, Payment, PaymentMethod } from "@shared/schema";

function formatCurrency(amount: string | number | null | undefined, currency = "USD", locale = "en") {
  if (amount === null || amount === undefined || amount === "") return "—";
  const n = typeof amount === "string" ? parseFloat(amount) : amount;
  if (Number.isNaN(n)) return "—";
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
}

const cardSchema = z.object({
  cardBrand: z.string().min(1, "Card brand is required"),
  cardLast4: z.string().regex(/^\d{4}$/, "Must be 4 digits"),
  cardExpMonth: z.coerce.number().int().min(1).max(12),
  cardExpYear: z.coerce.number().int().min(new Date().getFullYear()).max(new Date().getFullYear() + 30),
  holderName: z.string().min(1, "Cardholder name required"),
  isDefault: z.boolean().default(false),
});

type CardForm = z.infer<typeof cardSchema>;

export default function MeBilling() {
  const { t, language } = useLanguage();
  const { toast } = useToast();
  const [addCardOpen, setAddCardOpen] = useState(false);

  const invoicesQuery = useQuery<Invoice[]>({ queryKey: ["/api/v1/me/invoices"] });
  const paymentsQuery = useQuery<Payment[]>({ queryKey: ["/api/v1/me/payments"] });
  const methodsQuery = useQuery<PaymentMethod[]>({ queryKey: ["/api/v1/me/payment-methods"] });

  const form = useForm<CardForm>({
    resolver: zodResolver(cardSchema),
    defaultValues: {
      cardBrand: "Visa",
      cardLast4: "",
      cardExpMonth: 1,
      cardExpYear: new Date().getFullYear() + 1,
      holderName: "",
      isDefault: false,
    },
  });

  const addCard = useMutation({
    mutationFn: async (data: CardForm) =>
      apiRequest("POST", "/api/v1/me/payment-methods", { ...data, type: "credit_card" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/payment-methods"] });
      setAddCardOpen(false);
      form.reset();
      toast({ title: t("subscriber.billing.cardAdded") });
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const setDefaultCard = useMutation({
    mutationFn: async (id: number) =>
      apiRequest("PUT", `/api/v1/me/payment-methods/${id}`, { isDefault: true }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/payment-methods"] });
      toast({ title: t("subscriber.billing.defaultUpdated") });
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const removeCard = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/v1/me/payment-methods/${id}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/payment-methods"] });
      toast({ title: t("subscriber.billing.cardRemoved") });
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const downloadInvoice = (inv: Invoice) => {
    const lines = [
      `Invoice: ${inv.invoiceNumber}`,
      `Date: ${inv.createdAt ? new Date(inv.createdAt).toLocaleDateString(language) : "—"}`,
      `Status: ${inv.status}`,
      `Amount: ${formatCurrency(inv.totalAmount, inv.currency, language)}`,
      ``,
      `Issued by Dot Network.`,
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${inv.invoiceNumber}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <SubscriberLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-me-billing">
            {t("subscriber.billing.title")}
          </h1>
          <p className="text-muted-foreground mt-1">{t("subscriber.billing.subtitle")}</p>
        </div>

        <RewardsCard />

        <Tabs defaultValue="invoices">
          <TabsList>
            <TabsTrigger value="invoices" data-testid="tab-invoices">{t("subscriber.billing.invoices")}</TabsTrigger>
            <TabsTrigger value="payments" data-testid="tab-payments">{t("subscriber.billing.payments")}</TabsTrigger>
            <TabsTrigger value="methods" data-testid="tab-methods">{t("subscriber.billing.methods")}</TabsTrigger>
          </TabsList>

          <TabsContent value="invoices">
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Receipt className="h-5 w-5 text-muted-foreground" />
                  <CardTitle className="flex items-center gap-1.5">
                    {t("subscriber.billing.invoices")}
                    <MetricInfo metricId="me-billing-invoices" />
                  </CardTitle>
                </div>
              </CardHeader>
              <CardContent>
                {invoicesQuery.isLoading ? (
                  <Skeleton className="h-32 w-full" />
                ) : (invoicesQuery.data?.length ?? 0) === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">{t("subscriber.billing.noInvoices")}</p>
                ) : (
                  <div className="space-y-2">
                    {(invoicesQuery.data || []).map((inv) => (
                      <div
                        key={inv.id}
                        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 p-3 border rounded-md"
                        data-testid={`row-invoice-${inv.id}`}
                      >
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-sm">{inv.invoiceNumber}</span>
                            <Badge variant={inv.status === "paid" ? "default" : "secondary"}>
                              {inv.status}
                            </Badge>
                          </div>
                          <div className="text-xs text-muted-foreground mt-1">
                            {inv.createdAt && new Date(inv.createdAt).toLocaleDateString(language)}
                            {inv.dueDate && ` · ${t("subscriber.billing.due")}: ${new Date(inv.dueDate).toLocaleDateString(language)}`}
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-semibold">
                            {formatCurrency(inv.totalAmount, inv.currency, language)}
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => downloadInvoice(inv)}
                            data-testid={`button-download-invoice-${inv.id}`}
                          >
                            {t("common.download")}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="payments">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-1.5">
                  {t("subscriber.billing.payments")}
                  <MetricInfo metricId="me-billing-payments" />
                </CardTitle>
              </CardHeader>
              <CardContent>
                {paymentsQuery.isLoading ? (
                  <Skeleton className="h-32 w-full" />
                ) : (paymentsQuery.data?.length ?? 0) === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">{t("subscriber.billing.noPayments")}</p>
                ) : (
                  <div className="space-y-2">
                    {(paymentsQuery.data || []).map((p) => (
                      <div
                        key={p.id}
                        className="flex flex-col gap-2 border rounded-md p-3 sm:flex-row sm:items-center sm:justify-between"
                        data-testid={`row-payment-${p.id}`}
                      >
                        <div>
                          <div className="text-sm font-medium">{p.description || t("subscriber.billing.payment")}</div>
                          {p.paymentMode === "test" && (
                            <Badge variant="outline" className="mt-1 border-amber-500 text-amber-700 dark:text-amber-400" data-testid={`payment-simulated-${p.id}`}>
                              Simulated test payment · no money collected
                            </Badge>
                          )}
                          <div className="text-xs text-muted-foreground">
                            {p.paidAt && new Date(p.paidAt).toLocaleDateString(language)}
                            {p.paymentMethod && ` · ${p.paymentMethod}`}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="font-semibold">{formatCurrency(p.amount, p.currency, language)}</div>
                          <Badge variant={p.status === "completed" ? "default" : "secondary"} className="text-xs">
                            {p.status}
                          </Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="methods">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <CreditCard className="h-5 w-5 text-muted-foreground" />
                    <CardTitle className="flex items-center gap-1.5">
                      {t("subscriber.billing.methods")}
                      <MetricInfo metricId="me-billing-methods" />
                    </CardTitle>
                  </div>
                  <Button size="sm" onClick={() => setAddCardOpen(true)} data-testid="button-add-card">
                    <Plus className="h-3.5 w-3.5 mr-1.5" />
                    {t("subscriber.billing.addCard")}
                  </Button>
                </div>
                <CardDescription>{t("subscriber.billing.methodsDesc")}</CardDescription>
              </CardHeader>
              <CardContent>
                {methodsQuery.isLoading ? (
                  <Skeleton className="h-24 w-full" />
                ) : (methodsQuery.data?.length ?? 0) === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">{t("subscriber.billing.noMethods")}</p>
                ) : (
                  <div className="space-y-2">
                    {(methodsQuery.data || []).map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between p-3 border rounded-md"
                        data-testid={`row-method-${m.id}`}
                      >
                        <div className="flex items-center gap-3">
                          <CreditCard className="h-5 w-5 text-muted-foreground" />
                          <div>
                            <div className="text-sm font-medium flex items-center gap-2">
                              {m.cardBrand} •••• {m.cardLast4}
                              {m.isDefault && (
                                <Badge variant="outline" className="text-xs">
                                  <Star className="h-3 w-3 mr-1 fill-current" />
                                  {t("subscriber.billing.default")}
                                </Badge>
                              )}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {m.holderName} · {String(m.cardExpMonth).padStart(2, "0")}/{m.cardExpYear}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          {!m.isDefault && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setDefaultCard.mutate(m.id)}
                              disabled={setDefaultCard.isPending}
                              data-testid={`button-set-default-${m.id}`}
                            >
                              {t("subscriber.billing.makeDefault")}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => removeCard.mutate(m.id)}
                            disabled={removeCard.isPending}
                            data-testid={`button-remove-method-${m.id}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <Dialog open={addCardOpen} onOpenChange={setAddCardOpen}>
        <DialogContent data-testid="dialog-add-card">
          <DialogHeader>
            <DialogTitle>{t("subscriber.billing.addCard")}</DialogTitle>
            <DialogDescription>{t("subscriber.billing.addCardDesc")}</DialogDescription>
          </DialogHeader>
          <Form {...form}>
            <form onSubmit={form.handleSubmit((d) => addCard.mutate(d))} className="space-y-3">
              <FormField
                control={form.control}
                name="holderName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("subscriber.billing.cardholder")}</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-cardholder" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="cardBrand"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("subscriber.billing.brand")}</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger data-testid="select-card-brand">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="Visa">Visa</SelectItem>
                        <SelectItem value="Mastercard">Mastercard</SelectItem>
                        <SelectItem value="Amex">American Express</SelectItem>
                        <SelectItem value="Discover">Discover</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="cardLast4"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("subscriber.billing.last4")}</FormLabel>
                    <FormControl>
                      <Input maxLength={4} {...field} data-testid="input-card-last4" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="grid grid-cols-2 gap-3">
                <FormField
                  control={form.control}
                  name="cardExpMonth"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("subscriber.billing.expMonth")}</FormLabel>
                      <FormControl>
                        <Input type="number" min={1} max={12} {...field} data-testid="input-exp-month" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="cardExpYear"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("subscriber.billing.expYear")}</FormLabel>
                      <FormControl>
                        <Input type="number" min={new Date().getFullYear()} {...field} data-testid="input-exp-year" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setAddCardOpen(false)}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={addCard.isPending} data-testid="button-submit-card">
                  {addCard.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                  {t("common.save")}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </SubscriberLayout>
  );
}
