import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useActiveAdminBrands } from "@/hooks/use-brand-workspace";

interface Assignment { userId: string; email: string; brandId: string | null; brandName: string | null }
interface EligibleUser { id: string; email: string; role: string }

export function ActiveBrandSelect({ value, onChange, id = "assignment-brand", disabled = false }: { value: string; onChange: (value: string) => void; id?: string; disabled?: boolean }) {
  const brands = useActiveAdminBrands();
  return <div className="space-y-2">
    <label className="block text-sm font-medium" htmlFor={id}>Active brand <span className="text-destructive">*</span></label>
    <select id={id} value={value} onChange={event => onChange(event.target.value)} disabled={disabled || brands.isLoading || brands.isError} required className="w-full rounded-md border bg-background p-2.5 text-sm">
      <option value="" disabled>{brands.isLoading ? "Loading active brands…" : "Select an active brand"}</option>
      {brands.data?.map(brand => <option value={brand.id} key={brand.id}>{brand.name}</option>)}
    </select>
    {brands.isError && <div role="alert" className="text-sm text-destructive">Unable to load active brands. <Button type="button" variant="outline" size="sm" onClick={() => brands.refetch()}>Retry</Button></div>}
    {!brands.isLoading && !brands.isError && !brands.data?.length && <p className="text-sm text-muted-foreground">No active brands are available. Activate a brand before assigning access.</p>}
    <p className="text-xs text-muted-foreground">BrandAdmin access is restricted to this brand, not global administration.</p>
  </div>;
}
export function BrandAdminAssignments() {
  const assignments = useQuery<Assignment[]>({ queryKey: ["/api/admin/brandadmin/assignments"] });
  const users = useQuery<EligibleUser[]>({ queryKey: ["/api/admin/role-management/users"] });
  const [editing, setEditing] = useState<Assignment | "new" | null>(null);
  const [userId, setUserId] = useState("");
  const [brandId, setBrandId] = useState("");
  const change = useMutation({
    mutationFn: ({ userId, brandId }: { userId: string; brandId: string | null }) => apiRequest("PUT", `/api/admin/brandadmin/assignments/${encodeURIComponent(userId)}`, { brandId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/brandadmin/assignments"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/role-management/users"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      setEditing(null);
    },
  });
  const eligible = users.data?.filter(user => ["user", "tester", "brandadmin"].includes(user.role)) ?? [];
  function open(assignment: Assignment | "new") {
    change.reset();
    setEditing(assignment);
    setUserId(assignment === "new" ? "" : assignment.userId);
    setBrandId(assignment === "new" ? "" : assignment.brandId ?? "");
  }
  return <Card className="mb-6"><CardHeader><div className="flex flex-wrap justify-between items-start gap-4"><div><CardTitle className="text-base flex gap-2 items-center"><ShieldCheck className="h-5 w-5" />BrandAdmin assignments</CardTitle><CardDescription className="mt-2">Owner-only · One active brand per operator. Revoking an assignment leaves the BrandAdmin account blocked.</CardDescription></div><Button onClick={() => open("new")}>Assign brand operator</Button></div></CardHeader><CardContent>
    {assignments.isLoading ? <div className="h-24 rounded-lg bg-muted" aria-label="Loading assignments" /> : assignments.isError ? <div role="alert" className="space-y-3"><p>Unable to load assignments.</p><Button variant="outline" onClick={() => assignments.refetch()}>Retry</Button></div> : !assignments.data?.length ? <div className="border border-dashed rounded-lg p-6 text-sm text-muted-foreground">No BrandAdmin assignments yet. Assign an eligible user or tester to an active brand.</div> : <div className="divide-y">{assignments.data.map(assignment => <div key={assignment.userId} className="flex flex-col sm:flex-row sm:items-center justify-between py-4 gap-3"><div><p className="font-medium text-sm break-all">{assignment.email}</p><p className="text-xs text-muted-foreground mt-1">{assignment.brandName ?? "No active brand · Access blocked"}</p></div><div className="flex gap-2"><Button size="sm" variant="outline" disabled={change.isPending} onClick={() => open(assignment)}>Change brand</Button><Button size="sm" variant="ghost" disabled={!assignment.brandId || change.isPending} onClick={() => { change.reset(); if (window.confirm(`Revoke ${assignment.email}’s brand assignment? The account will remain BrandAdmin with workspace access blocked.`)) change.mutate({ userId: assignment.userId, brandId: null }); }}>Revoke</Button></div></div>)}</div>}
    {change.isError && !editing && <p className="text-sm text-destructive mt-3" role="alert">{change.error.message}</p>}
    <Dialog open={!!editing} onOpenChange={open => { if (!open && !change.isPending) setEditing(null); }}><DialogContent><DialogHeader><DialogTitle>{editing === "new" ? "Assign a brand operator" : "Change assigned brand"}</DialogTitle><DialogDescription>Only User, Tester, and BrandAdmin accounts are eligible. Privileged roles cannot be promoted through this flow.</DialogDescription></DialogHeader>
      <form className="space-y-5" onSubmit={event => { event.preventDefault(); change.mutate({ userId, brandId }); }}>
        {editing === "new" ? <div className="space-y-2"><label htmlFor="brand-operator-user" className="text-sm font-medium">Account</label><select id="brand-operator-user" required value={userId} onChange={event => setUserId(event.target.value)} disabled={users.isLoading || users.isError || change.isPending} className="w-full border rounded-md bg-background p-2.5 text-sm"><option value="" disabled>{users.isLoading ? "Loading accounts…" : "Select an eligible account"}</option>{eligible.map(user => <option key={user.id} value={user.id}>{user.email} · {user.role}</option>)}</select>{users.isError && <Button type="button" variant="outline" onClick={() => users.refetch()}>Retry loading accounts</Button>}{!users.isLoading && !users.isError && !eligible.length && <p className="text-sm text-muted-foreground">No eligible accounts. Invite a new brand operator instead.</p>}</div> : <p className="text-sm break-all">{editing?.email}</p>}
        <ActiveBrandSelect value={brandId} onChange={setBrandId} disabled={change.isPending} />
        {change.isError && <p className="text-sm text-destructive" role="alert">{change.error.message}</p>}
        <Button type="submit" disabled={!userId || !brandId || change.isPending}>{change.isPending ? "Saving…" : "Save assignment"}</Button>
      </form>
    </DialogContent></Dialog>
  </CardContent></Card>;
}
