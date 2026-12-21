import { useInfiniteQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, Database, Loader2, ShieldCheck, Users } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useState } from "react";

const API = "/api/admin/migration";
const stages = ["all", "unknown", "frozen", "eligible", "blocked", "identity_reconciled", "provisioning_pending", "provisioning_unknown", "provisioned", "verification_pending", "verified", "exception", "deferred"] as const;

type Identity = Record<string, string | number>;
type Member = {
  memberCursor: string;
  snapshot: { id: string; version: number; cohort: { id: string; name: string }; createdAt: string | null; eligibilityState: string; eligibilityReasons: string[]; identities: { source: Identity; canonical: Identity; target: Identity } };
  current: { stage: string; updatedAt: string | null; identities: { source: Identity; canonical: Identity; target: Identity } };
  provisioningProof: { state: "confirmed" | "unknown"; source: string; observedAt: string | null; ageSeconds: number | null; reason?: string; operations?: Array<{ target: string; state: string; observedAt: string | null }> };
  testerEvidence: { state: "reported" | "unknown"; source: string; certification: string; reason: string; run?: { status: string; completedAt: string | null; updatedAt: string | null; cases: Array<{ caseKey: string; status: string; testedAt: string | null }> } };
  reconciliation: { state: string; conflicts: Array<{ code: string; message: string }>; exceptions: Array<{ code: string; source: string }> };
};
type MemberPage = { data: Member[]; nextCursor: string | null; meta: { totalCount: number; countAsOf: string; countAgeSeconds: number; authority: string } };

