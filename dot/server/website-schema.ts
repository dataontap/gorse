import { applicationPool } from "@shared/db";

export const WEBSITE_DDL = `
CREATE TABLE IF NOT EXISTS website_pages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 source_kind text NOT NULL CHECK (source_kind IN ('manual','cms','help')),
 source_id text,
 draft jsonb NOT NULL,
 draft_git jsonb,
 version integer NOT NULL DEFAULT 1,
 live_revision integer,
 live_slug text UNIQUE,
 created_by text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(source_kind,source_id)
);
ALTER TABLE website_pages ADD COLUMN IF NOT EXISTS builtin_key text;
CREATE UNIQUE INDEX IF NOT EXISTS website_pages_builtin_key_unique ON website_pages(builtin_key) WHERE builtin_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS website_revisions (
 page_id uuid NOT NULL REFERENCES website_pages(id) ON DELETE CASCADE,
 revision integer NOT NULL,
 slug text NOT NULL,
 payload jsonb NOT NULL,
 published_at timestamptz NOT NULL DEFAULT now(),
 approved_by text NOT NULL,
 PRIMARY KEY(page_id,revision)
);
CREATE TABLE IF NOT EXISTS website_asset_revisions (
 page_id uuid NOT NULL,
 revision integer NOT NULL,
 asset_id varchar NOT NULL,
 kind text NOT NULL CHECK(kind IN ('file','thumbnail')),
 mime_type text NOT NULL,
 content bytea NOT NULL,
 expires_at timestamptz NOT NULL,
 PRIMARY KEY(page_id,revision,asset_id,kind),
 FOREIGN KEY(page_id,revision) REFERENCES website_revisions(page_id,revision) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS website_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 page_id uuid NOT NULL REFERENCES website_pages(id) ON DELETE CASCADE,
 action text NOT NULL,
 actor_id text NOT NULL,
 version integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
`;

let ready: Promise<void> | undefined;
let cleanupTimer: ReturnType<typeof setInterval> | undefined;
export function ensureWebsiteSchema() {
  // Feature-local idempotent schema, not the paused global startup migrations.
  return ready ||= applicationPool.query(WEBSITE_DDL).then(async () => {
    await applicationPool.query("DELETE FROM website_asset_revisions WHERE expires_at<=now()");
    if (!cleanupTimer) {
      cleanupTimer = setInterval(() => {
        applicationPool.query("DELETE FROM website_asset_revisions WHERE expires_at<=now()")
          .catch(() => console.error("[website] Expired asset cleanup failed"));
      }, 60 * 60 * 1000);
      cleanupTimer.unref();
    }
  }).catch(err => {
    ready = undefined;
    throw err;
  });
}
