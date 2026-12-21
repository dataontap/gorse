// Standalone synthetic frontend. Never import this configuration into the app's build.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const root = process.cwd(),
  out = path.resolve("generated-artifacts/walkthrough/site");
await build({
  configFile: false,
  root: path.resolve("client"),
  envDir: false,
  plugins: [react()],
  define: {
    "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY":
      JSON.stringify("synthetic-only"),
  },
  resolve: {
    alias: [
      {
        find: /^@clerk\/react(?:\/internal)?$/,
        replacement: path.resolve("scripts/walkthrough-demo/identity.ts"),
      },
      ...Object.entries({
        "@": "client/src",
        "@assets": "attached_assets",
        "@shared": "shared",
      }).map(([find, p]) => ({ find, replacement: path.resolve(p) })),
    ],
  },
  build: {
    outDir: out,
    emptyOutDir: true,
    minify: "esbuild",
    reportCompressedSize: false,
  },
});
fs.writeFileSync(
  path.join(out, "revision.txt"),
  execFileSync("git", ["rev-parse", "HEAD"], { cwd: root }),
);
