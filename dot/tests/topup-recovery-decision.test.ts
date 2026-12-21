import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { topUpReservationRecoveryDecision } from "../server/topup";

describe("top-up durable recovery decisions", () => {
  it("resumes only a durably recorded or count-confirmed carrier success", () => {
    assert.deepEqual(
      topUpReservationRecoveryDecision({
        recordedOutcome: "attached",
        baselineCount: 1,
        liveCount: 1,
      }),
      { state: "resume", outcome: "attached" },
    );
    assert.deepEqual(
      topUpReservationRecoveryDecision({
        recordedOutcome: "unknown",
        baselineCount: 1,
        liveCount: 2,
      }),
      { state: "resume", outcome: "attached" },
    );
    assert.deepEqual(
      topUpReservationRecoveryDecision({
        recordedOutcome: "skipped",
        baselineCount: null,
        liveCount: null,
      }),
      { state: "resume", outcome: "skipped" },
    );
  });

  it("never turns an uncertain submission into a replacement sale", () => {
    assert.deepEqual(
      topUpReservationRecoveryDecision({
        recordedOutcome: "unknown",
        baselineCount: 1,
        liveCount: 1,
      }),
      { state: "pending" },
    );
    assert.deepEqual(
      topUpReservationRecoveryDecision({
        recordedOutcome: undefined,
        baselineCount: 1,
        liveCount: null,
      }),
      { state: "pending" },
    );
  });

  it("voids only the explicit no-post/rejection cases", () => {
    assert.deepEqual(
      topUpReservationRecoveryDecision({
        recordedOutcome: "definitive_rejection",
        baselineCount: 1,
        liveCount: 1,
      }),
      { state: "void_no_post" },
    );
    assert.deepEqual(
      topUpReservationRecoveryDecision({
        recordedOutcome: undefined,
        baselineCount: null,
        liveCount: null,
      }),
      { state: "void_no_post" },
    );
  });
});
describe("OXIO same-plan replacement (count stays flat)", () => {
  it("resumes when the POST's returned user-plan is live even though the count did not rise", () => {
    assert.deepEqual(
      topUpReservationRecoveryDecision({ recordedOutcome: "unknown", baselineCount: 1, liveCount: 1, capturedIdLive: true }),
      { state: "resume", outcome: "attached" },
    );
    assert.deepEqual(
      topUpReservationRecoveryDecision({ recordedOutcome: "unknown", baselineCount: 1, liveCount: 1, capturedIdLive: false }),
      { state: "pending" },
    );
  });
});
