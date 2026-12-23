-- Append-only proposals, deliberately separate from published catalog snapshots.
CREATE TABLE IF NOT EXISTS dot_payg_validity_revisions (
  id bigserial PRIMARY KEY,
  binding text NOT NULL,
  source text NOT NULL,
  selection text NOT NULL CHECK (selection IN ('maximum','custom')),
  seconds integer NOT NULL CHECK (seconds > 0),
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
