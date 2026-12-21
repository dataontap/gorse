// Helper for scripts/check-oxio-line-sync.mjs: prints the effective polling
// interval (minutes) resolved from OXIO_LINE_SYNC_INTERVAL_MINUTES.
import { getSyncIntervalMinutes } from "../server/oxio-line-status-sync";
console.log(JSON.stringify(getSyncIntervalMinutes()));
process.exit(0);
