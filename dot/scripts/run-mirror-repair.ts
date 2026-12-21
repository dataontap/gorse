/**
 * Test runner for the periodic sync's user-mirror repair helper. Invoked by
 * scripts/check-oxio-line-sync.mjs so the check exercises the SAME code the
 * periodic sync calls (not a re-implementation of the SQL).
 *
 * Usage: npx tsx scripts/run-mirror-repair.ts <userId> <lineRowId>
 * Prints: {"repaired": true|false}
 */
import { repairUserMirrorFromCanonical } from "../server/oxio-line-refresh";

const [userId, rowId] = process.argv.slice(2);
if (!userId || !rowId) {
  console.error("usage: run-mirror-repair.ts <userId> <lineRowId>");
  process.exit(2);
}
repairUserMirrorFromCanonical(userId, rowId)
  .then((repaired) => {
    console.log(JSON.stringify({ repaired }));
    process.exit(0);
  })
  .catch((err) => {
    console.error(String(err));
    process.exit(1);
  });
