import { drainAutoReloadInbox } from "./auto-reload";
import { fixtureModeEnabled } from "./auto-reload-decision";
import { executeAutoReloadFixture, reconcileAutoReloadFixtures } from "./auto-reload-fixture";

let started = false;
/** Only processes durable fixture signals. There is no polling-based purchase. */
export function startAutoReloadWorker(): void {
  if (started || !fixtureModeEnabled()) return;
  started = true;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await reconcileAutoReloadFixtures();
      await drainAutoReloadInbox(executeAutoReloadFixture, 5);
    }
    catch { console.error("[auto-reload] fixture inbox processing unavailable"); }
    finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, 5_000);
  timer.unref();
}