-- Persistent storage for generated media bytes so that file/thumbnail
-- endpoints can serve from the database when the ephemeral deploy
-- filesystem is empty (e.g. after a redeploy).
CREATE TABLE IF NOT EXISTS "media_blobs" (
  "asset_id" varchar NOT NULL REFERENCES "media_assets"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "mime_type" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "content" bytea NOT NULL,
  "created_at" timestamp DEFAULT now(),
  PRIMARY KEY ("asset_id", "kind")
);
