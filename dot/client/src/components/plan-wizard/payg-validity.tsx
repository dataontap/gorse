import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { PaygValidity, ValidityChoice } from '@shared/global-templates';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const url = '/api/admin/global-payg/validity';
type Edit = (ValidityChoice & Pick<PaygValidity,'binding'|'source'>) | ({binding:string} & NonNullable<PaygValidity['draft']>);
async function request(body?: Edit): Promise<PaygValidity> {
  const response = await fetch(url, {cache:'no-store', ...(body ? {
    method:'duration' in body ? 'PATCH' : 'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
  } : {})});
  if (response.status === 403) throw Error('Only an unrestricted Owner or Admin can edit validity.');
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Could not verify validity. Reload before editing.');
  return data;
}

export function PaygValidityPanel({details, openDetails}: {details:boolean; openDetails?:()=>void}) {
  const query = useQuery({queryKey:[url], queryFn:()=>request(), retry:false, gcTime:0, staleTime:0, refetchOnMount:'always'});
  if (query.isError) return <p className="mb-4" role="alert">Global PAYG · {query.error.message}</p>;
  if (!query.data || query.isFetching) return <p>Checking Global PAYG validity…</p>;
  return <ValidityEditor key={query.data.binding} state={query.data} details={details} openDetails={openDetails} />;
}

export function ValidityEditor({state, details, openDetails}: {state:PaygValidity; details:boolean; openDetails?:()=>void}) {
  const [selection, select] = useState<ValidityChoice['selection']>(state.saved?.selection ?? 'custom');
  const [custom, setCustom] = useState(String(state.draft?.customDuration ?? state.saved?.seconds ?? 315360000));
  const save = useMutation({mutationFn:request});
  const draft = save.data?.draft ?? state.draft;
  const saved = save.data?.saved ?? state.saved;
  const seconds = selection === 'maximum' ? state.maximum : Number(custom);
  const blocked = !!state.reason || !state.maximum || !state.source;
  return <section className="rounded-xl border bg-background p-5 mb-6 space-y-3 text-sm" aria-label="Global PAYG validity">
    <h3 className="font-semibold text-base">Global PAYG · {state.editable ? "10 GB data only" : "Check product"} · Validity</h3>
    <p>App validity: {state.current === "315360000 seconds" ? "10 years (3,650 days)" : state.current} · Plan version {state.version ?? 'unknown'} · {state.environment}</p>
    {state.carrierRequest && <p className="break-all">Proposed parent plan ID (same as plan ID): <code>{state.carrierRequest.plan.parentPlanId}</code></p>}
    <p>Carrier maximum: {state.maximum ? `${state.maximum} seconds` : 'Unverified'} · Source: {state.source ?? 'No matching evidence'}</p>
    <p>Local draft: {draft ? `Custom · ${draft.customDuration} seconds` : 'None'}</p>
    <p>Verified proposal: {saved ? `${saved.selection === 'maximum' ? 'Maximum' : 'Custom'} · ${saved.seconds} seconds` : 'None'}</p>
    {state.reason && <p className="text-amber-800 dark:text-amber-300">{state.reason}</p>}
    <p className="text-muted-foreground">This revision changes validity only. Saving does not publish, change billing or update the carrier.</p>
    {details ? <fieldset disabled={!state.editable || save.isPending} className="space-y-3 disabled:opacity-70">
      <label className="flex gap-2"><input type="radio" checked={selection==='maximum'} disabled={blocked || state.maximum!==315360000} onChange={()=>select('maximum')}/>Verified maximum</label>
      <label className="flex gap-2"><input type="radio" checked={selection==='custom'} onChange={()=>select('custom')}/>Custom duration (seconds)</label>
      {selection==='custom' && <Input aria-label="Proposed validity in seconds" inputMode="numeric" value={custom} onChange={e=>setCustom(e.target.value)} />}
      <p>App term: 315,360,000 seconds (3,650 days, about 10 years) from activation.</p>
      {selection==='custom' && <Button type="button" disabled={custom!=='315360000'} onClick={()=>save.mutate({binding:state.binding,duration:'Custom',customDuration:Number(custom)})}>Save validity draft</Button>}
      {!blocked && <Button className="ml-2" type="button" disabled={blocked || seconds!==315360000 || (selection==='custom' && custom!=='315360000')} onClick={()=>save.mutate({selection,seconds:seconds!,binding:state.binding,source:state.source})}>Stage verified validity</Button>}
    </fieldset> : <Button type="button" variant="outline" onClick={openDetails}>Review validity in Step 2</Button>}
    {save.isError && <p role="alert">{save.error.message}</p>}
    {save.isSuccess && <p role="status">{save.variables && 'duration' in save.variables ? 'Draft saved.' : 'Validity staged.'} The published plan has not changed.</p>}
  </section>;
}
