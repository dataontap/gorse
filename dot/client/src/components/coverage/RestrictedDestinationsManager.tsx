import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Ban, Database, Globe, Loader2, Phone, Plane, Plus, Trash2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import type { RestrictedDestination } from "@shared/schema";

type Scope = "calling" | "roaming";

const SCOPE_META: Record<Scope, { label: string; icon: typeof Phone; description: string }> = {
  calling: {
    label: "Calling Restrictions",
    icon: Phone,
    description: "Block outbound calls to specific countries, regions, or numbers.",
  },
  roaming: {
    label: "Roaming Restrictions",
    icon: Plane,
    description: "Block subscribers from attaching to networks in specific countries while roaming.",
  },
};

interface NewDestination {
  name: string;
  restrictionType: "country_code" | "npa" | "full_number";
  value: string;
  countryCode: string;
  reason: string;
}

const EMPTY_DRAFT: NewDestination = {
  name: "",
  restrictionType: "country_code",
  value: "",
  countryCode: "",
  reason: "",
};

function ScopeSection({ scope }: { scope: Scope }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const [draft, setDraft] = useState<NewDestination>(EMPTY_DRAFT);

  const { data: all = [], isLoading } = useQuery<RestrictedDestination[]>({
    queryKey: ["/api/restricted-destinations"],
  });

  const items = useMemo(
    () => all.filter((d) => (d.scope ?? "calling") === scope),
    [all, scope],
  );

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["/api/restricted-destinations"] });

  const createMutation = useMutation({
    mutationFn: async (data: NewDestination) => {
      const res = await apiRequest("POST", "/api/restricted-destinations", { ...data, scope });
      return res.json();
    },
    onSuccess: () => {
      invalidate();
      setShowAdd(false);
      setDraft(EMPTY_DRAFT);
      toast({ title: "Restriction added", description: `Added to ${SCOPE_META[scope].label}.` });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to add restriction", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("DELETE", `/api/restricted-destinations/${id}`);
      return res.json();
    },
    onSuccess: () => {
      invalidate();
      toast({ title: "Removed", description: "Restriction removed." });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to remove restriction", variant: "destructive" });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      const res = await apiRequest("PATCH", `/api/restricted-destinations/${id}/toggle`, { isActive });
      return res.json();
    },
    onSuccess: () => invalidate(),
    onError: () => {
      toast({ title: "Error", description: "Failed to update status", variant: "destructive" });
    },
  });

  const seedMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/restricted-destinations/seed-defaults", { scope });
      return res.json();
    },
    onSuccess: (data: { created?: any[] }) => {
      invalidate();
      const count = Array.isArray(data?.created) ? data.created.length : 0;
      toast({
        title: "Defaults seeded",
        description: count > 0
          ? `Added ${count} default restriction${count === 1 ? "" : "s"}.`
          : "All defaults already configured.",
      });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to seed defaults", variant: "destructive" });
    },
  });

  const Icon = SCOPE_META[scope].icon;

  return (
    <Card data-testid={`card-restrictions-${scope}`}>
      <CardHeader>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Icon className="h-5 w-5 text-red-500" />
              {SCOPE_META[scope].label}
            </CardTitle>
            <CardDescription>{SCOPE_META[scope].description}</CardDescription>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => seedMutation.mutate()}
              disabled={seedMutation.isPending}
              data-testid={`button-seed-${scope}`}
            >
              {seedMutation.isPending ? (
                <Loader2 className="h-4 w-4 sm:mr-2 animate-spin" />
              ) : (
                <Database className="h-4 w-4 sm:mr-2" />
              )}
              <span className="hidden sm:inline">Seed Defaults</span>
            </Button>
            <Button size="sm" onClick={() => setShowAdd(true)} data-testid={`button-add-${scope}`}>
              <Plus className="h-4 w-4 sm:mr-2" />
              <span className="hidden sm:inline">Add Restriction</span>
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : items.length === 0 ? (
          <div className="text-center py-12 bg-muted/50 rounded-lg border border-dashed">
            <Ban className="h-12 w-12 mx-auto mb-4 opacity-20" />
            <p className="text-muted-foreground">
              No {scope === "calling" ? "calling" : "roaming"} restrictions configured.
            </p>
            <Button
              variant="link"
              onClick={() => seedMutation.mutate()}
              disabled={seedMutation.isPending}
              data-testid={`button-empty-seed-${scope}`}
            >
              Seed standard restricted areas (North Korea, Russia, Iran)
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {items.map((dest) => (
              <div
                key={dest.id}
                className="flex items-start justify-between p-4 bg-background dark:bg-muted rounded-lg border shadow-sm gap-2"
                data-testid={`row-restriction-${dest.id}`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="h-10 w-10 rounded-full bg-red-50 dark:bg-red-900/20 flex items-center justify-center shrink-0">
                    <Globe className="h-5 w-5 text-red-600" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-semibold truncate">{dest.name}</h4>
                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                      <Badge variant="secondary" className="text-[10px]">
                        {dest.restrictionType.replace("_", " ")}
                      </Badge>
                      <Badge variant="outline" className="text-[10px] font-mono">
                        {dest.value}
                      </Badge>
                      {dest.countryCode && (
                        <span className="text-xs text-muted-foreground">ISO: {dest.countryCode}</span>
                      )}
                    </div>
                    {dest.reason && (
                      <p className="text-xs text-muted-foreground mt-1 italic truncate">
                        "{dest.reason}"
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2 shrink-0">
                  <Switch
                    checked={!!dest.isActive}
                    onCheckedChange={(checked) =>
                      toggleMutation.mutate({ id: dest.id, isActive: checked })
                    }
                    data-testid={`switch-active-${dest.id}`}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-red-600"
                    onClick={() => {
                      if (confirm("Remove this restriction?")) {
                        deleteMutation.mutate(dest.id);
                      }
                    }}
                    data-testid={`button-delete-${dest.id}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add {SCOPE_META[scope].label.replace(" Restrictions", "")} Restriction</DialogTitle>
            <DialogDescription>{SCOPE_META[scope].description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor={`name-${scope}`}>Destination Name</Label>
              <Input
                id={`name-${scope}`}
                placeholder="e.g. North Korea"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                data-testid={`input-name-${scope}`}
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor={`type-${scope}`}>Restriction Type</Label>
                <Select
                  value={draft.restrictionType}
                  onValueChange={(val) =>
                    setDraft({ ...draft, restrictionType: val as NewDestination["restrictionType"] })
                  }
                >
                  <SelectTrigger id={`type-${scope}`} data-testid={`select-type-${scope}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="country_code">Country Code</SelectItem>
                    <SelectItem value="npa">NPA / Area Code</SelectItem>
                    <SelectItem value="full_number">Full Number</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor={`value-${scope}`}>Value</Label>
                <Input
                  id={`value-${scope}`}
                  placeholder="e.g. +850, 900"
                  value={draft.value}
                  onChange={(e) => setDraft({ ...draft, value: e.target.value })}
                  data-testid={`input-value-${scope}`}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`iso-${scope}`}>ISO Country Code (optional)</Label>
              <Input
                id={`iso-${scope}`}
                placeholder="e.g. KP, RU, IR"
                value={draft.countryCode}
                onChange={(e) => setDraft({ ...draft, countryCode: e.target.value.toUpperCase() })}
                data-testid={`input-iso-${scope}`}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={`reason-${scope}`}>Reason</Label>
              <Input
                id={`reason-${scope}`}
                placeholder="OFAC Sanctions, Regulatory, etc."
                value={draft.reason}
                onChange={(e) => setDraft({ ...draft, reason: e.target.value })}
                data-testid={`input-reason-${scope}`}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => createMutation.mutate(draft)}
              disabled={!draft.name || !draft.value || createMutation.isPending}
              data-testid={`button-save-${scope}`}
            >
              {createMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                "Save Restriction"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

export default function RestrictedDestinationsManager() {
  const [activeScope, setActiveScope] = useState<Scope>("calling");

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold flex items-center gap-2">
          <Ban className="h-5 w-5 text-red-500" />
          Restricted Destinations
        </h2>
        <p className="text-sm text-muted-foreground">
          Manage calling and roaming restrictions independently. Defaults include North Korea, Russia, and Iran.
        </p>
      </div>

      <Tabs value={activeScope} onValueChange={(v) => setActiveScope(v as Scope)}>
        <TabsList>
          <TabsTrigger value="calling" data-testid="tab-restrictions-calling">
            <Phone className="h-4 w-4 mr-2" />
            Calling
          </TabsTrigger>
          <TabsTrigger value="roaming" data-testid="tab-restrictions-roaming">
            <Plane className="h-4 w-4 mr-2" />
            Roaming
          </TabsTrigger>
        </TabsList>
        <TabsContent value="calling" className="mt-4">
          <ScopeSection scope="calling" />
        </TabsContent>
        <TabsContent value="roaming" className="mt-4">
          <ScopeSection scope="roaming" />
        </TabsContent>
      </Tabs>
    </div>
  );
}
