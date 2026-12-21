import fs from "node:fs/promises";
import path from "node:path";
import { STARTER_SCENARIOS } from "../shared/walkthrough-starters";
import { snapshot } from "./walkthrough-contract";
import { transaction } from "./walkthrough-jobs";
import { verifyMedia, storeMedia, sha } from "./walkthrough-media";

/** Private, reviewed, release inputs. Never pass a caller-supplied directory or URL. */
export async function installWalkthroughDefaults() {
  let added = 0;
  for (const starter of STARTER_SCENARIOS) {
    const spec = snapshot(starter);
    const installed = await transaction(async (db) => {
      const sr = await db.query(
        `SELECT id,slug,role,steps FROM walkthrough_scenarios WHERE slug=$1 FOR UPDATE`,
        [starter.slug],
      );
      const row = sr.rows[0];
      if (!row) throw new Error(`Missing scenario ${starter.slug}`);
      if (
        (
          await db.query(
            `SELECT 1 FROM walkthrough_runs WHERE scenario_id=$1 AND status='ready' AND video_asset_id IS NOT NULL LIMIT 1`,
            [row.id],
          )
        ).rowCount
      )
        return false;
      // Existing scenarios are editable. Do not attach a default to an unrelated definition.
      if (JSON.stringify(snapshot(row)) !== JSON.stringify(spec)) return false;
      const dir = path.resolve("server-assets/walkthroughs", starter.slug);
      const manifest = JSON.parse(
        await fs.readFile(path.join(dir, "manifest.json"), "utf8"),
      );
      const names = [
        "video.mp4",
        "poster.jpg",
        ...spec.steps.map((_, i) => `step-${i + 1}.png`),
      ];
      if (
        JSON.stringify(snapshot(manifest.scenario)) !== JSON.stringify(spec) ||
        !/^[a-f0-9]{40}$/.test(manifest.revision) ||
        manifest.files?.length !== names.length ||
        !Number.isFinite(Date.parse(manifest.generatedAt))
      )
        throw new Error(`Invalid starter manifest: ${starter.slug}`);
      const bytes = await Promise.all(
        names.map(async (name, i) => {
          const data = await fs.readFile(path.join(dir, name)),
            f = manifest.files[i];
          if (
            f.name !== name ||
            f.sha256 !== sha(data) ||
            f.bytes !== data.length
          )
            throw new Error(
              `Starter integrity check failed: ${starter.slug}/${name}`,
            );
          return data;
        }),
      );
      const media = {
        video: bytes[0],
        poster: bytes[1],
        shots: bytes.slice(2),
      };
      const duration = await verifyMedia(media, spec.steps.length);
      // Install beneath any existing attempt; a missing default must not mask an active/failed request.
      const run = (
        await db.query(
          `INSERT INTO walkthrough_runs(scenario_id,version,status,scenario_snapshot,routes,created_at,request_key) SELECT $1::varchar,coalesce(min(version)-1,1),'ready',$2,$3,$4::timestamptz AT TIME ZONE 'UTC','starter' FROM walkthrough_runs WHERE scenario_id=$1::varchar RETURNING *`,
          [
            row.id,
            spec,
            JSON.stringify(spec.steps.map((s) => s.path)),
            manifest.generatedAt,
          ],
        )
      ).rows[0];
      await storeMedia(
        db,
        run,
        spec,
        media,
        duration,
        manifest.revision,
        manifest.generatedAt,
      );
      return true;
    });
    if (installed) added++;
  }
  return added;
}
