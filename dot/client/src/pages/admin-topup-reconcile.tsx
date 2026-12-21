/**
 * Task #715 — Top-up carrier/local reconciliation admin page.
 *
 * Shows lines where:
 *   a) Dot reports more live Global PAYG user-plans than local active
 *      subscriptions (gap > 0), OR
 *   b) A prior admin-reconcile subscription exists but is missing its
 *      completed order (needsOrderRepair), even when gap = 0.
 *
 * Admins can create the missing local record / repair the order, or note
 * a reviewed discrepancy. Carrier state is never touched.
 */
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ArrowLeft,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Loader2,
  ChevronDown,
  ChevronRight,
  Wrench,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

// ── Types ─────────────────────────────────────────────────────────────────────

interface ReconcileNote {
  id: number;
  lineId: string;
  userId: string;
  acknowledgedBy: string;
  acknowledgedByEmail: string | null;
  liveCountAtNote: number;
  localCountAtNote: number;
  noteText: string | null;
  createdAt: string;
}

interface DriftEntry {
  rowId: string;
  lineId: string;
  userId: string;
  userEmail: string | null;
  liveCount: number;
  localCount: number;
  gap: number;
  planId: string;
  planName: string | null;
  lastLocalSubAt: string | null;
  lookupError: string | null;
  /** True when a prior reconcile sub exists but is missing its completed order. */
  needsOrderRepair: boolean;
  notes: ReconcileNote[];
}

// ── Shared row renderer ───────────────────────────────────────────────────────

