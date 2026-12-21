#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const result = spawnSync(
  process.execPath,
  ["--import", "tsx", "--test", "--test-force-exit", "tests/boss-foundation.test.ts"],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);