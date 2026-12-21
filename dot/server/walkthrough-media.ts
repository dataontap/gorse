import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import type { PoolClient } from "pg";
import type { checkedScenario } from "./walkthrough-contract";
export const sha = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
export type MediaSet = { video: Buffer; poster: Buffer; shots: Buffer[] };
const require = createRequire(import.meta.url);
async function probe(bytes: Buffer, format: string) {
  return await new Promise<any>((resolve, reject) => {
    const p = spawn(
      require("ffprobe-static").path,
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "pipe",
        "-f",
        format,
        "-i",
        "pipe:0",
        "-show_streams",
        "-show_format",
        "-of",
        "json",
      ],
      { stdio: ["pipe", "pipe", "ignore"], timeout: 12000 },
    );
    let out = "";
    p.stdout.on("data", (b) => {
      out += b;
      if (out.length > 32000) p.kill();
    });
    p.stdin.on("error", () => {});
    p.on("error", reject);
    p.on("close", (code) => {
      try {
        if (code !== 0) throw new Error();
        resolve(JSON.parse(out));
      } catch {
        reject(new Error("Invalid walkthrough media"));
      }
    });
    p.stdin.end(bytes);
  });
}
async function decode(bytes: Buffer, format: string) {
  await new Promise<void>((resolve, reject) => {
    const p = spawn(
      require("ffmpeg-static"),
      [
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-threads",
        "2",
        "-protocol_whitelist",
        "pipe",
        "-f",
        format,
        "-i",
        "pipe:0",
        "-map",
        "0:v:0",
        "-f",
        "null",
        "-",
      ],
      { stdio: ["pipe", "ignore", "ignore"], timeout: 30000 },
    );
    p.on("error", reject);
    p.stdin.on("error", () => {});
    p.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error("Media failed decoding")),
    );
    p.stdin.end(bytes);
  });
}
export async function verifyMedia(media: MediaSet, steps: number) {
  if (
    media.shots.length !== steps ||
    media.video.length > 24 * 1024 * 1024 ||
    media.video.subarray(4, 8).toString() !== "ftyp" ||
    media.poster.readUInt16BE(0) !== 0xffd8
  )
    throw new Error("Incomplete or invalid recording");
  const entries: [[Buffer, string, string], ...[Buffer, string, string][]] = [
    [media.video, "mov", "h264"],
    [media.poster, "mjpeg", "mjpeg"],
    ...media.shots.map(
      (b) => [b, "png_pipe", "png"] as [Buffer, string, string],
    ),
  ];
  let duration = 0;
  for (const [bytes, format, codec] of entries) {
    if (!bytes.length || (format !== "mov" && bytes.length > 3 * 1024 * 1024))
      throw new Error("Invalid recording size");
    const info = await probe(bytes, format);
    const s = info.streams?.[0];
    if (
      info.streams?.length !== 1 ||
      s.codec_name !== codec ||
      s.width !== 1280 ||
      s.height !== 720
    )
      throw new Error("Unexpected recording format or dimensions");
    if (format === "png_pipe" && bytes.subarray(-8, -4).toString() !== "IEND")
      throw new Error("Truncated screenshot");
    if (format === "mjpeg" && bytes.readUInt16BE(bytes.length - 2) !== 0xffd9)
      throw new Error("Truncated poster");
    await decode(bytes, format);
    if (format === "mov") {
      duration = Number(info.format?.duration);
      if (!(duration > 0 && duration < 900))
        throw new Error("Invalid recording duration");
    }
  }
  return Math.ceil(duration);
}
// Transactional blob store is the durable backing of /api/media. Disk is only a read cache.
export async function storeMedia(
  db: PoolClient,
  run: any,
  spec: ReturnType<typeof checkedScenario>,
  m: MediaSet,
  duration: number,
  revision: string,
  generatedAt: string,
) {
  const ids: string[] = [],
    cms: string[] = [];
  const uploader =
    run.requested_by_user_id ??
    (
      await db.query(
        "SELECT id FROM users WHERE role='owner' AND enabled LIMIT 1",
      )
    ).rows[0]?.id;
  for (const [index, bytes] of [m.video, ...m.shots].entries()) {
    const id = randomUUID(),
      video = index === 0,
      type = video ? "video" : "image",
      mime = video ? "video/mp4" : "image/png",
      title = `${spec.slug} · ${video ? "Walkthrough" : spec.steps[index - 1].label} (v${run.version})`;
    const meta = {
      walkthrough: true,
      adminOnly: true,
      kind: video ? "walkthrough-video" : "walkthrough-screenshot",
      scenarioId: run.scenario_id,
      scenarioSlug: spec.slug,
      role: spec.role,
      routes: spec.steps.map((s) => s.path),
      capturedAt: generatedAt,
      appVersion: revision,
      runId: run.id,
      version: run.version,
      sha256: sha(bytes),
      ...(video ? { posterSha256: sha(m.poster) } : { stepIndex: index - 1 }),
    };
    await db.query(
      `INSERT INTO media_assets(id,title,prompt,media_type,provider,status,storage_key,thumbnail_key,mime_type,size_bytes,duration_seconds,generation_params,is_published,published_at,created_by_user_id) VALUES($1,$2,$2,$3,'walkthrough-capture-engine','ready',$4,$5,$6,$7,$8,$9,true,now(),$10)`,
      [
        id,
        title,
        type,
        `media/${id}/${video ? "video.mp4" : "step.png"}`,
        video ? `media/${id}/thumbnail.jpg` : null,
        mime,
        bytes.length,
        video ? duration : null,
        meta,
        run.requested_by_user_id,
      ],
    );
    await db.query(
      `INSERT INTO media_blobs(asset_id,kind,mime_type,size_bytes,content) VALUES($1,'file',$2,$3,$4)`,
      [id, mime, bytes.length, bytes],
    );
    if (video)
      await db.query(
        `INSERT INTO media_blobs(asset_id,kind,mime_type,size_bytes,content) VALUES($1,'thumbnail','image/jpeg',$2,$3)`,
        [id, m.poster.length, m.poster],
      );
    if (uploader) {
      const cr = await db.query(
        `INSERT INTO cms_assets(name,type,mime_type,file_size,gcp_storage_uri,status,uploaded_by) VALUES($1,$2,$3,$4,$5,'approved',$6) RETURNING id`,
        [title, type, mime, bytes.length, `media://${id}`, uploader],
      );
      cms.push(cr.rows[0].id);
    }
    ids.push(id);
  }
  await db.query(
    `UPDATE walkthrough_runs SET superseded=true WHERE scenario_id=$1 AND status='ready' AND id<>$2`,
    [run.scenario_id, run.id],
  );
  await db.query(
    `UPDATE walkthrough_runs SET status='ready',video_asset_id=$2,screenshot_asset_ids=$3,cms_asset_ids=$4,app_version=$5,finished_at=$6::timestamptz AT TIME ZONE 'UTC',lease_until=NULL WHERE id=$1`,
    [
      run.id,
      ids[0],
      JSON.stringify(ids.slice(1)),
      JSON.stringify(cms),
      revision,
      generatedAt,
    ],
  );
}
