import assert from "node:assert/strict";
import { test } from "node:test";
import { nextCheckin } from "../shared/checkins";

test("new customers get one check-in at a time, in order", () => {
  const base = { bought: true, delivered: true, hasPlan: true, dataSeen: false, answers: {} };
  assert.equal(nextCheckin({ ...base, bought: false }), null);
  assert.equal(nextCheckin(base), "purchase");
  assert.equal(nextCheckin({ ...base, delivered: false, answers: { purchase: true } }), null, "nothing to install yet");
  assert.equal(nextCheckin({ ...base, answers: { purchase: false } }), "install", "a purchase problem does not block the next step");
  assert.equal(nextCheckin({ ...base, answers: { purchase: true, install: false } }), "install", "asked again until it works");
  assert.equal(nextCheckin({ ...base, hasPlan: false, answers: { purchase: true, install: true } }), "addPlan");
  assert.equal(nextCheckin({ ...base, answers: { purchase: true, install: true } }), "plan");
  assert.equal(nextCheckin({ ...base, dataSeen: true, answers: { purchase: true, plan: true } }), "data", "data use proves the install");
  assert.equal(nextCheckin({ ...base, answers: { purchase: true, install: true, plan: true, data: false } }), "data");
  assert.equal(nextCheckin({ ...base, answers: { purchase: true, install: true, plan: true, data: true } }), null);
});
