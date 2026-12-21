// Explicit installer for environments where startup seeding is paused. No browser or AI imports.
import { sessionPool } from "@shared/db";
import { installWalkthroughDefaults } from "../server/walkthrough-defaults";
import { seedWalkthroughScenarios } from "../server/walkthrough-scenarios";
import { readFile } from "node:fs/promises";
try {
  await sessionPool.query(
    await readFile("migrations/0036_walkthrough_recorder.sql", "utf8"),
  );
  await seedWalkthroughScenarios();
  console.log(
    "Added walkthrough recordings:",
    await installWalkthroughDefaults(),
  );
} finally {
  await sessionPool.end();
}
