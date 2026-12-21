#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const suites = readdirSync("tests")
  .filter((name) => /^catalog-fulfillment.*\.test\.ts$/.test(name))
  .sort()
  .map((name) => `tests/${name}`);

const result = spawnSync(
  process.execPath,
  [
    "--import", "tsx", "--test", "--test-force-exit", "--test-concurrency=1",
    ...suites,
  ],
  { stdio: "inherit" },
);

process.exit(result.status ?? 1);