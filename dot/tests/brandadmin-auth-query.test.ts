import { it, mock } from "node:test";
import assert from "node:assert/strict";
import { getQueryFn } from "../client/src/lib/queryClient";

it("anonymous auth 204 is null, so the workspace gate does not block invitation acceptance", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  try {
    const controller = new AbortController();
    const signal = controller.signal;
    const result = await getQueryFn({ on401: "returnNull" })({ queryKey: ["/api/auth/user"], signal } as any);
    assert.equal(result, null);
    const requestSignal = (fetchMock.mock.calls[0].arguments[1] as any).signal;
    assert.equal(requestSignal.aborted, false);
    controller.abort();
    assert.equal(requestSignal.aborted, true);
  } finally {
    fetchMock.mock.restore();
  }
});
