# Owner Admin Walkthrough — Recording Guide (Task #161)

> For the five default scenarios and all manual refreshes, use [the isolated walkthrough recorder](../docs/walkthrough-recorder.md). The historical script below is separate; do not use it for the walkthrough console.

This document explains how to (re)record the silent ~60 second Owner-role
walkthrough of the OXIO admin portal that ships in the Media Library as the
asset titled **"Owner Admin Walkthrough"**.

## What it captures

A single, silent screen recording driven by Playwright Chromium at
1280×720 that visits, in order, with realistic per-page interactions
(scrolls, hovers over the primary controls):

1. `/login`
2. `/` (Home)
3. `/admin/service-templates`
4. `/admin/business-planning`
5. `/admin/brand-management`
6. `/admin/media-content`
7. `/activity-dashboard`

The pipeline writes:

- `uploads/media/<asset-id>/owner-admin-walkthrough.mp4` — H.264 MP4, no audio
- `uploads/media/<asset-id>/owner-admin-walkthrough-thumbnail.jpg` — frame at ~12s

…and inserts/replaces a single `media_assets` row with
`generation_params.seedKey = 'owner-walkthrough-v1'`, `is_published = true`,
`media_type = 'video'`.

## Prerequisites

1. **Dev server running on `http://localhost:5000`.** The recorder hits it
   directly; it does NOT spin up its own server.
2. **Dev test-login enabled.** The recorder authenticates by POSTing to
   `/api/dev/test-login`, which is a hard 404 unless BOTH of the following are
   true at request time:
   - `NODE_ENV` is anything other than `"production"`
   - `ENABLE_TEST_LOGIN=1`

   So start the dev server with both:

   ```bash
   ENABLE_TEST_LOGIN=1 npm run dev
   ```

3. **Seeded owner exists.** The recorder logs in as
   `demo-owner@oxio.local` by default. The dev test-login route will
   auto-create that user the first time it's used. You can override with
   `WALKTHROUGH_EMAIL=aakstinas@oxio.io` to use the production-style seeded
   owner instead (also allow-listed in `server/dev-test-login.ts`).
4. **Playwright + Chromium installed.** Run once after a fresh `npm install`:

   ```bash
   npx playwright install chromium
   ```

5. **FFmpeg available.** The script prefers the bundled `ffmpeg-static`
   binary, but falls back to the `ffmpeg` on `PATH`.

## Run it

With the dev server already running in another terminal:

```bash
npm run record:walkthrough
# or, equivalently:
npx tsx scripts/record-walkthrough.ts
```

The script will:

1. Verify the server is up and that `/api/dev/test-login` does not return 404.
2. Obtain a real `connect.sid` cookie via the dev test-login route.
3. Drive Chromium through the seven pages (~60 s of dwell time total).
4. Convert the resulting WebM → MP4 (`-an -c:v libx264 -pix_fmt yuv420p`).
5. Extract a poster frame at ~12 s.
6. Delete any existing `Owner Admin Walkthrough` row (matched by
   `generation_params.seedKey` or by title), INSERT a fresh `media_assets`
   row, and only then write the MP4 + thumbnail bytes (so the FK on
   `media_blobs` is satisfied and the bytes are persisted to BOTH disk
   and DB).
7. Verify the live endpoints (`/api/media/<id>`, `/file`, `/thumbnail`) all
   return 200 with the expected content type before exiting.

Verify in the running app:

- `GET /api/media` → the asset is listed with `mediaType: "video"`,
  `status: "ready"`, `isPublished: true`.
- `GET /api/media/<id>/file` → returns the MP4 (`video/mp4`).
- `GET /api/media/<id>/thumbnail` → returns the JPG.
- The Library page shows the video tile titled **Owner Admin Walkthrough**
  with the poster thumbnail.

## Tunables (env vars)

| Var                      | Default                       | Purpose                           |
| ------------------------ | ----------------------------- | --------------------------------- |
| `WALKTHROUGH_BASE_URL`   | `http://localhost:5000`       | Where the dev server is listening |
| `WALKTHROUGH_EMAIL`      | `demo-owner@oxio.local`       | Owner account to log in as        |

To change the page list, dwell times, or video resolution, edit the `STEPS`
array and the `VIDEO_WIDTH` / `VIDEO_HEIGHT` constants near the top of
`scripts/record-walkthrough.ts`.

## Safety: the dev test-login route MUST NOT ship to production

`server/dev-test-login.ts` registers `POST /api/dev/test-login`, which:

- Returns `404` unless `NODE_ENV !== "production"` AND `ENABLE_TEST_LOGIN === "1"`
  at the moment of the request (not just at process start).
- Only accepts the allow-listed seeded owner emails
  (`demo-owner@oxio.local`, `aakstinas@oxio.io`).
- Logs a startup warning when the env-var guard is active.

Production deployments must NEVER set `ENABLE_TEST_LOGIN=1`. Treat that env
var as a development-only flag.
