import { useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AdminBackLink } from "@/components/AdminBackLink";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { TrendingUp, Plus, Trash2, Edit, Eye, ArrowLeft, Globe, BarChart3, Phone, Smartphone, Database as DatabaseIcon, HardDrive } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import type { BusinessPlan } from "@shared/schema";
import { ThemeToggle } from "@/components/ThemeToggle";
import { LanguageSelector } from "@/components/LanguageSelector";
import { useLanguage } from "@/components/LanguageProvider";
import { runBusinessPlanEngine, type BusinessPlanInputs } from "@/lib/business-plan-engine";
import { getCountryDefaults } from "@/lib/business-plan-defaults";

const COUNTRY_FLAGS: Record<string, string> = {
  USA: "🇺🇸",
  Canada: "🇨🇦",
  Mexico: "🇲🇽",
  Global: "🌐",
};

export default function AdminBusinessPlanning() {
  const { toast } = useToast();
  const { t } = useLanguage();
  const queryClient = useQueryClient();

  const { data: plans = [], isLoading } = useQuery<BusinessPlan[]>({
    queryKey: ["/api/business-plans"],
  });

  const wholesaleForecast = useMemo(() => {
    if (plans.length === 0) return { phoneNumbers: 0, sims: 0, imsis: 0, totalGB: 0 };

    let totalPeakWireless = 0;
    let totalDataGB = 0;

    for (const plan of plans) {
      const defaults = getCountryDefaults(plan.country);
      const inputs: BusinessPlanInputs = {
        ...defaults,
        ...(plan.inputs as Partial<BusinessPlanInputs>),
        country: plan.country,
        launchMonth: plan.launchMonth,
        yearsOfOperation: Math.max(plan.yearsOfOperation, 5),
        scenarios: { base: true, optimistic: false, pessimistic: false },
      };

      try {
        const results = runBusinessPlanEngine(inputs);
        const monthly = results.base?.monthly || [];
        const fiveYearMonths = monthly.slice(0, 60);

        let peakWireless = 0;
        let cumulativeDataMB = 0;

        for (const row of fiveYearMonths) {
          if (row.wirelessSubscribers > peakWireless) {
            peakWireless = row.wirelessSubscribers;
          }
          cumulativeDataMB += row.totalDataUsageMB;
        }

        totalPeakWireless += peakWireless;
        totalDataGB += cumulativeDataMB / 1024;
      } catch (err) {
        console.warn(`[Wholesale Forecast] Skipped plan "${plan.name}" (id=${plan.id}):`, err);
      }
    }

    return {
      phoneNumbers: totalPeakWireless,
      sims: totalPeakWireless,
      imsis: totalPeakWireless,
      totalGB: totalDataGB,
    };
  }, [plans]);

  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/business-plans/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/business-plans"] });
      toast({ title: "Plan deleted", description: "Business plan has been removed." });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to delete the business plan.", variant: "destructive" });
    },
  });

  return (
    <div className="min-h-screen bg-background">
      <div className="border-b bg-card px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <AdminBackLink variant="ghost" />
          <div className="h-6 w-px bg-border" />
          <div className="flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <span className="font-semibold text-lg">Business Planning</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <LanguageSelector />
          <ThemeToggle />
          <Link href="/admin/business-planning/new">
            <Button className="gap-2">
              <Plus className="h-4 w-4" /> New Plan
            </Button>
          </Link>
        </div>
      </div>

      <div className="p-6 max-w-7xl mx-auto">
        {/* Stats row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
          <Card>
            <CardContent className="pt-5 flex items-center gap-3">
              <BarChart3 className="h-8 w-8 text-blue-500" />
              <div>
                <p className="text-2xl font-bold">{plans.length}</p>
                <p className="text-sm text-muted-foreground">Total Plans</p>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-5 flex items-center gap-3">
              <Globe className="h-8 w-8 text-green-500" />
              <div>
                <p className="text-2xl font-bold">{new Set(plans.map((p) => p.country)).size}</p>
                <p className="text-sm text-muted-foreground">Markets Modeled</p>
              </div>
            </CardContent>
          </Card>
        </div>

        {plans.length > 0 && (
          <Card className="mb-6">
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                Wholesale Forecast
                <Badge variant="secondary" className="text-xs font-normal">5-Year Forecast</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                  <Phone className="h-7 w-7 text-indigo-500 shrink-0" />
                  <div>
                    <p className="text-xl font-bold">{wholesaleForecast.phoneNumbers.toLocaleString()}</p>
                    <p className="text-xs text-muted-foreground">Phone Numbers</p>
                  </div>
                </div>
                <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                  <Smartphone className="h-7 w-7 text-emerald-500 shrink-0" />
                  <div>
                    <p className="text-xl font-bold">{wholesaleForecast.sims.toLocaleString()}</p>
                    <p className="text-xs text-muted-foreground">SIMs Needed</p>
                  </div>
                </div>
                <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                  <DatabaseIcon className="h-7 w-7 text-amber-500 shrink-0" />
                  <div>
                    <p className="text-xl font-bold">{wholesaleForecast.imsis.toLocaleString()}</p>
                    <p className="text-xs text-muted-foreground">IMSIs Needed</p>
                  </div>
                </div>
                <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                  <HardDrive className="h-7 w-7 text-purple-500 shrink-0" />
                  <div>
                    <p className="text-xl font-bold">
                      {wholesaleForecast.totalGB >= 1_000_000
                        ? `${(wholesaleForecast.totalGB / 1_000_000).toFixed(1)}M`
                        : wholesaleForecast.totalGB >= 1_000
                          ? `${(wholesaleForecast.totalGB / 1_000).toFixed(1)}K`
                          : wholesaleForecast.totalGB.toFixed(0)}
                    </p>
                    <p className="text-xs text-muted-foreground">Total GB Usage</p>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>MVNO Business Plans</CardTitle>
            <CardDescription>
              Model wireless business scenarios with detailed monthly projections, P&L analysis, and scenario comparisons.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="flex items-center justify-center h-40 text-muted-foreground">
                Loading plans...
              </div>
            ) : plans.length === 0 ? (
              <div className="text-center py-16">
                <TrendingUp className="h-14 w-14 mx-auto text-muted-foreground/40 mb-4" />
                <h3 className="text-lg font-semibold mb-2">No business plans yet</h3>
                <p className="text-muted-foreground mb-6 max-w-sm mx-auto">
                  Create your first MVNO business plan to model market entry, financial projections, and scenario analysis.
                </p>
                <Link href="/admin/business-planning/new">
                  <Button size="lg" className="gap-2">
                    <Plus className="h-4 w-4" /> Create First Plan
                  </Button>
                </Link>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Plan Name</TableHead>
                    <TableHead>Market</TableHead>
                    <TableHead>Launch</TableHead>
                    <TableHead>Horizon</TableHead>
                    <TableHead>Scenarios</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {plans.map((plan) => {
                    const scenariosConfig = (plan.scenarios as any) || {};
                    const activeScenarios = [
                      scenariosConfig.base && "Base",
                      scenariosConfig.optimistic && "Optimistic",
                      scenariosConfig.pessimistic && "Pessimistic",
                    ].filter(Boolean);

                    return (
                      <TableRow key={plan.id}>
                        <TableCell className="font-medium">{plan.name}</TableCell>
                        <TableCell>
                          <span className="flex items-center gap-1.5">
                            <span>{COUNTRY_FLAGS[plan.country] || "🌐"}</span>
                            <span>{plan.country}</span>
                          </span>
                        </TableCell>
                        <TableCell>{plan.launchMonth}</TableCell>
                        <TableCell>{plan.yearsOfOperation} years</TableCell>
                        <TableCell>
                          <div className="flex gap-1 flex-wrap">
                            {activeScenarios.length === 0 ? (
                              <Badge variant="secondary">Base</Badge>
                            ) : (
                              activeScenarios.map((s) => (
                                <Badge
                                  key={s as string}
                                  variant={s === "Optimistic" ? "default" : s === "Pessimistic" ? "destructive" : "secondary"}
                                  className="text-xs"
                                >
                                  {s as string}
                                </Badge>
                              ))
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-muted-foreground text-sm">
                          {plan.createdAt ? new Date(plan.createdAt).toLocaleDateString() : "—"}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Link href={`/admin/business-planning/${plan.id}/view`}>
                              <Button variant="ghost" size="sm" className="gap-1">
                                <Eye className="h-3.5 w-3.5" /> View
                              </Button>
                            </Link>
                            <Link href={`/admin/business-planning/${plan.id}`}>
                              <Button variant="ghost" size="sm" className="gap-1">
                                <Edit className="h-3.5 w-3.5" /> Edit
                              </Button>
                            </Link>
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="text-destructive hover:text-destructive gap-1"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>Delete Business Plan</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    Are you sure you want to delete "{plan.name}"? This action cannot be undone.
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                                  <AlertDialogAction
                                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                    onClick={() => deleteMutation.mutate(plan.id)}
                                  >
                                    Delete
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