function date(value: string | null) {
  if (!value) return "Not recorded";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function identity(value: Identity) {
  const entries = Object.entries(value);
  return entries.length ? entries.map(([key, item]) => `${key}: ${item}`).join(" · ") : "Unknown";
}

function variant(state: string) {
  if (["confirmed", "verified", "passed", "no_conflict_observed"].includes(state)) return "default";
  if (["unknown", "blocked", "failed", "attention_required"].includes(state)) return "destructive";
  return "secondary";
}

/**
 * Read-only detail for the project currently selected by the owning workspace.
 * It accepts IDs but does not edit, synthesize, or submit them.
 */
export function MigrationMembers({ projectId, snapshotId }: { projectId: string; snapshotId?: string | null }) {
  const [stage, setStage] = useState<typeof stages[number]>("all");
  const query = useInfiniteQuery({
    queryKey: [API, "projects", projectId, "members", snapshotId ?? null, stage],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "50" });
      if (snapshotId) params.set("snapshotId", snapshotId);
      if (stage !== "all") params.set("stage", stage);
      if (pageParam) params.set("after", pageParam);
      const response = await fetch(`${API}/projects/${projectId}/members?${params}`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return response.json() as Promise<MemberPage>;
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: Boolean(projectId),
  });
  const members = query.data?.pages.flatMap((page) => page.data) ?? [];
  const meta = query.data?.pages[0]?.meta;

  return <section className="space-y-4" data-testid={`migration-members-${projectId}`}>
    <Alert className="border-amber-300 bg-amber-50/50 dark:bg-amber-950/15">
      <ShieldCheck className="h-4 w-4" />
      <AlertTitle>Owner evidence view — read-only</AlertTitle>
      <AlertDescription>Frozen snapshot identities are shown separately from current member state. A membership ID never creates or authorizes a subscriber link; no fulfillment proof is labeled unknown.</AlertDescription>
    </Alert>
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-lg font-semibold">Member progress and existing evidence</h2><p className="text-sm text-muted-foreground">{meta ? `${meta.totalCount} matching members counted now (${meta.countAgeSeconds}s old).` : "Bounded keyset list; no migration or network writes."}</p></div>
      <div className="w-56"><label className="text-xs text-muted-foreground">Current stage</label><Select value={stage} onValueChange={(value) => setStage(value as typeof stages[number])}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{stages.map((item) => <SelectItem key={item} value={item}>{item.replace(/_/g, " ")}</SelectItem>)}</SelectContent></Select></div>
    </div>
    {query.error && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Member evidence could not load</AlertTitle><AlertDescription>{query.error.message}</AlertDescription></Alert>}
    {query.isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : members.length === 0 ? <Card><CardContent className="py-8 text-center text-sm text-muted-foreground"><Users className="mx-auto mb-2 h-5 w-5" />No members match this immutable snapshot/current-stage filter.</CardContent></Card> : <div className="space-y-3">
      {members.map((member) => <Card key={member.memberCursor} data-testid={`migration-member-${member.memberCursor}`}>
        <CardHeader className="pb-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><CardTitle className="text-base">{member.snapshot.cohort.name} · snapshot v{member.snapshot.version}</CardTitle><CardDescription>Frozen eligibility: {member.snapshot.eligibilityState} · snapshot recorded {date(member.snapshot.createdAt)}</CardDescription></div><div className="flex gap-2"><Badge variant={variant(member.current.stage)}>{member.current.stage.replace(/_/g, " ")}</Badge><Badge variant={variant(member.provisioningProof.state)}>proof: {member.provisioningProof.state}</Badge></div></div></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="grid gap-3 lg:grid-cols-2"><div className="rounded-md border p-3"><p className="font-medium">Immutable snapshot identities</p><p className="mt-1 text-xs text-muted-foreground">Source: {identity(member.snapshot.identities.source)}</p><p className="mt-1 text-xs text-muted-foreground">Canonical: {identity(member.snapshot.identities.canonical)}</p><p className="mt-1 text-xs text-muted-foreground">Target: {identity(member.snapshot.identities.target)}</p></div><div className="rounded-md border p-3"><p className="font-medium">Current member stage</p><p className="mt-1 text-xs text-muted-foreground">Stage: {member.current.stage.replace(/_/g, " ")} · updated {date(member.current.updatedAt)}</p><p className="mt-1 text-xs text-muted-foreground">Canonical: {identity(member.current.identities.canonical)}</p><p className="mt-1 text-xs text-muted-foreground">Target: {identity(member.current.identities.target)}</p></div></div>
          <div className="grid gap-3 lg:grid-cols-2"><div className="rounded-md border p-3"><p className="font-medium">Provisioning proof</p><p className="mt-1 text-xs text-muted-foreground">{member.provisioningProof.state === "confirmed" ? `${member.provisioningProof.source} observed ${date(member.provisioningProof.observedAt)}${member.provisioningProof.ageSeconds === null ? "" : ` · age ${member.provisioningProof.ageSeconds}s`}` : member.provisioningProof.reason || "Unknown"}</p>{member.provisioningProof.operations?.length ? <p className="mt-1 text-xs text-muted-foreground">{member.provisioningProof.operations.map((item) => `${item.target}: ${item.state}`).join(" · ")}</p> : null}</div><div className="rounded-md border p-3"><p className="font-medium">Tester evidence</p><p className="mt-1 text-xs text-muted-foreground">{member.testerEvidence.state === "reported" && member.testerEvidence.run ? `${member.testerEvidence.run.status} · ${member.testerEvidence.run.cases.map((item) => `${item.caseKey}: ${item.status}`).join(" · ")}` : "Unknown"}</p><p className="mt-1 text-xs text-muted-foreground">{member.testerEvidence.certification.replace(/_/g, " ")} — {member.testerEvidence.reason}</p></div></div>
          {(member.reconciliation.conflicts.length > 0 || member.reconciliation.exceptions.length > 0) && <div className="rounded-md border border-amber-300 bg-amber-50/40 p-3 dark:bg-amber-950/10"><p className="font-medium">Reconciliation and exceptions</p>{member.reconciliation.conflicts.map((item) => <p key={item.code} className="mt-1 text-xs text-muted-foreground">{item.code}: {item.message}</p>)}{member.reconciliation.exceptions.map((item, index) => <p key={`${item.code}-${index}`} className="mt-1 text-xs text-muted-foreground">{item.code} · {item.source}</p>)}</div>}
        </CardContent>
      </Card>)}
      {query.hasNextPage && <Button variant="outline" className="w-full" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>{query.isFetchingNextPage ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ChevronDown className="mr-1.5 h-4 w-4" />}{query.isFetchingNextPage ? "Loading…" : "Load next bounded page"}</Button>}
    </div>}
    <p className="flex items-center gap-1 text-xs text-muted-foreground"><Database className="h-3.5 w-3.5" /> Evidence is linked only from an explicitly verified canonical identity; this view does not create identities, fulfillment, tester runs, or certification.</p>
  </section>;
}
