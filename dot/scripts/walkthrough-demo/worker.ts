// Pull only: the console never receives a demo URL, session or DB credential.
import { startFixture } from "./fixture";
import {
  captureAvailability,
  captureFixture,
} from "../../server/walkthrough-capture";
import { createHash } from "node:crypto";
import { checkedScenario } from "../../server/walkthrough-contract";
const base = new URL(process.env.WALKTHROUGH_CONSOLE_URL || "");
if (
  base.username ||
  base.password ||
  base.href !== base.origin + "/" ||
  (base.protocol !== "https:" &&
    !(base.protocol === "http:" && base.hostname === "127.0.0.1"))
)
  throw new Error("Use a fixed HTTPS console origin");
const token = process.env.WALKTHROUGH_RECORDER_TOKEN;
if (!token || token.length < 32) throw new Error("Recorder credential missing");
const gate = captureAvailability();
if (!gate.available) throw new Error(gate.reason);
async function post(path: string, body: unknown, claim?: string) {
  const r = await fetch(`${base.origin}/api/walkthrough-recorder/${path}`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(90000),
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      ...(claim ? { "X-Recording-Claim": claim } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Recorder request returned ${r.status}`);
  return r;
}
const sleep = (n: number) => new Promise((resolve) => setTimeout(resolve, n));
const fixture = await startFixture();
try {
  do {
    try {
      const { job } = await (
        await post("claim", { revision: fixture.revision })
      ).json();
      if (job) {
        if (!/^[a-f0-9-]{36}$/.test(job.id)) throw new Error("Invalid job ID");
        const send = (action: string, data: unknown) =>
          post(`jobs/${job.id}/${action}`, data, job.claim);
        let processing = false;
        const timer = setInterval(() => {
          void send("progress", { processing }).catch(() => {});
        }, 20000);
        try {
          const spec = checkedScenario(job.scenario);
          const m = await captureFixture(spec, fixture.origin, async () => {
            processing = true;
            await send("progress", { processing });
          });
          const digest = (b: Buffer | string) =>
            createHash("sha256").update(b).digest("hex");
          const result = {
            runId: job.id,
            scenarioHash: digest(JSON.stringify(spec)),
            hashes: [m.mp4, m.poster, ...m.screenshots].map(digest),
            revision: fixture.revision,
            video: m.mp4.toString("base64"),
            poster: m.poster.toString("base64"),
            shots: m.screenshots.map((b) => b.toString("base64")),
          };
          // Lost acknowledgements retry delivery of the SAME bytes, never a new recording.
          for (let attempt = 0; ; attempt++) {
            try {
              await send("result", result);
              break;
            } catch (e) {
              if (attempt >= 2) throw e;
              await sleep(1000);
            }
          }
        } catch (e) {
          console.error("Capture failed:", (e as Error).message);
          await send("fail", {});
        } finally {
          clearInterval(timer);
        }
      }
    } catch (e) {
      console.error("Recorder unavailable:", (e as Error).message);
    }
    if (process.argv.includes("--once")) break;
    await sleep(5000);
  } while (true);
} finally {
  fixture.close();
}