function DriftRow({
  entry,
  expandedNotes,
  toggleNotes,
  onResolve,
}: {
  entry: DriftEntry;
  expandedNotes: Set<string>;
  toggleNotes: (id: string) => void;
  onResolve: (e: DriftEntry) => void;
}) {
  return (
    <>
      <TableRow>
        <TableCell>
          <Link href={`/admin/users/${entry.userId}`}>
            <span className="text-primary hover:underline cursor-pointer text-sm">
              {entry.userEmail ?? entry.userId}
            </span>
          </Link>
        </TableCell>
        <TableCell className="font-mono text-xs">{entry.lineId}</TableCell>
        <TableCell className="text-center">
          <Badge variant="secondary">{entry.liveCount}</Badge>
        </TableCell>
        <TableCell className="text-center">
          <Badge variant="outline">{entry.localCount}</Badge>
        </TableCell>
        <TableCell className="text-center">
          {entry.gap > 0 ? (
            <Badge variant="destructive">+{entry.gap}</Badge>
          ) : entry.needsOrderRepair ? (
            <Badge variant="outline" className="text-amber-600 border-amber-400">
              <Wrench className="h-3 w-3 mr-1" />
              order missing
            </Badge>
          ) : (
            <Badge variant="outline">0</Badge>
          )}
        </TableCell>
        <TableCell className="text-xs text-muted-foreground">
          {entry.lastLocalSubAt
            ? new Date(entry.lastLocalSubAt).toLocaleString()
            : "—"}
        </TableCell>
        <TableCell>
          {entry.notes.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => toggleNotes(entry.lineId)}
            >
              {expandedNotes.has(entry.lineId) ? (
                <ChevronDown className="h-3 w-3 mr-1" />
              ) : (
                <ChevronRight className="h-3 w-3 mr-1" />
              )}
              {entry.notes.length}
            </Button>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          )}
        </TableCell>
        <TableCell className="text-right">
          <Button size="sm" variant="outline" onClick={() => onResolve(entry)}>
            {entry.needsOrderRepair && entry.gap === 0 ? (
              <>
                <Wrench className="h-3 w-3 mr-1" />
                Repair order
              </>
            ) : (
              "Resolve"
            )}
          </Button>
        </TableCell>
      </TableRow>
      {expandedNotes.has(entry.lineId) && entry.notes.length > 0 && (
        <TableRow key={`${entry.lineId}-notes`}>
          <TableCell colSpan={8} className="bg-muted/30 py-3 px-6">
            <div className="space-y-2">
              {entry.notes.map((n) => (
                <div
                  key={n.id}
                  className="text-xs text-muted-foreground border-l-2 pl-3 border-border"
                >
                  <span className="font-medium text-foreground">
                    {n.acknowledgedByEmail ?? n.acknowledgedBy}
                  </span>{" "}
                  · live={n.liveCountAtNote} local={n.localCountAtNote}{" "}
                  · {new Date(n.createdAt).toLocaleString()}
                  {n.noteText && (
                    <div className="mt-0.5 italic">{n.noteText}</div>
                  )}
                </div>
              ))}
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function AdminTopupReconcile() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [resolveTarget, setResolveTarget] = useState<DriftEntry | null>(null);
  const [resolveAction, setResolveAction] = useState<"create_local_record" | "note">(
    "create_local_record",
  );
  const [noteText, setNoteText] = useState("");
  const [expandedNotes, setExpandedNotes] = useState<Set<string>>(new Set());

  const { data, isLoading, isFetching, refetch, error } = useQuery<{
    entries: DriftEntry[];
  }>({
    queryKey: ["/api/admin/topup-reconciliation"],
    queryFn: async () => {
      const res = await apiRequest(
        "GET",
        "/api/admin/topup-reconciliation?includeLookupErrors=1",
      );
      return res.json();
    },
    staleTime: 30_000,
  });

  const resolveMutation = useMutation({
    mutationFn: async ({ lineId, body }: { lineId: string; body: object }) => {
      const res = await apiRequest(
        "POST",
        `/api/admin/topup-reconciliation/${lineId}/resolve`,
        body,
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Unknown error" }));
        throw new Error(err.error || "Resolve failed");
      }
      return res.json();
    },
    onSuccess: (result) => {
      toast({ title: "Resolved", description: result.message });
      qc.invalidateQueries({ queryKey: ["/api/admin/topup-reconciliation"] });
      setResolveTarget(null);
      setNoteText("");
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const entries = data?.entries ?? [];
  // gap > 0 OR needsOrderRepair (even when gap = 0)
  const actionable = entries.filter((e) => e.gap > 0 || e.needsOrderRepair);
  // lookup errors with no drift and no repair needed
  const lookupErrors = entries.filter(
    (e) => e.lookupError && e.gap === 0 && !e.needsOrderRepair,
  );
  const repairNeeded = actionable.filter((e) => e.needsOrderRepair && e.gap === 0);

  function handleResolve() {
    if (!resolveTarget) return;
    const body =
      resolveAction === "create_local_record"
        ? { action: "create_local_record", note: noteText || undefined }
        : { action: "note", noteText: noteText || "(no note)" };
    resolveMutation.mutate({ lineId: resolveTarget.lineId, body });
  }

  function openResolve(entry: DriftEntry) {
    setResolveTarget(entry);
    setResolveAction("create_local_record");
    setNoteText("");
  }

  function toggleNotes(lineId: string) {
    setExpandedNotes((prev) => {
      const next = new Set(prev);
      if (next.has(lineId)) next.delete(lineId);
      else next.add(lineId);
      return next;
    });
  }

  return (
    <div className="container mx-auto py-8 px-4 max-w-5xl space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Link href="/admin">
          <Button variant="ghost" size="sm">
            <ArrowLeft className="h-4 w-4 mr-1" />
            Admin
          </Button>
        </Link>
        <div className="flex-1">
          <h1 className="text-2xl font-bold">Top-up Carrier Reconciliation</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Lines where Dot reports more live Global PAYG plans than local records, or
            where a prior repair is missing its completed order. Carrier state is never
            modified here.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
          {isFetching ? (
            <Loader2 className="h-4 w-4 mr-1 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4 mr-1" />
          )}
          Refresh
        </Button>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="text-3xl font-bold text-orange-600">
              {actionable.filter((e) => e.gap > 0).length}
            </div>
            <div className="text-sm text-muted-foreground mt-1">Lines with count drift</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-3xl font-bold">
              {actionable.filter((e) => e.gap > 0).reduce((s, e) => s + e.gap, 0)}
            </div>
            <div className="text-sm text-muted-foreground mt-1">Missing local records</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-3xl font-bold text-amber-600">{repairNeeded.length}</div>
            <div className="text-sm text-muted-foreground mt-1">Orders needing repair</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-3xl font-bold text-destructive">{lookupErrors.length}</div>
            <div className="text-sm text-muted-foreground mt-1">Dot lookup errors</div>
          </CardContent>
        </Card>
      </div>

      {/* API error */}
      {error && (
        <Card className="border-destructive">
          <CardContent className="pt-6 flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-5 w-5" />
            <span>Failed to load: {(error as Error).message}</span>
          </CardContent>
        </Card>
      )}

      {isLoading && (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      )}

      {/* Actionable lines (drift + order-repair) */}
      {!isLoading && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-orange-500" />
              Lines requiring action
            </CardTitle>
            <CardDescription>
              Count drift: Dot has more live plans than local subscriptions (base + top-ups).
              Order repair: a prior reconcile subscription exists but its completed order is
              missing. Carrier state is never changed here.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {actionable.length === 0 ? (
              <div className="flex items-center gap-2 text-muted-foreground py-6 justify-center">
                <CheckCircle2 className="h-5 w-5 text-green-500" />
                No action needed — all lines are in sync.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>User</TableHead>
                    <TableHead>Line ID</TableHead>
                    <TableHead className="text-center">Live</TableHead>
                    <TableHead className="text-center">Local</TableHead>
                    <TableHead className="text-center">Status</TableHead>
                    <TableHead>Last local sub</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {actionable.map((entry) => (
                    <DriftRow
                      key={entry.lineId}
                      entry={entry}
                      expandedNotes={expandedNotes}
                      toggleNotes={toggleNotes}
                      onResolve={openResolve}
                    />
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Dot lookup errors */}
      {!isLoading && lookupErrors.length > 0 && (
        <Card className="border-destructive/30">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-5 w-5" />
              Dot lookup errors
            </CardTitle>
            <CardDescription>
              These lines could not be checked — drift may exist but could not be measured.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Line ID</TableHead>
                  <TableHead>Error</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lookupErrors.map((entry) => (
                  <TableRow key={entry.lineId}>
                    <TableCell className="text-sm">
                      {entry.userEmail ?? entry.userId}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{entry.lineId}</TableCell>
                    <TableCell className="text-xs text-destructive">
                      {entry.lookupError}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setResolveTarget(entry);
                          setResolveAction("note");
                          setNoteText("");
                        }}
                      >
                        <ClipboardList className="h-4 w-4 mr-1" />
                        Note
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Resolve dialog */}
      <Dialog
        open={!!resolveTarget}
        onOpenChange={(open) => !open && setResolveTarget(null)}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {resolveTarget?.needsOrderRepair && resolveTarget.gap === 0
                ? "Repair missing order"
                : "Resolve drift"}
            </DialogTitle>
            <DialogDescription>
              Line <code className="text-xs">{resolveTarget?.lineId}</code> —
              live={resolveTarget?.liveCount} local={resolveTarget?.localCount}
              {resolveTarget?.gap ? ` (gap=${resolveTarget.gap})` : ""}
              {resolveTarget?.needsOrderRepair ? " · order repair needed" : ""}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="flex gap-3">
              <Button
                variant={resolveAction === "create_local_record" ? "default" : "outline"}
                size="sm"
                onClick={() => setResolveAction("create_local_record")}
              >
                {resolveTarget?.needsOrderRepair && resolveTarget.gap === 0
                  ? "Repair order"
                  : "Create local record"}
              </Button>
              <Button
                variant={resolveAction === "note" ? "default" : "outline"}
                size="sm"
                onClick={() => setResolveAction("note")}
              >
                <ClipboardList className="h-4 w-4 mr-1" />
                Note only
              </Button>
            </div>

            {resolveAction === "create_local_record" ? (
              <div className="space-y-2">
                {resolveTarget?.needsOrderRepair && resolveTarget.gap === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Finds the existing reconcile subscription that is missing its completed
                    order and creates the order. No new subscription is created. Carrier
                    state is not modified.
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Creates one missing top-up subscription (active) and its completed
                    order in the local database. The carrier plan that already exists is
                    not touched.
                  </p>
                )}
                <div>
                  <Label className="text-sm">Optional note</Label>
                  <Textarea
                    className="mt-1"
                    rows={2}
                    placeholder="Why the local record is missing…"
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  Records that this discrepancy has been reviewed. No subscription or
                  order is created and carrier state is not modified.
                </p>
                <div>
                  <Label className="text-sm">Note *</Label>
                  <Textarea
                    className="mt-1"
                    rows={3}
                    placeholder="Explain why this gap is acceptable or already handled…"
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setResolveTarget(null)}
              disabled={resolveMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              onClick={handleResolve}
              disabled={
                resolveMutation.isPending ||
                (resolveAction === "note" && !noteText.trim())
              }
            >
              {resolveMutation.isPending ? (
                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
              ) : null}
              {resolveAction === "create_local_record"
                ? resolveTarget?.needsOrderRepair && resolveTarget.gap === 0
                  ? "Repair order"
                  : "Create record"
                : "Save note"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
