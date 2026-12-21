import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  IdCard,
  Search,
  Phone,
  Loader2,
  CheckCircle2,
  XCircle,
  Ban,
  Users,
  ListChecks,
} from "lucide-react";

interface CurpRecord {
  id: string;
  curp: string;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  lineCount: number;
  createdAt: string;
}

interface CurpLine {
  id: string;
  lineStatus: string;
  planName: string | null;
  country: string;
  phoneNumber: string | null;
  iccid: string | null;
}

interface DeactivationRequest {
  id: string;
  status: string;
  reason: string | null;
  reviewNote: string | null;
  createdAt: string;
  phoneNumber: string | null;
  planName: string | null;
  lineStatus: string | null;
  curp: string | null;
  holderName: string | null;
}

function lineStatusBadge(status: string | null) {
  const map: Record<string, string> = {
    active: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
    suspended: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
    deactivation_requested: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200",
    deactivated: "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200",
  };
  return (
    <Badge variant="secondary" className={status ? map[status] ?? "" : ""}>
      {status ? status.replace(/_/g, " ") : "—"}
    </Badge>
  );
}

function reqStatusBadge(status: string) {
  const map: Record<string, string> = {
    pending: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
    approved: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
    rejected: "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200",
  };
  return (
    <Badge variant="secondary" className={map[status] ?? ""}>
      {status}
    </Badge>
  );
}

