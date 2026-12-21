import test from "node:test";
import assert from "node:assert/strict";
import { reconcileSyntheticRoutingOperation as reconcile, canSubmitSyntheticOperation, type RoutingOperation, type RoutingReceipt } from "../server/communications-provider-contract";

const operation = (): RoutingOperation => ({
  id:"operation-one",revision:2,scope:{subscriptionId:1,lineId:"line-one",brandId:"brand-one",environment:"staging"},
  requestedHash:"policy-hash",intent:"apply",state:"approved",processedEvents:[],
});
const receipt = (extra: Partial<RoutingReceipt> = {}): RoutingReceipt => ({
  eventId:"event-one",operationId:"operation-one",revision:2,scope:operation().scope,
  authenticated:true,replayProtected:true,contractVerified:true,outcome:"accepted",...extra,
});
test("accepted endpoint never means active and duplicate callbacks are harmless", () => {
  const pending = reconcile(operation(),receipt());
  assert.equal(pending.state,"provisioning"); assert.equal(canSubmitSyntheticOperation(pending),false);
  assert.deepEqual(reconcile(pending,receipt()),pending);
});
test("unknown and failed irreversible submissions cannot retry or regress", () => {
  const unknown = reconcile(operation(),receipt({outcome:"unknown"}));
  assert.equal(canSubmitSyntheticOperation(unknown),false);
  assert.equal(reconcile(unknown,receipt({eventId:"late-ack"})).state,"unknown");
  assert.equal(reconcile(unknown,receipt({eventId:"late-failure",outcome:"failed"})).state,"unknown");
});
test("exact identity/scope/version, auth and verified contracts all required", () => {
  for (const extra of [
    {authenticated:false},{replayProtected:false},{contractVerified:false},{revision:3},
    {operationId:"wrong"},{scope:{...operation().scope,environment:"production"}},
    {scope:{...operation().scope,lineId:"other-line"}},
  ]) assert.throws(()=>reconcile(operation(),receipt(extra)));
});
test("readback must match exact policy and disabling requires confirmation", () => {
  assert.equal(reconcile(operation(),receipt({outcome:"readback",policyHash:"wrong"})).state,"unknown");
  assert.equal(reconcile(operation(),receipt({outcome:"readback",policyHash:"policy-hash"})).state,"verified_active");
  const disable={...operation(),intent:"disable" as const};
  assert.equal(reconcile(disable,receipt({outcome:"readback",policyHash:"policy-hash"})).state,"unknown");
  assert.equal(reconcile(disable,receipt({outcome:"readback",policyHash:"policy-hash",enforcementStopped:true})).state,"disabled");
});
