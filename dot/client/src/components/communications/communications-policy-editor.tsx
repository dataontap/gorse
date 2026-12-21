import { useState } from "react";
import { communicationsPolicySchema, defaultCommunicationsPolicy, type CommunicationsPolicy } from "@shared/communications-policy";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, Trash2, ArrowUp, ArrowDown } from "lucide-react";
import { complianceTemplates } from "@shared/communications-policy";

type Props = { value?: CommunicationsPolicy; onChange: (value: CommunicationsPolicy) => void; editable?: string[]; readOnly?: boolean };
const sections = ["voice", "schedule", "sms", "mms", "restrictions", "ai", "compliance"];
const uses = ["transcription", "summaries", "sentiment", "topic_tagging", "action_items", "support_escalation", "draft_replies"] as const;
const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const title = (v: string) => v.replace(/([A-Z])/g, " $1").replace(/_/g, " ").replace(/^./, c => c.toUpperCase());

export function CommunicationsPolicyEditor({ value, onChange, editable = sections, readOnly = false }: Props) {
  const candidate = value ?? defaultCommunicationsPolicy();
  const parsedPolicy = communicationsPolicySchema.safeParse(candidate);
  const policy = (parsedPolicy.success ? parsedPolicy.data : candidate) as CommunicationsPolicy;
  const [holiday, setHoliday] = useState("");
  const update = (path: string, next: unknown) => {
    const copy: any = structuredClone(policy);
    const keys = path.split(".");
    let at = copy;
    for (const key of keys.slice(0, -1)) at = at[key];
    at[keys[keys.length - 1]] = next;
    onChange(copy as CommunicationsPolicy);
  };
  const checkList = (label: string, path: string, options: readonly string[]) => {
    const selected: string[] = path.split(".").reduce((v: any, k) => v?.[k], policy as any) ?? [];
    const selectedStrings = selected.map(String);
    const isDayList = path === "schedule.days" || path === "restrictions.window.days";
    return <div className="space-y-2"><Label>{label}</Label><div className="flex flex-wrap gap-2">{options.map(v => <label key={v} className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm"><input disabled={readOnly} type="checkbox" checked={selectedStrings.includes(v)} onChange={e => {
      const next = e.target.checked ? [...selectedStrings, v] : selectedStrings.filter(x => x !== v);
      update(path, isDayList ? next.map(Number) : next);
    }} />{isDayList ? days[Number(v)] : title(v)}</label>)}</div></div>;
  };
  const text = (label: string, path: string, val: string, placeholder = "+12025550123") => <div key={path} className="space-y-1"><Label>{label}</Label><Input disabled={readOnly} value={val} placeholder={placeholder} onChange={e => update(path, e.target.value)} /></div>;
  const toggle = (label: string, path: string, val: boolean) => <label key={path} className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm"><span>{label}</span><Switch disabled={readOnly} checked={val} onCheckedChange={v => update(path, v)} /></label>;
  const input = (label: string, path: string, val: string | number, type = "text", min?: number, max?: number) => <div className="space-y-1"><Label>{label}</Label><Input disabled={readOnly} type={type} min={min} max={max} value={val} onChange={e => update(path, type === "number" ? Number(e.target.value) : e.target.value)} /></div>;
  const select = (label: string, path: string, val: string, options: string[]) => <div className="space-y-1"><Label>{label}</Label><Select disabled={readOnly} value={val} onValueChange={v => update(path, v)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{options.map(o => <SelectItem key={o} value={o}>{title(o)}</SelectItem>)}</SelectContent></Select></div>;
  const editableSection = (name: string) => !readOnly && editable.includes(name);
  const dayOptions = ["0","1","2","3","4","5","6"];
  return <div className="space-y-4">
    <Card><CardHeader className="pb-3"><CardTitle className="text-lg">Communications routing</CardTitle><CardDescription>Requested policy and guardrails. Saving a request does not activate network routing.</CardDescription></CardHeader><CardContent className="space-y-4">
      {toggle("Enable requested communications policy", "enabled", policy.enabled)}
      <p className="text-xs text-muted-foreground">Enabled by default for new communications configurations. Your saved on/off choice is preserved. This setting does not activate live carrier routing.</p>
    </CardContent></Card>
    <Card><CardHeader className="pb-3"><CardTitle>Voice forwarding & hunt group</CardTitle>{!editableSection("voice")&&<CardDescription>Locked by plan; requested values are shown and remain unchanged.</CardDescription>}</CardHeader><CardContent className="space-y-4"><fieldset disabled={!editableSection("voice")} className="space-y-4 disabled:opacity-80">
      <div className="grid gap-3 sm:grid-cols-2">{(["unconditional","busy","unanswered","unreachable"] as const).map(k => text(`${title(k)} forwarding`, `voice.forwarding.${k}`, policy.voice.forwarding[k]))}</div>
      <div className="space-y-1"><Label>Hunt order</Label><Select disabled={readOnly||!editableSection("voice")} value={policy.voice.strategy} onValueChange={v=>update("voice.strategy",v)}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="ordered">Ordered</SelectItem><SelectItem value="simultaneous" disabled>Simultaneous — unavailable</SelectItem></SelectContent></Select><p className="text-xs text-muted-foreground">Simultaneous ringing is unavailable until provider support is verified.</p></div>
      <div className="space-y-2"><div className="flex justify-between items-center"><Label>Hunt members (max 10)</Label><Button type="button" size="sm" variant="outline" disabled={!editableSection("voice") || policy.voice.hunt.length >= 10} onClick={() => update("voice.hunt", [...policy.voice.hunt, { destination: "", timeout: 20 }])}><Plus className="h-4 w-4 mr-1"/>Add member</Button></div>
        {policy.voice.hunt.map((m,i)=><div key={i} className="grid gap-2 sm:grid-cols-[1fr_120px_auto] items-end rounded-md border p-3">{text(`Member ${i+1}`,`voice.hunt.${i}.destination`,m.destination)}{input("Timeout (sec)",`voice.hunt.${i}.timeout`,m.timeout,"number",5,120)}<Button type="button" variant="ghost" disabled={readOnly} aria-label="Remove hunt member" onClick={()=>update("voice.hunt",policy.voice.hunt.filter((_,j)=>i!==j))}><Trash2 className="h-4 w-4"/></Button></div>)}</div>
      <div className="space-y-1">{policy.voice.hunt.map((m,i)=><div key={`order-${i}`} className="flex items-center justify-between gap-2 rounded border px-3 py-1.5 text-xs"><span>Order {i+1} · {m.destination||"No destination yet"}</span><span className="flex gap-1"><Button type="button" size="sm" variant="ghost" disabled={!editableSection("voice")||i===0} aria-label={`Move hunt member ${i+1} up`} onClick={()=>{const next=[...policy.voice.hunt];[next[i-1],next[i]]=[next[i],next[i-1]];update("voice.hunt",next);}}><ArrowUp className="h-3 w-3"/></Button><Button type="button" size="sm" variant="ghost" disabled={!editableSection("voice")||i===policy.voice.hunt.length-1} aria-label={`Move hunt member ${i+1} down`} onClick={()=>{const next=[...policy.voice.hunt];[next[i+1],next[i]]=[next[i],next[i+1]];update("voice.hunt",next);}}><ArrowDown className="h-3 w-3"/></Button></span></div>)}</div>
      <div className="grid gap-3 sm:grid-cols-3">{text("Overflow destination","voice.overflow",policy.voice.overflow)}{select("Fallback","voice.fallback",policy.voice.fallback,["voicemail","deny","hold"])}{input("Maximum forwarding hops","voice.maxHops",policy.voice.maxHops,"number",1,5)}</div>
    </fieldset></CardContent></Card>
    <Card><CardHeader><CardTitle>Business schedule</CardTitle>{!editableSection("schedule")&&<CardDescription>Locked by plan; inherited values are shown.</CardDescription>}</CardHeader><CardContent className="space-y-4"><fieldset disabled={!editableSection("schedule")} className="space-y-4 disabled:opacity-80">{toggle("Apply business hours", "schedule.enabled", policy.schedule.enabled)}
      <div className="grid gap-3 sm:grid-cols-3">{input("IANA timezone","schedule.timezone",policy.schedule.timezone)}{input("Start","schedule.start",policy.schedule.start,"time")}{input("End","schedule.end",policy.schedule.end,"time")}</div>{checkList("Days","schedule.days",dayOptions)}
      <div className="space-y-2"><Label>Holiday dates</Label><div className="flex gap-2"><Input type="date" value={holiday} onChange={e=>setHoliday(e.target.value)}/><Button type="button" variant="outline" disabled={!holiday || policy.schedule.holidays.length>=100} onClick={()=>{if(holiday&&!policy.schedule.holidays.includes(holiday))update("schedule.holidays",[...policy.schedule.holidays,holiday]);setHoliday("");}}>Add</Button></div><div className="flex flex-wrap gap-2">{policy.schedule.holidays.map(d=><Button key={d} type="button" variant="secondary" size="sm" disabled={readOnly} onClick={()=>update("schedule.holidays",policy.schedule.holidays.filter(x=>x!==d))}>{d} ×</Button>)}</div></div>
    </fieldset></CardContent></Card>
    {(["sms","mms"] as const).map(ch => <Card key={ch}><CardHeader><CardTitle>{ch.toUpperCase()} routing & delivery</CardTitle>{!editableSection(ch)&&<CardDescription>Locked by plan; requested values are shown.</CardDescription>}</CardHeader><CardContent className="space-y-4"><fieldset disabled={!editableSection(ch)} className="space-y-4 disabled:opacity-80">
      <div className="grid gap-3 sm:grid-cols-2">{toggle("Inbound",`${ch}.inbound`,policy[ch].inbound)}{toggle("Outbound",`${ch}.outbound`,policy[ch].outbound)}{text("Forward to",`${ch}.forwardTo`,policy[ch].forwardTo)}{toggle("Delivery status reporting",`${ch}.deliveryStatus`,policy[ch].deliveryStatus)}</div>
      {ch==="mms" && <><div className="space-y-2">{checkList("Allowed attachment types","mms.attachmentTypes",["image/jpeg","image/png","application/pdf"] as const)}</div>{input("Maximum attachment size (bytes)","mms.maxAttachmentBytes",policy.mms.maxAttachmentBytes,"number",0,10000000)}<p className="text-xs text-muted-foreground">Attachments use quarantine and scanning; remote fetching is disabled.</p></>}
    </fieldset></CardContent></Card>)}
    <Card><CardHeader><CardTitle>Restrictions & permitted window</CardTitle>{!editableSection("restrictions")&&<CardDescription>Locked by plan; inherited restriction values are shown.</CardDescription>}</CardHeader><CardContent className="space-y-4"><fieldset disabled={!editableSection("restrictions")} className="space-y-4 disabled:opacity-80">
      {text("Fixed destination","restrictions.fixedNumber",policy.restrictions.fixedNumber)}
      {(["approved","blocked"] as const).map(kind=><NumberList key={kind} title={`${title(kind)} numbers`} values={policy.restrictions[kind]} disabled={readOnly||!editableSection("restrictions")} onChange={v=>update(`restrictions.${kind}`,v)}/>)}
      {checkList("Allowed channels","restrictions.channels",["voice","sms","mms"])}{checkList("Allowed directions","restrictions.directions",["inbound","outbound"])}
      <div className="grid gap-3 sm:grid-cols-2">{toggle("Deny international", "restrictions.denyInternational",policy.restrictions.denyInternational)}{toggle("Deny premium destinations","restrictions.denyPremium",policy.restrictions.denyPremium)}</div>
      <div className="rounded-md border p-3 space-y-3"><Label>Permitted time window</Label>{toggle("Apply window","restrictions.window.enabled",policy.restrictions.window.enabled)}<div className="grid gap-3 sm:grid-cols-3">{input("IANA timezone","restrictions.window.timezone",policy.restrictions.window.timezone)}{input("Start","restrictions.window.start",policy.restrictions.window.start,"time")}{input("End","restrictions.window.end",policy.restrictions.window.end,"time")}</div>{checkList("Days","restrictions.window.days",dayOptions)}</div>
    </fieldset></CardContent></Card>
    <Card><CardHeader><CardTitle>AI uses & authorization</CardTitle><CardDescription>Consent and processing controls are independent of AI feature entitlements. {!editableSection("ai")&&"Inherited values are locked by plan."}</CardDescription></CardHeader><CardContent className="space-y-4"><fieldset disabled={!editableSection("ai")} className="space-y-4 disabled:opacity-80">{checkList("Permitted uses","ai.uses",uses)}
      <div className="grid gap-3 sm:grid-cols-3">{toggle("Processing consent","ai.processingConsent",policy.ai.processingConsent)}{toggle("Provider processing","ai.providerProcessing",policy.ai.providerProcessing)}{toggle("Outbound authorization","ai.outboundAuthorization",policy.ai.outboundAuthorization)}</div>
    </fieldset></CardContent></Card>
    <Card><CardHeader><CardTitle>Compliance & lifecycle</CardTitle><CardDescription>Templates are review-required starting points, not certifications or legal advice. They do not prevent insider trading; organization and jurisdiction controls require separate review. {!editableSection("compliance")&&"Inherited values are locked by plan."}</CardDescription></CardHeader><CardContent className="space-y-4"><fieldset disabled={!editableSection("compliance")} className="space-y-4 disabled:opacity-80">
      <div className="space-y-1"><Label>Review-required template</Label><Select disabled={!editableSection("compliance")} value={policy.compliance.template} onValueChange={v=>{const template=v as "none"|"support"|"financial"|"consulting";const defaults=template==="none"?{disclosure:false,redaction:true,escalation:false,informationBarrier:false}:{...complianceTemplates[template]};update("compliance",{...policy.compliance,template,recording:false,jurisdictionReview:false,...defaults});}}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{["none","support","financial","consulting"].map(v=><SelectItem key={v} value={v}>{title(v)}</SelectItem>)}</SelectContent></Select></div>
      <div className="grid gap-3 sm:grid-cols-2">{toggle("Recording","compliance.recording",policy.compliance.recording)}{toggle("Disclosure","compliance.disclosure",policy.compliance.disclosure)}{toggle("Redaction","compliance.redaction",policy.compliance.redaction)}{input("Retention (days)","compliance.retentionDays",policy.compliance.retentionDays,"number",1,365)}{toggle("Information barrier","compliance.informationBarrier",policy.compliance.informationBarrier)}{toggle("Escalation","compliance.escalation",policy.compliance.escalation)}{toggle("Jurisdiction review","compliance.jurisdictionReview",policy.compliance.jurisdictionReview)}</div>
    </fieldset></CardContent></Card>
  </div>;
}

function NumberList({title: label, values, disabled, onChange}: {title:string;values:string[];disabled:boolean;onChange:(v:string[])=>void}) {
  const [value,setValue]=useState("");
  return <div className="space-y-2"><Label>{label}</Label><div className="flex gap-2"><Input value={value} placeholder="+12025550123" onChange={e=>setValue(e.target.value)} disabled={disabled}/><Button type="button" variant="outline" disabled={disabled||!value} onClick={()=>{onChange([...values,value]);setValue("");}}>Add</Button></div><div className="flex flex-wrap gap-2">{values.map(v=><Button type="button" key={v} variant="secondary" size="sm" disabled={disabled} onClick={()=>onChange(values.filter(x=>x!==v))}>{v} ×</Button>)}</div></div>;
}

export default CommunicationsPolicyEditor;
