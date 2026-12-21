// Task #622 — Admin console header "Demo data" toggle.
//
// Reads the unified demo-data status on load, seeds every demo area when
// switched on, and clears them all (with a confirmation dialog) when switched
// off. Delegates to the same endpoints as the WNOC Intelligence tab buttons.

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FlaskConical } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";

interface DemoDataStatus {
  present: boolean;
  areas: {
    alerts: number;
    kpiUsers: number;
    invoices: number;
    campaignTemplates: number;
    lithelp?: number;
  };
}

function invalidateDemoSurfaces() {
  queryClient.invalidateQueries({ queryKey: ["/api/admin/demo-data/status"] });
  // Broad invalidation: demo data feeds intelligence, KPI, billing, and
  // campaign surfaces across the console.
  queryClient.invalidateQueries();
}

export function DemoDataToggle() {
  const { toast } = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const { data: status, isLoading } = useQuery<DemoDataStatus>({
    queryKey: ["/api/admin/demo-data/status"],
    refetchInterval: 60_000,
  });

  const seedMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/demo-data/seed"),
    onSuccess: async (res) => {
      const d = await res.json();
      toast({
        title: "Demo data seeded",
        description: `${d.alerts ?? 0} alerts · ${d.kpi?.users ?? 0} demo subscribers (${d.kpi?.subscriptions ?? 0} subs, ${d.kpi?.payments ?? 0} payments) · ${d.invoices ?? 0} wholesale invoices · ${d.campaignTemplates ?? 0} campaign templates · ${d.lithelp ?? 0} LitHelp demo items`,
      });
      invalidateDemoSurfaces();
    },
    onError: () => {
      toast({ title: "Seed failed", description: "Could not seed demo data", variant: "destructive" });
      invalidateDemoSurfaces();
    },
  });

  const clearMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/demo-data/clear"),
    onSuccess: async (res) => {
      const d = await res.json();
      toast({
        title: "Demo data cleared",
        description: `${d.alerts ?? 0} alerts · ${d.kpi?.users ?? 0} demo subscribers · ${d.invoices ?? 0} wholesale invoices · ${d.campaignTemplates ?? 0} campaign templates · ${d.lithelp ?? 0} LitHelp demo items removed`,
      });
      invalidateDemoSurfaces();
    },
    onError: () => {
      toast({ title: "Clear failed", description: "Could not clear demo data", variant: "destructive" });
      invalidateDemoSurfaces();
    },
  });

  const pending = seedMutation.isPending || clearMutation.isPending;
  const checked = pending
    ? seedMutation.isPending // optimistic while a mutation runs
    : status?.present ?? false;

  const handleToggle = (next: boolean) => {
    if (pending) return;
    if (next) {
      seedMutation.mutate();
    } else {
      setConfirmOpen(true);
    }
  };

  return (
    <>
      <div
        className="hidden sm:flex items-center gap-1.5 rounded-full border border-amber-300 dark:border-amber-600 px-2.5 h-8"
        title="Seed or clear demo data across alerts, KPIs, wholesale invoices, and campaign templates"
        data-testid="toggle-demo-data-wrapper"
      >
        <FlaskConical className={`h-3.5 w-3.5 text-amber-600 dark:text-amber-400 ${pending ? "animate-pulse" : ""}`} />
        <span className="text-xs font-medium text-amber-700 dark:text-amber-400">Demo data</span>
        <Switch
          checked={checked}
          disabled={isLoading || pending}
          onCheckedChange={handleToggle}
          aria-label="Toggle demo data"
          data-testid="switch-demo-data"
          className="scale-90"
        />
      </div>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear all demo data?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes every demo-tagged dataset: demo network alerts, the
              KPI/subscriber demo dataset, demo wholesale invoices
              (INV-DEMO-*), and demo campaign templates. Real user and
              production data is never touched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-demo-clear-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="button-demo-clear-confirm"
              onClick={() => {
                setConfirmOpen(false);
                clearMutation.mutate();
              }}
            >
              Clear demo data
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
