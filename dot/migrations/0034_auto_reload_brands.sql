-- Development schema only. Publish applies the managed production schema diff.
CREATE TABLE IF NOT EXISTS auto_reload_brand_settings (
 scope_id text PRIMARY KEY,
 local_brand_id varchar REFERENCES brands(id) ON DELETE RESTRICT,
 environment text NOT NULL DEFAULT 'production',
 enabled boolean NOT NULL DEFAULT true,
 version integer NOT NULL DEFAULT 1,
 carrier_brand_id text,
 trigger_id text,
 usage_trigger_id text,
 run_key uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 updated_at timestamptz NOT NULL DEFAULT now(),
 updated_by varchar REFERENCES users(id),
 CONSTRAINT auto_reload_brand_settings_environment_check CHECK(environment IN ('staging','production')),
 CONSTRAINT auto_reload_brand_settings_version_check CHECK(version>0)
);
ALTER TABLE auto_reload_live_runs DROP CONSTRAINT IF EXISTS auto_reload_live_runs_slot_check;
ALTER TABLE auto_reload_live_runs ADD CONSTRAINT auto_reload_live_runs_slot_check CHECK(slot>0);
