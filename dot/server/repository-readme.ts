import { readFileSync } from "node:fs";
import { join } from "node:path";

export function readRepositoryReadme(): string {
  // Read the exact document shipped by the build, not a possibly absent .git
  // checkout or remote mirror document.
  return readFileSync(join(process.cwd(), process.env.NODE_ENV === "production" ? "dist/README.md" : "README.md"), "utf8");
}
