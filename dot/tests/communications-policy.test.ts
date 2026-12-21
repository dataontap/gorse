import test from "node:test";
import { customizationSubmissionKind, ordinaryCustomizationChanged } from "../shared/subscriber-customization";
import assert from "node:assert/strict";
import {
  communicationsPolicySchema, defaultCommunicationsPolicy, planCommunicationsSchema,
  resolveCommunications, simulateCommunications, inSchedule, capabilityInventory,
} from "../shared/communications-policy";

const policy = () => { const p = defaultCommunicationsPolicy(); p.enabled = true; return p; };
test("new personal and plan policies default on without enabling carrier routing or consent", () => {
  const requested = defaultCommunicationsPolicy();
  const defaults = planCommunicationsSchema.parse({});
  assert.equal(requested.enabled, true);
  assert.equal(defaults.defaults.enabled, true);
  assert.equal(communicationsPolicySchema.parse({enabled:false}).enabled, false);
  assert.equal(planCommunicationsSchema.parse({defaults:{enabled:false}}).defaults.enabled, false);
  assert.equal(resolveCommunications(defaults, requested, []).networkActive, false);
  assert.equal(requested.ai.processingConsent, false);
  assert.equal(requested.ai.providerProcessing, false);
  assert.equal(requested.compliance.recording, false);
});
const plan = () => planCommunicationsSchema.parse({
  editable: ["voice","schedule","sms","mms","restrictions","ai","compliance"],
  entitlements: ["voice","sms","mms"], aiEntitlements: ["sentiment","summaries","draft_replies"],
});
const input = (extra: Record<string,unknown> = {}) => ({
  channel: "voice", direction: "outbound", destination: "+12025550124",
  at: "2026-10-14T15:00:00Z", ...extra,
});
test("all channels have independent unverified capabilities and exact scope", () => {
  const scope = { subscriptionId: 1, lineId: "line-one", brandId: "brand-one", environment: "staging" };

test("personal communications cannot swallow ordinary edits or legacy controls",()=>{
  assert.equal(customizationSubmissionKind({communicationsRouting:{},enableRoaming:true}),"combined");
  assert.equal(customizationSubmissionKind({communicationsRouting:{},selectedRoamingCountries:["MX"]}),"combined");
  assert.equal(customizationSubmissionKind({enableAdvancedCallRouting:true}),"legacy_routing");
  assert.equal(customizationSubmissionKind({communicationsRouting:{}}),"communications");
  assert.equal(customizationSubmissionKind({enableRoaming:true}),"ordinary");
  assert.equal(ordinaryCustomizationChanged({enableRoaming:true},{enableRoaming:false}),true);
  assert.equal(ordinaryCustomizationChanged({roamingCoverage:"specificCountries",roamingCountries:["US"],selectedRoamingCountries:["MX"]},{roamingCoverage:"specificCountries",roamingCountries:["US"]}),true);
  assert.equal(ordinaryCustomizationChanged({rlhPricePerTimeframe:0,roamingNetworks:["b","a"],roamingType:""},{rlhPricePerTimeframe:"0.0000",roamingNetworks:["a","b"],roamingType:null}),false);
});
  const capabilities = capabilityInventory(scope);
  assert.equal(capabilities.length, 6);
  assert.ok(capabilities.every(c => !c.verified && c.scope.lineId === scope.lineId && c.prerequisites.length >= 5));
});
test("strict validation bounds numbers, schedules, channel types and MMS safety", () => {
  assert.throws(() => communicationsPolicySchema.parse({ sms: { inbound: true, mms: true } }));
  assert.throws(() => communicationsPolicySchema.parse({ voice: { hunt: [{ destination: "911", timeout: 200 }] } }));
  assert.throws(() => communicationsPolicySchema.parse({ schedule: { timezone: "invalid/timezone" } }));
  assert.throws(() => communicationsPolicySchema.parse({ mms: { maxAttachmentBytes: 10_000_001 } }));
  assert.throws(() => communicationsPolicySchema.parse({ unknown: true }));
});
test("mandatory fixed/blocked lists win even when personal policy disabled", () => {
  const p = policy(); p.enabled = false;
  const mandatory = policy(); mandatory.restrictions.fixedNumber = "+12025550123";
  const r = resolveCommunications(plan(),p,[mandatory]);
  assert.equal(simulateCommunications(r,input()).outcome, "denied");
  assert.equal(simulateCommunications(r,input({destination:"+12025550123"})).outcome,"allowed");
});
test("plan allowlists cannot be weakened by permitted personal override", () => {
  const base = plan(); base.defaults.restrictions.approved = ["+12025550123"];
  const p = policy(); p.restrictions.approved = [];
  assert.equal(simulateCommunications(resolveCommunications(base,p,[]),input()).outcome,"denied");
});
test("emergency/service candidates are held for explicit reviewed exception, not disabled by single-number restriction", () => {
  const p=policy(); p.restrictions.fixedNumber="+12025550123";
  for (const number of ["911","112","988","611","999"]) {
    const result=simulateCommunications(resolveCommunications(plan(),p,[]),input({destination:number}));
    assert.equal(result.outcome,"held_exception_review"); assert.equal(result.networkActive,false);
  }
});
test("forwarded legs cannot bypass mandatory restrictions and fallback is explicit", () => {
  const p=policy(); p.voice.forwarding.unconditional="+12025550123"; p.voice.fallback="hold";
  const mandatory=policy(); mandatory.restrictions.blocked=["+12025550123"];
  const result=simulateCommunications(resolveCommunications(plan(),p,[mandatory]),input());
  assert.equal(result.outcome,"hold"); assert.ok(result.reasons.some(r=>r.includes("Forwarded leg denied")));
});
test("forwarding condition precedence, ordered hunt failures, overflow and loops", () => {
  const p=policy();
  p.voice.forwarding.busy="+12025550123";
  p.voice.hunt=[{destination:"+12025550125",timeout:30}]; p.voice.overflow="+12025550126";
  const r=resolveCommunications(plan(),p,[]);
  assert.deepEqual(simulateCommunications(r,input({condition:"busy"})).targets,["+12025550123"]);
  assert.deepEqual(simulateCommunications(r,input({condition:"busy",failedDestinations:["+12025550123","+12025550125"]})).targets,["+12025550126"]);
  assert.equal(simulateCommunications(r,input({condition:"busy",visited:["+12025550123"]})).outcome,"held");
  p.voice.forwarding.unconditional="+12025550124";
  assert.equal(simulateCommunications(resolveCommunications(plan(),p,[]),input()).outcome,"held");
});
test("simultaneous ringing is unavailable; uncertain delivery is held without retry", () => {
  const p=policy(); p.voice.strategy="simultaneous";
  assert.equal(simulateCommunications(resolveCommunications(plan(),p,[]),input()).outcome,"held");
  p.sms.inbound=true;
  assert.equal(simulateCommunications(resolveCommunications(plan(),p,[]),input({channel:"sms",direction:"inbound",delivery:"unknown"})).outcome,"held_unknown");
});
test("SMS and MMS direction, attachments, international/premium and channel gates are distinct", () => {
  const p=policy(); p.sms.inbound=true; p.mms.inbound=true;
  const r=resolveCommunications(plan(),p,[]);
  assert.equal(simulateCommunications(r,input({channel:"sms",direction:"inbound"})).outcome,"allowed");
  assert.equal(simulateCommunications(r,input({channel:"sms",direction:"outbound"})).outcome,"denied");
  assert.equal(simulateCommunications(r,input({channel:"mms",direction:"inbound",attachmentType:"text/html",attachmentBytes:50})).outcome,"held");
  p.restrictions.denyInternational=true;
  assert.equal(simulateCommunications(resolveCommunications(plan(),p,[]),input({international:true})).outcome,"denied");
  assert.equal(simulateCommunications(r,input({premium:true})).outcome,"denied");
  const limited=plan(); limited.entitlements=["sms"];
  assert.equal(simulateCommunications(resolveCommunications(limited,p,[]),input()).outcome,"denied");
});
test("business windows support timezones, overnight, holidays and direction/channel restrictions", () => {
  const p=policy(); p.schedule.enabled=true; p.schedule.timezone="America/New_York";
  assert.equal(inSchedule(p.schedule,"2026-10-14T15:00:00Z"),true);
  p.schedule.holidays=["2026-10-14"];
  assert.equal(inSchedule(p.schedule,"2026-10-14T15:00:00Z"),false);
  p.schedule.holidays=[]; p.schedule.start="22:00"; p.schedule.end="06:00"; p.schedule.days=[2];
  assert.equal(inSchedule(p.schedule,"2026-10-14T05:00:00Z"),true);
  p.restrictions.directions=["inbound"];
  assert.equal(simulateCommunications(resolveCommunications(plan(),p,[]),input()).outcome,"denied");
});
test("locked fields, entitlement change and mandates constrain retained requested values", () => {
  const base=plan(); base.editable=["restrictions"];
  const p=policy(); p.voice.hunt=[{destination:"+12025550123",timeout:30}]; p.ai.uses=["transcription","sentiment"];
  const r=resolveCommunications(base,p,[]);
  assert.deepEqual(r.effective.voice.hunt,[]); assert.ok(r.locks.length);
  const mandate=policy(); mandate.compliance.redaction=true; mandate.compliance.retentionDays=7;
  p.compliance.redaction=false; p.compliance.retentionDays=365; p.ai.providerProcessing=true;
  const resolved=resolveCommunications(plan(),p,[mandate]);
  assert.equal(resolved.effective.compliance.redaction,true); assert.equal(resolved.effective.compliance.retentionDays,7);
  assert.equal(resolved.effective.ai.providerProcessing,false);
  assert.equal(p.compliance.retentionDays,365); assert.equal(p.voice.hunt.length,1);
});
test("formatted numbers normalize but ambiguous numbers fail; no invented surcharge", () => {
  const r=resolveCommunications(plan(),policy(),[]);
  assert.equal(simulateCommunications(r,input({destination:"+1 (202) 555-0124"})).outcome,"allowed");
  assert.equal(simulateCommunications(r,input({destination:"2025550124"})).outcome,"denied");
  assert.match(simulateCommunications(r,input()).usageCost,/Unavailable/);
});
