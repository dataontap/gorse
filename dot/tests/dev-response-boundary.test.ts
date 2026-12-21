import assert from "node:assert/strict";
import { it } from "node:test";
import { onlyUnsentDevelopmentResponses } from "../server/dev-response-boundary";

it("does not pass an already-sent response into Vite or SPA fallback", () => {
  let calls = 0;
  const handler = onlyUnsentDevelopmentResponses(() => { calls++; });
  const next = () => { calls++; };
  handler({} as any, { headersSent: true, writableEnded: false } as any, next);
  handler({} as any, { headersSent: false, writableEnded: true } as any, next);
  assert.equal(calls, 0);
});

it("preserves the normal development request and next callback", () => {
  const req = {} as any, res = { headersSent: false, writableEnded: false } as any;
  let calls = 0;
  const next = () => { calls++; };
  const handler = onlyUnsentDevelopmentResponses((request, response, done) => {
    assert.equal(request, req);
    assert.equal(response, res);
    done();
  });
  handler(req, res, next);
  assert.equal(calls, 1);
});
