-- Durable storage for Owner-configured custom system logos (Custom/default theme).
CREATE TABLE IF NOT EXISTS system_branding_logos (
  slot text PRIMARY KEY CHECK (slot IN ('full_light', 'full_dark', 'icon_light', 'icon_dark')),
  mime_type text NOT NULL,
  original_filename text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes > 0),
  content bytea NOT NULL,
  sha256 text NOT NULL,
  updated_by varchar REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