export default function AdminCurpManagement() {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [selectedRecord, setSelectedRecord] = useState<CurpRecord | null>(null);
  const [reviewTarget, setReviewTarget] = useState<{ req: DeactivationRequest; decision: "approve" | "reject" } | null>(null);
  const [note, setNote] = useState("");

  const { data: records = [], isLoading: recordsLoading } = useQuery<CurpRecord[]>({
    queryKey: ["/api/admin/curp/records"],
  });

  const { data: requests = [], isLoading: requestsLoading } = useQuery<DeactivationRequest[]>({
    queryKey: ["/api/admin/curp/deactivation-requests"],
  });

  const { data: recordDetail, isLoading: detailLoading } = useQuery<{ record: CurpRecord; lines: CurpLine[] }>({
    queryKey: ["/api/admin/curp/records", selectedRecord?.id],
    enabled: !!selectedRecord,
  });

  const reviewMutation = useMutation({
    mutationFn: ({ id, decision, note }: { id: string; decision: "approve" | "reject"; note?: string }) =>
      apiRequest("POST", `/api/admin/curp/deactivation-requests/${id}/${decision}`, { note }),
    onSuccess: (_d, vars) => {
      toast({
        title: vars.decision === "approve" ? "Request approved" : "Request rejected",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/curp/deactivation-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/curp/records"] });
      setReviewTarget(null);
      setNote("");
    },
    onError: (err: Error) =>
      toast({ title: "Review failed", description: err.message, variant: "destructive" }),
  });

  const filteredRecords = records.filter((r) => {
    if (!search.trim()) return true;
    const needle = search.toLowerCase();
    return (
      r.curp.toLowerCase().includes(needle) ||
      (r.fullName || "").toLowerCase().includes(needle) ||
      (r.firstName || "").toLowerCase().includes(needle) ||
      (r.lastName || "").toLowerCase().includes(needle)
    );
  });

  const pendingCount = requests.filter((r) => r.status === "pending").length;

  return (
    <div className="container mx-auto px-4 py-8 max-w-7xl">
      <div className="flex items-center gap-3 mb-6">
        <div className="rounded-lg bg-emerald-100 dark:bg-emerald-900/40 p-2">
          <IdCard className="h-6 w-6 text-emerald-600" />
        </div>
        <div>
          <h1 className="text-2xl font-bold">CURP Management (Mexico)</h1>
          <p className="text-sm text-muted-foreground">
            Browse CURP records and review line-deactivation requests.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-4 mb-6">
        <Card>
          <CardContent className="pt-5 flex items-center gap-3">
            <Users className="h-8 w-8 text-emerald-600" />
            <div>
              <div className="text-2xl font-bold" data-testid="stat-curp-records">{records.length}</div>
              <div className="text-xs text-muted-foreground">CURP records</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 flex items-center gap-3">
            <Phone className="h-8 w-8 text-sky-600" />
            <div>
              <div className="text-2xl font-bold" data-testid="stat-curp-lines">
                {records.reduce((sum, r) => sum + (r.lineCount || 0), 0)}
              </div>
              <div className="text-xs text-muted-foreground">Registered lines</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 flex items-center gap-3">
            <ListChecks className="h-8 w-8 text-amber-600" />
            <div>
              <div className="text-2xl font-bold" data-testid="stat-curp-pending">{pendingCount}</div>
              <div className="text-xs text-muted-foreground">Pending requests</div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="records">
        <TabsList>
          <TabsTrigger value="records" data-testid="tab-curp-records">Records</TabsTrigger>
          <TabsTrigger value="requests" data-testid="tab-curp-requests">
            Deactivation requests
            {pendingCount > 0 && (
              <Badge variant="secondary" className="ml-2 bg-amber-100 text-amber-800">
                {pendingCount}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="records" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <span>CURP records</span>
                <div className="relative w-64">
                  <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search CURP or name…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="pl-8"
                    data-testid="input-curp-search"
                  />
                </div>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {recordsLoading ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : filteredRecords.length === 0 ? (
                <p className="text-sm text-muted-foreground py-8 text-center">No CURP records found.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>CURP</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>Lines</TableHead>
                      <TableHead></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredRecords.map((r) => (
                      <TableRow key={r.id} data-testid={`row-curp-record-${r.id}`}>
                        <TableCell className="font-mono text-xs">{r.curp}</TableCell>
                        <TableCell>
                          {r.fullName || [r.firstName, r.lastName].filter(Boolean).join(" ") || "—"}
                        </TableCell>
                        <TableCell>{r.lineCount}</TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setSelectedRecord(r)}
                            data-testid={`button-view-curp-${r.id}`}
                          >
                            View lines
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="requests" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Deactivation requests</CardTitle>
            </CardHeader>
            <CardContent>
              {requestsLoading ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : requests.length === 0 ? (
                <p className="text-sm text-muted-foreground py-8 text-center">No deactivation requests.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Line</TableHead>
                      <TableHead>CURP / Holder</TableHead>
                      <TableHead>Reason</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {requests.map((req) => (
                      <TableRow key={req.id} data-testid={`row-curp-request-${req.id}`}>
                        <TableCell>
                          <div className="font-medium">{req.phoneNumber || "—"}</div>
                          <div className="text-xs text-muted-foreground">{req.planName || ""}</div>
                        </TableCell>
                        <TableCell>
                          <div className="font-mono text-xs">{req.curp || "—"}</div>
                          <div className="text-xs text-muted-foreground">{req.holderName || ""}</div>
                        </TableCell>
                        <TableCell className="max-w-[200px] truncate text-sm">{req.reason || "—"}</TableCell>
                        <TableCell>{reqStatusBadge(req.status)}</TableCell>
                        <TableCell className="text-right">
                          {req.status === "pending" ? (
                            <div className="flex justify-end gap-2">
                              <Button
                                size="sm"
                                variant="outline"
                                className="gap-1 text-emerald-700 border-emerald-300"
                                onClick={() => setReviewTarget({ req, decision: "approve" })}
                                data-testid={`button-approve-${req.id}`}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="gap-1 text-rose-700 border-rose-300"
                                onClick={() => setReviewTarget({ req, decision: "reject" })}
                                data-testid={`button-reject-${req.id}`}
                              >
                                <XCircle className="h-3.5 w-3.5" /> Reject
                              </Button>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">{req.reviewNote || "Reviewed"}</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Record detail dialog */}
      <Dialog open={!!selectedRecord} onOpenChange={(o) => !o && setSelectedRecord(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <IdCard className="h-5 w-5 text-emerald-600" />
              Lines for {selectedRecord?.fullName || selectedRecord?.curp}
            </DialogTitle>
            <DialogDescription className="font-mono text-xs">{selectedRecord?.curp}</DialogDescription>
          </DialogHeader>
          {detailLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : (recordDetail?.lines.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">No lines registered.</p>
          ) : (
            <div className="space-y-2">
              {recordDetail?.lines.map((line) => (
                <div
                  key={line.id}
                  className="flex items-center justify-between rounded-md border p-3"
                  data-testid={`detail-line-${line.id}`}
                >
                  <div className="flex items-center gap-3">
                    <Phone className="h-4 w-4 text-emerald-600" />
                    <div>
                      <div className="font-medium">{line.phoneNumber || "—"}</div>
                      <div className="text-xs text-muted-foreground">
                        {line.planName || "Wireless line"} · {line.country} · SIM {line.iccid || "—"}
                      </div>
                    </div>
                  </div>
                  {lineStatusBadge(line.lineStatus)}
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Review dialog */}
      <Dialog open={!!reviewTarget} onOpenChange={(o) => !o && setReviewTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {reviewTarget?.decision === "approve" ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              ) : (
                <Ban className="h-5 w-5 text-rose-600" />
              )}
              {reviewTarget?.decision === "approve" ? "Approve" : "Reject"} deactivation
            </DialogTitle>
            <DialogDescription>
              {reviewTarget?.decision === "approve"
                ? `Approving will mark ${reviewTarget?.req.phoneNumber || "this line"} as deactivated.`
                : `Rejecting will keep ${reviewTarget?.req.phoneNumber || "this line"} active.`}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            placeholder="Review note (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            data-testid="input-review-note"
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setReviewTarget(null)}>
              Cancel
            </Button>
            <Button
              variant={reviewTarget?.decision === "approve" ? "default" : "destructive"}
              disabled={reviewMutation.isPending}
              onClick={() =>
                reviewTarget &&
                reviewMutation.mutate({
                  id: reviewTarget.req.id,
                  decision: reviewTarget.decision,
                  note: note || undefined,
                })
              }
              className="gap-1.5"
              data-testid="button-confirm-review"
            >
              {reviewMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
