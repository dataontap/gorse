import { STARTER_SCENARIOS } from "../../shared/walkthrough-starters";
import { snapshot } from "../../server/walkthrough-contract";
import {
  captureFixture,
  captureAvailability,
} from "../../server/walkthrough-capture";
import { startFixture } from "./fixture";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
const gate = captureAvailability();
if (!gate.available) throw new Error(gate.reason);
const fixture = await startFixture();
try {
  for (const starter of STARTER_SCENARIOS.filter(
    (s) => !process.argv[2] || process.argv.includes(s.slug),
  )) {
    const scenario = snapshot(starter);
    const r = await captureFixture(scenario, fixture.origin);
    const dir = path.resolve(
      "generated-artifacts/walkthrough/review",
      starter.slug,
    );
    fs.mkdirSync(dir, { recursive: true });
    const files = [
      ["video.mp4", r.mp4],
      ["poster.jpg", r.poster],
      ...r.screenshots.map((s, i) => [`step-${i + 1}.png`, s]),
    ] as [string, Buffer][];
    for (const [name, bytes] of files)
      fs.writeFileSync(path.join(dir, name), bytes);
    fs.writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify(
        {
          scenario,
          revision: fixture.revision,
          generatedAt: new Date().toISOString(),
          files: files.map(([name, b]) => ({
            name,
            bytes: b.length,
            sha256: createHash("sha256").update(b).digest("hex"),
          })),
        },
        null,
        2,
      ),
    );
    console.log("Produced", starter.slug);
  }
} finally {
  fixture.close();
}
