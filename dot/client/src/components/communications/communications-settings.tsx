import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { communicationsPolicySchema, defaultCommunicationsPolicy, simulationInputSchema, type CommunicationsPolicy, type CommunicationsScope } from "@shared/communications-policy";
import CommunicationsPolicyEditor from "./communications-policy-editor";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "wouter";

type StateResponse = {
  scope: CommunicationsScope; plan?: any; requested: CommunicationsPolicy; revision: number; state: string;
  reviewAvailable?: boolean;
  pendingPlanId?: string | number | null; approved?: unknown; verified?: unknown;
  resolved?: {effective: CommunicationsPolicy; restrictionLayers: unknown[]; locks: string[]; networkActive: boolean};
  capabilities?: any[]; history?: any[];
};
type ScopeOption = CommunicationsScope & {planId?: string;planName?:string};
type Props = { className?: string; scopeKey?: string; onScopeChange?: (scopeKey: string) => void; reviewOnly?: boolean };
const request = async <T,>(url: string): Promise<T> => {
  const r=await fetch(url,{credentials:"include"});
  const body=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(body?.message||`${r.status} ${r.statusText}`);
  return body as T;
};
const localDateTimeNow = () => {
  const local = new Date();
  local.setMinutes(local.getMinutes() - local.getTimezoneOffset());
  return local.toISOString().slice(0,16);
};
export default function CommunicationsSettings({className,scopeKey:controlledScopeKey,onScopeChange,reviewOnly=false}:Props) {
  const qc=useQueryClient();
  const userQuery=useQuery<any>({queryKey:["/api/auth/user"]});
  const accountId=String(userQuery.data?.id??userQuery.data?.userId??"unknown-account");
  const accountRole=String(userQuery.data?.viewAsRole??userQuery.data?.role??"unknown-role");
  const accountCacheKey=[accountId,accountRole];
  const scopesQuery=useQuery<{scopes:ScopeOption[]}>({queryKey:["communications-scopes",...accountCacheKey],queryFn:()=>request("/api/v1/me/communications/scopes"),enabled:!reviewOnly&&!!userQuery.data});
  const scopes=scopesQuery.isSuccess?scopesQuery.data?.scopes??[]:[];
  const [internalScopeKey,setInternalScopeKey]=useState("");
  const scopeKey=controlledScopeKey??internalScopeKey;
  const changeScope=(next:string)=>{if(next===scopeKey)return;if(dirty&&!window.confirm("Discard unsaved communications policy edits and switch lines?"))return;draftScopeKey.current="";setDraft(null);setDraftRevision(null);setNotice("");if(controlledScopeKey===undefined)setInternalScopeKey(next);onScopeChange?.(next);};
  useEffect(()=>{if(scopes.length===1&&!scopeKey){const only=`${scopes[0].subscriptionId}:${scopes[0].lineId}`;if(controlledScopeKey===undefined)setInternalScopeKey(only);onScopeChange?.(only);}},[scopes,scopeKey,controlledScopeKey,onScopeChange]);
  const selected=useMemo(()=>scopes.find(s=>`${s.subscriptionId}:${s.lineId}`===scopeKey),[scopes,scopeKey]);
  const activeDraftKey=selected?`${accountId}:${accountRole}:${selected.subscriptionId}:${selected.lineId}`:"";
  const key=selected?["communications-state",...accountCacheKey,selected.subscriptionId,selected.lineId] as const:["communications-state",...accountCacheKey,"none"] as const;
  const stateQuery=useQuery<StateResponse>({
    queryKey:key,
    enabled:!reviewOnly&&!!selected,
    queryFn:()=>request(`/api/v1/me/communications?subscriptionId=${selected!.subscriptionId}&lineId=${encodeURIComponent(selected!.lineId)}`),
  });
  const data=stateQuery.isSuccess?stateQuery.data:undefined;
  const [draft,setDraft]=useState<CommunicationsPolicy|null>(null);
  const [draftRevision,setDraftRevision]=useState<number|null>(null);
  const draftScopeKey=useRef("");
  const [notice,setNotice]=useState("");
  const [noticeIsError,setNoticeIsError]=useState(false);
  const [saving,setSaving]=useState(false);
  const savingRef=useRef(false);
  const [input,setInput]=useState({channel:"voice",direction:"inbound",destination:"+12025550124",condition:"unconditional",international:false,premium:false,delivery:"confirmed",attachmentType:"",attachmentBytes:0,at:localDateTimeNow(),failedDestinations:"",visited:""});
  const [instruction,setInstruction]=useState("");
  const [assist,setAssist]=useState<any>(null);
  const [sample,setSample]=useState<any>(null);
  useEffect(()=>{if(data&&activeDraftKey&&draftScopeKey.current!==activeDraftKey){draftScopeKey.current=activeDraftKey;setDraft(communicationsPolicySchema.parse(data.requested));setDraftRevision(data.revision);setNotice("");setAssist(null);setSample(null);}},[data,activeDraftKey]);
  const dirty=!!draft&&!!data&&JSON.stringify(draft)!==JSON.stringify(data.requested);
  const refresh=()=>qc.invalidateQueries({queryKey:key});
  async function save(policy:CommunicationsPolicy,submit=true) {
    if(!selected||!data||!draft||savingRef.current)return;
    savingRef.current=true;setSaving(true);
    setNotice("");setNoticeIsError(false);
    try {
      const result=await apiRequest("POST","/api/v1/me/communications/save",{subscriptionId:selected.subscriptionId,lineId:selected.lineId,expectedRevision:draftRevision??data.revision,policy,submit});
      const parsed=await result.json();
      if(!result.ok)throw new Error(parsed?.message||`Save failed (${result.status})`);
      qc.setQueryData(key,parsed);setDraft(communicationsPolicySchema.parse(parsed.requested));setDraftRevision(parsed.revision);setNotice(submit?"Request submitted for review.":"Settings saved to your profile.");setNoticeIsError(false);
    } catch(e:any) { setNoticeIsError(true);setNotice(`${e?.message||"Could not save. Your unsaved edits are retained."}${/revision|conflict|409/i.test(e?.message||"")?" Reload the latest revision before retrying.":""}`); }
    finally{savingRef.current=false;setSaving(false);}
  }
  async function reloadRequested(){if(dirty&&!window.confirm("Discard unsaved changes and reload the latest requested policy?"))return;const result=await stateQuery.refetch();if(result.data){setDraft(communicationsPolicySchema.parse(result.data.requested));setDraftRevision(result.data.revision);draftScopeKey.current=activeDraftKey;setNotice("Latest requested revision loaded.");setNoticeIsError(false);}}
  const planPolicy=data?.plan?.communicationsRouting ?? data?.plan;
  const queueQuery=useQuery<{items:any[]}>({queryKey:["communications-review-queue",...accountCacheKey],queryFn:()=>request("/api/v1/me/communications/review-queue"),retry:false,enabled:!!userQuery.data});
  const evidenceQueueQuery=useQuery<{items:any[]}>({queryKey:["communications-evidence-queue",...accountCacheKey],queryFn:()=>request("/api/v1/me/communications/evidence-queue"),retry:false,enabled:!!userQuery.data});
  const aiEntitlements=Array.isArray(planPolicy?.aiEntitlements)?planPolicy.aiEntitlements:[];
  const canAnalyzeSample=!!selected&&aiEntitlements.includes("sentiment")&&!!data?.requested.ai.processingConsent&&!!data?.requested.ai.providerProcessing;
  async function queueSyntheticSample() {
    if(!selected)return;
    try{const r=await apiRequest("POST","/api/v1/me/communications/sample/escalate",{subscriptionId:selected.subscriptionId,lineId:selected.lineId});const body=await r.json();if(!r.ok)throw new Error(body?.message||"Could not queue synthetic sample");setNotice(body?.notice||"Labelled fixed synthetic sample queued idempotently; no live evidence was included.");setNoticeIsError(false);await evidenceQueueQuery.refetch();}
    catch(e:any){setNotice(e?.message||"Could not queue synthetic sample");setNoticeIsError(true);}
  }
  async function analyzeSyntheticSample() {
    if(!selected||!canAnalyzeSample)return;
    try{const r=await apiRequest("POST","/api/v1/me/communications/sample/analyze",{subscriptionId:selected.subscriptionId,lineId:selected.lineId});const body=await r.json();if(!r.ok)throw new Error(body?.message||"Synthetic analysis unavailable");setSample({kind:"sample",body});setNotice(body?.notice||"Fixed synthetic sample analyzed. No user-entered content or live media was submitted.");setNoticeIsError(false);}
    catch(e:any){setNotice(e?.message||"Synthetic analysis unavailable");setNoticeIsError(true);}
  }
  async function simulate() {
    if(!selected)return;
    try {
      const payload=simulationInputSchema.parse({...input,at:new Date(input.at).toISOString(),failedDestinations:input.failedDestinations.split(",").map(v=>v.trim()).filter(Boolean),visited:input.visited.split(",").map(v=>v.trim()).filter(Boolean)});
      const r=await apiRequest("POST","/api/v1/me/communications/simulate",{subscriptionId:selected.subscriptionId,lineId:selected.lineId,policy:draft,input:payload});
      const body=await r.json();if(!r.ok)throw new Error(body?.message||"Simulation failed");setSample({kind:"simulation",body});setNoticeIsError(false);
    } catch(e:any){setNotice(e?.message||"Simulation failed");setNoticeIsError(true);}
  }
  async function assistance() {
    if(!selected)return;
    try {
      const r=await apiRequest("POST","/api/v1/me/communications/draft",{subscriptionId:selected.subscriptionId,lineId:selected.lineId,instruction});
      const body=await r.json();if(!r.ok)throw new Error(body?.message||"Draft assistance unavailable");setAssist(body);setNotice("Assistance is a reviewable suggestion only; it has not changed or submitted your policy.");setNoticeIsError(false);
    } catch(e:any){setNotice(e?.message||"Draft assistance unavailable");setNoticeIsError(true);}
  }
  async function loadSample() {
    if(!selected)return;
    try {
      const r=await apiRequest("POST","/api/v1/me/communications/sample",{subscriptionId:selected.subscriptionId,lineId:selected.lineId});
      const body=await r.json();if(!r.ok)throw new Error(body?.message||"Sample unavailable");setSample({kind:"sample",body});setNoticeIsError(false);
    }catch(e:any){setNotice(e?.message||"Sample unavailable");setNoticeIsError(true);}
  }
  const canEdit=!!data&&!!draft;
  const editable=Array.isArray(planPolicy?.editable)?planPolicy.editable:undefined;
  return <div className={`space-y-4 ${className??""}`}>
    <Card><CardHeader className="pb-3"><CardTitle>Communications settings</CardTitle><CardDescription>Select an exact subscription and line. Requested settings, inherited limits, and network evidence are shown separately.</CardDescription></CardHeader><CardContent className="space-y-4">
    {!reviewOnly&&(scopesQuery.isLoading?<Skeleton className="h-10 w-full"/>:scopesQuery.isError?<div role="alert" className="text-sm text-destructive">{(scopesQuery.error as Error).message}<Button variant="link" onClick={()=>scopesQuery.refetch()}>Retry</Button></div>:scopes.length===0?<p className="text-sm text-muted-foreground">No communications scope is available for this account.</p>:<div className="space-y-2"><Label>Subscription · line</Label><Select value={scopeKey} onValueChange={changeScope}><SelectTrigger><SelectValue placeholder="Choose an exact line"/></SelectTrigger><SelectContent>{scopes.map(s=><SelectItem key={`${s.subscriptionId}:${s.lineId}`} value={`${s.subscriptionId}:${s.lineId}`}>{s.planName||`Subscription ${s.subscriptionId}`} · line …{s.lineId.slice(-4)}</SelectItem>)}</SelectContent></Select></div>)}
    </CardContent></Card>
    <OwnerGovernance accountId={accountId} accountRole={accountRole}/>
    {(queueQuery.isSuccess||evidenceQueueQuery.isSuccess)&&<p className="text-sm"><Link href="/communications-review/rules" className="underline font-medium">Open the communications review workspace</Link></p>}
    {queueQuery.isSuccess&&<Card><CardHeader><CardTitle>Authorized review queue</CardTitle><CardDescription>Available only after the server authorizes this account as an explicitly assigned reviewer. Human review only; approval and provisioning are separate.</CardDescription></CardHeader><CardContent className="space-y-3">{queueQuery.data.items.length===0?<p className="text-sm text-muted-foreground">No pending reviews.</p>:queueQuery.data.items.map(item=><ReviewItem key={item.id} item={item} refresh={()=>{queueQuery.refetch();refresh();}}/>)}</CardContent></Card>}
    {evidenceQueueQuery.isSuccess&&<EvidenceQueue items={evidenceQueueQuery.data.items} refresh={()=>evidenceQueueQuery.refetch()}/>}
    {!selected||reviewOnly?null:stateQuery.isLoading?<div className="space-y-3"><Skeleton className="h-20"/><Skeleton className="h-40"/></div>:stateQuery.isError?<Card><CardContent className="py-6 text-sm text-destructive">{(stateQuery.error as Error).message}<Button variant="link" onClick={()=>stateQuery.refetch()}>Retry</Button></CardContent></Card>:data&&draft?<>
      <Card><CardHeader className="pb-3"><CardTitle className="flex flex-wrap items-center gap-2 text-base">Saved requested policy <Badge variant="outline">Request state: {data.state}</Badge><Badge variant="secondary">Revision {data.revision}</Badge>{dirty&&<Badge variant="destructive">Unsaved edits</Badge>}</CardTitle><CardDescription>Saved requested settings, inherited resolved limits, approval state, and network evidence are distinct.</CardDescription></CardHeader><CardContent className="grid gap-3 sm:grid-cols-3 text-sm">
        <div className="rounded-md border p-3"><div className="text-muted-foreground">Requested</div><strong>{data.requested.enabled?"Enabled request":"Disabled request"}</strong></div>
        <div className="rounded-md border p-3"><div className="text-muted-foreground">Resolved inherited policy</div><strong>{data.resolved?.effective?.enabled?"Enabled in resolved policy":"Disabled in resolved policy"}</strong></div>
        <div className="rounded-md border p-3"><div className="text-muted-foreground">Network status</div><strong>{data.resolved?.networkActive?"Network-active (reported)":"Not verified active"}</strong></div>
        {data.pendingPlanId&&<p className="sm:col-span-3 text-muted-foreground">Pending plan: {data.pendingPlanId}. Approval does not itself prove network activation.</p>}
        <div className="rounded-md border p-3"><div className="text-muted-foreground">Review approval</div><strong>{data.approved===true?"Approved":data.approved===false?"Not approved":"Not reported"}</strong></div>
        <div className="rounded-md border p-3"><div className="text-muted-foreground">Verification evidence</div><strong>{data.verified==null?"None reported":String(data.verified)}</strong></div>
        {data.resolved?.locks?.map((lock,i)=><p key={i} className="sm:col-span-3 text-xs text-muted-foreground">• {lock}</p>)}
        {data.resolved&&<div className="sm:col-span-3 rounded-md border p-3"><strong>Resolved effective policy & mandatory restriction layers</strong><div className="mt-3 grid gap-3 lg:grid-cols-2"><div><div className="mb-1 text-xs text-muted-foreground">Resolved effective policy</div><pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(data.resolved.effective,null,2)}</pre></div><div><div className="mb-1 text-xs text-muted-foreground">Conjunctive restriction layers</div><pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(data.resolved.restrictionLayers,null,2)}</pre></div></div></div>}
        {!!data.capabilities?.length&&<div className="sm:col-span-3 rounded-md border p-3"><div className="mb-2 font-medium">Provider capability evidence</div><p className="mb-2 text-xs text-muted-foreground">Plan allowance or endpoint reachability is not routing evidence.</p><div className="grid gap-2 sm:grid-cols-2">{data.capabilities.map((c:any,i:number)=><div key={i} className="rounded border p-2 text-xs"><strong>{String(c.channel).toUpperCase()} {c.direction}: {c.verified?"Verified":"Unverified"}</strong>{!c.verified&&Array.isArray(c.prerequisites)&&<ul className="mt-1 list-disc pl-4">{c.prerequisites.map((p:string,j:number)=><li key={j}>{p}</li>)}</ul>}</div>)}</div></div>}
      </CardContent></Card>
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm">{dirty?<span className="font-medium text-amber-700">Unsaved policy edits</span>:"No unsaved policy edits"}</p><Button variant="outline" size="sm" disabled={saving} onClick={reloadRequested}>{dirty?"Discard edits & reload latest":"Reload latest revision"}</Button></div>
      <CommunicationsPolicyEditor value={draft} onChange={setDraft} editable={editable} />
      {data.reviewAvailable===false&&<p className="text-sm text-muted-foreground">Personal settings are saved with your profile. Organization review is unavailable until your plan has a verified brand and organization. Saving does not activate network routing.</p>}
      <div className="flex flex-wrap gap-2"><Button disabled={!canEdit||!dirty||saving} onClick={()=>save(draft!,false)}>{saving?"Saving…":"Save requested settings"}</Button>{data.reviewAvailable!==false&&<><Button variant="outline" disabled={!canEdit||!dirty||saving} onClick={()=>save(draft!,true)}>Submit for review</Button><Button variant="outline" disabled={!canEdit||!draft.enabled||saving} onClick={()=>save({...draft!,enabled:false},true)}>Request disable</Button></>}</div>
      {notice&&<p role={noticeIsError?"alert":"status"} className={`rounded-md border p-3 text-sm ${noticeIsError?"border-destructive/30 text-destructive":"bg-muted/40"}`}>{notice}</p>}
      <Card><CardHeader><CardTitle>Test & review tools</CardTitle><CardDescription>Synthetic-only results. No live provider behavior, delivery, network routing, or sentiment is claimed.</CardDescription></CardHeader><CardContent className="space-y-4">
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">Live media, live sentiment analysis, and media export are blocked. These controls only queue or analyze fixed, labelled synthetic samples; requests include the selected scope only, never user-entered message content.</div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"><div><Label>Channel</Label><Select value={input.channel} onValueChange={v=>setInput({...input,channel:v})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{["voice","sms","mms"].map(v=><SelectItem key={v} value={v}>{v.toUpperCase()}</SelectItem>)}</SelectContent></Select></div><div><Label>Direction</Label><Select value={input.direction} onValueChange={v=>setInput({...input,direction:v})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{["inbound","outbound"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent></Select></div><div><Label>Destination</Label><Input value={input.destination} onChange={e=>setInput({...input,destination:e.target.value})}/></div><div><Label>Time in your local timezone</Label><Input type="datetime-local" value={input.at} onChange={e=>setInput({...input,at:e.target.value})}/></div>
          {input.channel==="voice"&&<div><Label>Call condition</Label><Select value={input.condition} onValueChange={v=>setInput({...input,condition:v})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{["unconditional","busy","unanswered","unreachable"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent></Select></div>}
          {input.channel!=="voice"&&<div><Label>Delivery status</Label><Select value={input.delivery} onValueChange={v=>setInput({...input,delivery:v})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{["confirmed","unknown","failed"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent></Select></div>}
        </div>
        <div className="flex flex-wrap gap-4 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={input.international} onChange={e=>setInput({...input,international:e.target.checked})}/>International</label><label className="flex items-center gap-2"><input type="checkbox" checked={input.premium} onChange={e=>setInput({...input,premium:e.target.checked})}/>Premium</label></div>
        {input.channel==="mms"&&<div className="grid gap-3 sm:grid-cols-2"><div><Label>Attachment type</Label><Select value={input.attachmentType} onValueChange={v=>setInput({...input,attachmentType:v})}><SelectTrigger><SelectValue placeholder="Choose type"/></SelectTrigger><SelectContent>{["image/jpeg","image/png","application/pdf"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent></Select></div><div><Label>Attachment size (bytes)</Label><Input type="number" min="0" value={input.attachmentBytes} onChange={e=>setInput({...input,attachmentBytes:Number(e.target.value)})}/></div></div>}
        <div className="grid gap-3 sm:grid-cols-2"><div className="space-y-1"><Label>Failed destinations (comma-separated E.164)</Label><Input value={input.failedDestinations} onChange={e=>setInput({...input,failedDestinations:e.target.value})}/></div><div className="space-y-1"><Label>Previously visited destinations (comma-separated E.164)</Label><Input value={input.visited} onChange={e=>setInput({...input,visited:e.target.value})}/></div></div>
        <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={!draft} onClick={simulate}>Preview unsaved policy synthetically</Button><Button variant="outline" onClick={loadSample}>Load labelled synthetic interactions</Button><Button variant="outline" disabled={!selected} onClick={queueSyntheticSample}>Queue labelled synthetic sample</Button><Button variant="outline" disabled={!canAnalyzeSample} onClick={analyzeSyntheticSample}>Analyze fixed synthetic sample with AI</Button></div>
        {!canAnalyzeSample&&<p className="text-xs text-muted-foreground">AI sample analysis requires plan-entitled sentiment plus persisted processing consent and provider processing.</p>}
        {sample&&<SampleSummary kind={sample.kind} body={sample.body}/>}
        <div className="space-y-2"><Label>AI drafting assistance</Label><p className="text-xs text-muted-foreground">Do not enter phone numbers, URLs, or private information. Gemini requests require processing consent and provider processing to already be persisted. Suggestions are reviewable drafts and never auto-save.</p><div className="flex gap-2"><Input value={instruction} onChange={e=>setInstruction(e.target.value)} placeholder="Describe a change to review"/><Button variant="outline" disabled={!instruction.trim()||!data.requested.ai.processingConsent||!data.requested.ai.providerProcessing} onClick={assistance}>Suggest draft</Button></div>{(!data.requested.ai.processingConsent||!data.requested.ai.providerProcessing)&&<p className="text-xs text-muted-foreground">Persist both AI processing consent and provider processing before requesting a draft.</p>}{assist&&<div className="rounded-md border p-3 text-sm"><p className="mb-2">{assist.notice||"Reviewable suggestion; no policy was changed."}</p><pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(assist.draft,null,2)}</pre><Button size="sm" variant="outline" onClick={()=>{try{setDraft(communicationsPolicySchema.parse(assist.draft));setNotice("Draft copied into the editor for review. It has not been saved.");}catch{setNotice("Suggested draft does not match the policy schema.");}}}>Copy into editor for review</Button></div>}</div>
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Requested-policy history</CardTitle><CardDescription>Restore a prior requested policy as a new reviewable request; this is not network rollback.</CardDescription></CardHeader><CardContent className="space-y-2">{(data.history??[]).length===0?<p className="text-sm text-muted-foreground">No request history supplied.</p>:(data.history??[]).map((h:any,i:number)=><div key={h.id??i} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Revision {h.revision??"—"} · {h.state??"historical request"}</span>{h.requested&&<Button size="sm" variant="outline" onClick={()=>save(communicationsPolicySchema.parse(h.requested),true)}>Request restore</Button>}</div>)}</CardContent></Card>
    </>:null}
  </div>;
}

export function CommunicationsReviewPanel() {
  return <CommunicationsSettings />;
}

function ReviewItem({item,refresh}:{item:any;refresh:()=>void}) {
  const [error,setError]=useState("");
  const [assignment,setAssignment]=useState<string>(String(item.assignment?.reviewerId??item.assignment?.id??item.assignment?.userId??item.assignment?.name??item.assignment??""));
  const [note,setNote]=useState("");
  async function decide(decision:"approve"|"reject") {
    try{const r=await apiRequest("POST",`/api/v1/me/communications/review/${encodeURIComponent(item.pendingPlanId)}`,{decision,expectedRevision:item.revision,note:note.trim(),assignment:assignment.trim()||undefined});const b=await r.json();if(!r.ok)throw new Error(b?.message||`Review failed (${r.status})`);setError("");refresh();}
    catch(e:any){setError(e?.message||"Review failed");}
  }
  async function provision(){try{const r=await apiRequest("POST",`/api/v1/me/communications/provision/${encodeURIComponent(item.pendingPlanId)}`,{});const b=await r.json();if(!r.ok)throw new Error(b?.message||`Provisioning unavailable (${r.status})`);refresh();}catch(e:any){setError(e?.message||"Provisioning unavailable");}}
  return <div className="space-y-2 rounded-md border p-3"><div className="flex flex-wrap justify-between gap-2"><strong>{item.scope?.lineId??"Scoped review"} · {item.state}</strong><span className="text-xs text-muted-foreground">Revision {item.revision}</span></div><p className="text-xs text-muted-foreground">Human reviewer decision only. Assignment and reviewer note are recorded with the decision; no automated approval or network-active claim.</p><pre className="max-h-32 overflow-auto text-xs whitespace-pre-wrap">{JSON.stringify({diff:item.diff,reasons:item.reasons},null,2)}</pre><div className="grid gap-2 sm:grid-cols-2"><div><Label>Reviewer assignment (required)</Label><Input value={assignment} onChange={e=>setAssignment(e.target.value)} placeholder="Reviewer ID"/></div><div><Label>Decision note (required)</Label><Input value={note} onChange={e=>setNote(e.target.value)} placeholder="Explain the human decision"/></div></div><div className="flex gap-2"><Button size="sm" disabled={!note.trim()||!assignment.trim()} onClick={()=>decide("approve")}>Approve request</Button><Button size="sm" variant="outline" disabled={!note.trim()||!assignment.trim()} onClick={()=>decide("reject")}>Reject</Button><Button size="sm" variant="outline" onClick={provision}>Attempt provisioning</Button></div>{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}</div>;
}

function EvidenceQueue({items,refresh}:{items:any[];refresh:()=>void}) {
  return <Card><CardHeader><CardTitle>Authorized synthetic evidence queue</CardTitle><CardDescription>Rendered only after successful reviewer-authorized access. These are labelled fixed synthetic samples, never live media or user-submitted content.</CardDescription></CardHeader><CardContent className="space-y-3">{items.length===0?<p className="text-sm text-muted-foreground">No synthetic evidence items assigned.</p>:items.map(item=><EvidenceQueueItem key={item.id} item={item} refresh={refresh}/>)}</CardContent></Card>;
}

function EvidenceQueueItem({item,refresh}:{item:any;refresh:()=>void}) {
  const [decision,setDecision]=useState<"needs_context"|"dismissed"|"escalated">("needs_context");
  const [note,setNote]=useState("");
  const [assignment,setAssignment]=useState<string>(String(item.assignment?.reviewerId??item.assignment?.id??item.assignment?.userId??item.assignment?.name??item.assignment??""));
  const [reason,setReason]=useState("");
  const [error,setError]=useState("");
  const [working,setWorking]=useState(false);
  async function resolve() {
    if(!note.trim()||working)return;
    setWorking(true);setError("");
    try{const r=await apiRequest("POST",`/api/v1/me/communications/evidence/${encodeURIComponent(item.id)}/resolve`,{decision,note:note.trim(),assignment:assignment.trim()||undefined});const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b?.message||`Resolution failed (${r.status})`);setNote("");refresh();}
    catch(e:any){setError(e?.message||"Resolution failed");}
    finally{setWorking(false);}
  }
  async function lifecycle(action:"hold"|"release"|"delete") {
    if(!reason.trim()||working||action==="delete"&&item.legalHold)return;
    setWorking(true);setError("");
    try{const r=await apiRequest("POST",`/api/v1/me/communications/evidence/${encodeURIComponent(item.id)}/lifecycle`,{action,reason:reason.trim()});const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b?.message||`Lifecycle request failed (${r.status})`);setReason("");refresh();}
    catch(e:any){setError(e?.message||"Lifecycle request failed");}
    finally{setWorking(false);}
  }
  return <div className="space-y-3 rounded-md border p-3">
    <div className="flex flex-wrap items-start justify-between gap-2"><div><strong>Synthetic evidence · {String(item.id)}</strong><div className="text-xs text-muted-foreground">State: {item.state} · scope: {item.scope?.lineId??"scoped"} · assigned: {item.assignment?.name??item.assignment?.reviewerId??item.assignment??"unassigned"}</div></div><Badge variant={item.legalHold?"destructive":"outline"}>{item.legalHold?"Legal hold":"No legal hold"}</Badge></div>
    <div className="grid gap-2 sm:grid-cols-3 text-xs"><div><strong>Reason</strong><p>{item.reason??"—"}</p></div><div><strong>Expires</strong><p>{item.expiresAt??"Not specified"}</p></div><div><strong>Resolution</strong><p>{typeof item.resolution==="string"?item.resolution:JSON.stringify(item.resolution??"Pending")}</p></div></div>
    <div><strong className="text-xs">Labelled synthetic evidence</strong><pre className="mt-1 max-h-48 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">{JSON.stringify(item.evidence,null,2)}</pre></div>
    <div className="grid gap-2 sm:grid-cols-3"><div><Label>Resolution</Label><Select value={decision} onValueChange={(v:any)=>setDecision(v)}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="needs_context">Needs context</SelectItem><SelectItem value="dismissed">Dismissed</SelectItem><SelectItem value="escalated">Escalated</SelectItem></SelectContent></Select></div><div><Label>Reviewer assignment</Label><Input value={assignment} onChange={e=>setAssignment(e.target.value)} placeholder="Reviewer ID"/></div><div><Label>Decision note (required)</Label><Input value={note} onChange={e=>setNote(e.target.value)} placeholder="Human review note"/></div></div>
    <Button size="sm" disabled={!note.trim()||working} onClick={resolve}>Save human resolution</Button>
    <div className="grid gap-2 border-t pt-3 sm:grid-cols-[1fr_auto_auto_auto] items-end"><div><Label>Lifecycle reason (required)</Label><Input value={reason} onChange={e=>setReason(e.target.value)} placeholder="Why change evidence lifecycle?"/></div><Button size="sm" variant="outline" disabled={!reason.trim()||working||!!item.legalHold} onClick={()=>lifecycle("hold")}>Place hold</Button><Button size="sm" variant="outline" disabled={!reason.trim()||working||!item.legalHold} onClick={()=>lifecycle("release")}>Release hold</Button><Button size="sm" variant="destructive" disabled={!reason.trim()||working||!!item.legalHold} onClick={()=>lifecycle("delete")}>Delete evidence</Button></div>
    <p className="text-xs text-muted-foreground">Delete is unavailable while a legal hold is set; server enforcement remains authoritative.</p>{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}

function OwnerGovernance({accountId,accountRole}:{accountId:string;accountRole:string}) {
  const qc=useQueryClient();
  const isOwner=accountRole==="owner";
  const [organizationId,setOrganizationId]=useState("");
  const [reviewerId,setReviewerId]=useState("");
  const [reviewerEnabled,setReviewerEnabled]=useState(true);
  const [governanceError,setGovernanceError]=useState("");
  const [governanceIsError,setGovernanceIsError]=useState(false);
  const organizationQuery=useQuery<any>({
    queryKey:["communications-organization-policy",accountId,accountRole,organizationId],
    enabled:isOwner&&!!organizationId.trim(),
    queryFn:()=>request(`/api/v1/me/communications/organization/${encodeURIComponent(organizationId.trim())}`),
    retry:false,
  });
  const response=organizationQuery.isSuccess?organizationQuery.data:undefined;
  const revision=Number(response?.expectedRevision??response?.revision??0);
  const rawPolicies=response?.policies??response?.organization?.policies??[];
  const [policies,setPolicies]=useState<CommunicationsPolicy[]>([]);
  useEffect(()=>{setPolicies([]);setGovernanceError("");setReviewerId("");setReviewerEnabled(true);},[organizationId]);
  useEffect(()=>{if(response){try{setPolicies(rawPolicies.map((p:any)=>communicationsPolicySchema.parse(p)));}catch{setPolicies([]);}}},[organizationId,response?.expectedRevision,response?.revision]);
  const updatePolicy=(index:number,policy:CommunicationsPolicy)=>setPolicies(current=>current.map((p,i)=>i===index?policy:p));
  async function savePolicies() {
    setGovernanceError("");setGovernanceIsError(false);
    try {
      const r=await apiRequest("PUT",`/api/v1/me/communications/organization/${encodeURIComponent(organizationId.trim())}`,{expectedRevision:revision,policies});
      const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b?.message||`Organization policy save failed (${r.status})`);
      qc.setQueryData(["communications-organization-policy",accountId,accountRole,organizationId],b);setGovernanceError("Mandatory organization policy saved at the returned revision.");
    } catch(e:any){setGovernanceIsError(true);setGovernanceError(e?.message||"Could not save. Your edits are retained.");}
  }
  async function setReviewer() {
    setGovernanceError("");setGovernanceIsError(false);
    try {
      const r=await apiRequest("PUT","/api/v1/me/communications/reviewers",{organizationId:organizationId.trim(),reviewerId:reviewerId.trim(),enabled:reviewerEnabled});
      const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b?.message||`Reviewer assignment failed (${r.status})`);
      setGovernanceError("Reviewer assignment updated. Queue access remains controlled by server authorization.");
      qc.invalidateQueries({queryKey:["communications-review-queue"]});
    } catch(e:any){setGovernanceIsError(true);setGovernanceError(e?.message||"Could not update reviewer assignment.");}
  }
  if(!isOwner)return null;
  return <Card><CardHeader><CardTitle>Organization communications governance</CardTitle><CardDescription>Owner controls are organization-scoped and revision-aware. Owner status alone does not authorize queue decisions; explicit reviewer assignment and server authorization are required.</CardDescription></CardHeader><CardContent className="space-y-4">
    <div className="space-y-2"><Label>Organization ID</Label><Input value={organizationId} onChange={e=>setOrganizationId(e.target.value)} placeholder="Enter the exact organization ID"/><p className="text-xs text-muted-foreground">No organization is selected automatically.</p></div>
    {organizationId.trim()&&organizationQuery.isLoading&&<Skeleton className="h-16"/>}
    {organizationQuery.isError&&<p role="alert" className="text-sm text-destructive">{(organizationQuery.error as Error).message}<Button variant="link" onClick={()=>organizationQuery.refetch()}>Retry</Button></p>}
    {response&&<div className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm">Organization policy revision <strong>{revision}</strong></p><Button variant="outline" size="sm" onClick={()=>setPolicies(current=>[...current,defaultCommunicationsPolicy()])}>Add mandatory policy layer</Button></div>
      {policies.length===0?<p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">No mandatory organization layers are configured.</p>:policies.map((policy,index)=><div key={index} className="space-y-2 rounded-md border p-3"><div className="flex items-center justify-between"><strong className="text-sm">Mandatory layer {index+1}</strong><Button size="sm" variant="ghost" onClick={()=>setPolicies(current=>current.filter((_,i)=>i!==index))}>Remove</Button></div><CommunicationsPolicyEditor value={policy} onChange={value=>updatePolicy(index,value)}/></div>)}
      <Button onClick={savePolicies}>Save mandatory policies</Button>
    </div>}
    {!!organizationId.trim()&&<div className="space-y-3 border-t pt-4"><div><h3 className="font-medium">Explicit reviewer assignment</h3><p className="text-xs text-muted-foreground">Assign a reviewer identity for this organization. This does not grant access by owner role alone.</p></div><div className="grid gap-3 sm:grid-cols-[1fr_auto_auto] items-end"><div className="space-y-1"><Label>Reviewer ID</Label><Input value={reviewerId} onChange={e=>setReviewerId(e.target.value)} placeholder="Exact reviewer user ID"/></div><label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={reviewerEnabled} onChange={e=>setReviewerEnabled(e.target.checked)}/>Enabled</label><Button variant="outline" disabled={!reviewerId.trim()} onClick={setReviewer}>Save assignment</Button></div></div>}
    {governanceError&&<p role={governanceIsError?"alert":"status"} className={`rounded-md border p-3 text-sm ${governanceIsError?"border-destructive/30 text-destructive":"bg-muted/40"}`}>{governanceError}</p>}
    <p className="text-xs text-muted-foreground">Policy templates are review-required guidance, never certifications. Restrictive mandatory controls apply conjunctively.</p>
  </CardContent></Card>;
}

function SampleSummary({kind,body}:{kind:string;body:any}) {
  if(kind==="simulation")return <div className="rounded-md border p-3"><strong className="text-sm">Synthetic simulation outcome</strong><p className="mb-2 text-xs text-muted-foreground">Not a live route, provider result, delivery confirmation, or network activation.</p><pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(body,null,2)}</pre></div>;
  const aggregate=body?.aggregate??body?.summary??body??{};
  const interactions=body?.interactions??body?.samples??[];
  const fields=["population","scored","unscored","coverage","positive","negative","denominator"];
  return <div className="space-y-3 rounded-md border p-3"><div><strong className="text-sm">Synthetic sample outcomes</strong><p className="text-xs text-muted-foreground">Labelled synthetic interactions and sentiment aggregates only; not live message or network data.</p></div>
    {body?.notice&&<p className="rounded bg-muted p-2 text-xs">{body.notice}</p>}
    {(body?.model||body?.version||body?.provenance||body?.modelProvenance)&&<p className="text-xs text-muted-foreground">Aggregate model provenance: {body?.model??"—"} · version {body?.version??"—"} · {typeof body?.provenance==="string"?body.provenance:JSON.stringify(body?.provenance??body?.modelProvenance??"synthetic sample")}</p>}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{fields.map(key=><div key={key} className="rounded border p-2"><div className="text-xs capitalize text-muted-foreground">{key}</div><div className="text-sm font-medium">{aggregate[key]??"—"}</div></div>)}</div>
    <div className="space-y-2">{Array.isArray(interactions)&&interactions.map((item:any,i:number)=><div key={item.id??i} className="rounded border p-3 text-xs"><div className="flex flex-wrap justify-between gap-2"><strong>Sample interaction {i+1}</strong><span>Sentiment: {item.sentiment??"unscored"} · uncertainty: {item.uncertainty??"—"}</span></div><div className="mt-1">Time: {item.at??item.timestamp??item.occurredAt??item.createdAt??"Not supplied"} · model/version: {item.model??"—"} / {item.version??"—"}</div>{(item.text||item.content||item.supportingText||item.supporting_text||item.message)&&<p className="mt-2 whitespace-pre-wrap">{item.supportingText??item.supporting_text??item.text??item.content??item.message}</p>}<div>References: {JSON.stringify(item.references??item.reference??[])}</div>{item.notice&&<p className="mt-1 text-muted-foreground">{item.notice}</p>}</div>)}</div>
  </div>;
}
