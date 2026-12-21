-- Task #207: Let staff attach files and screenshots to investigations.
--
-- Adds an attachments table linked to investigations and (optionally) to a
-- specific activity entry, plus a sidecar bytea blob table so attachment
-- bytes survive ephemeral-filesystem deploys (mirrors the durability
-- pattern used by media_blobs for media_assets).

CREATE TABLE IF NOT EXISTS "investigation_attachments" (
  "id" varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  "investigation_id" varchar NOT NULL REFERENCES "investigations"("id") ON DELETE CASCADE,
  "activity_id" varchar REFERENCES "investigation_activity"("id") ON DELETE SET NULL,
  "filename" text NOT NULL,
  "original_name" text NOT NULL,
  "mime_type" text NOT NULL,
  "size" integer NOT NULL,
  "url" text NOT NULL,
  "description" text,
  "uploaded_by_user_id" varchar REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "idx_investigation_attachments_inv"
  ON "investigation_attachments" ("investigation_id");

CREATE INDEX IF NOT EXISTS "idx_investigation_attachments_act"
  ON "investigation_attachments" ("activity_id");

CREATE TABLE IF NOT EXISTS "investigation_attachment_blobs" (
  "attachment_id" varchar PRIMARY KEY
    REFERENCES "investigation_attachments"("id") ON DELETE CASCADE,
  "mime_type" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "content" bytea NOT NULL,
  "created_at" timestamp DEFAULT now()
);
