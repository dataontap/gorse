import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";

mkdirSync("dist", { recursive: true });
copyFileSync("README.md", "dist/README.md");
// Some build environments omit checkout metadata too. Keep the document
// available and record explicit unknown provenance rather than invent a SHA.
let sha = null;
try {
  sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch {
  console.warn("[repository-docs] Checkout revision unavailable; synchronization will be unverified.");
}
writeFileSync("dist/repository-revision.json", JSON.stringify({ sha, capturedAt: new Date().toISOString() }));
