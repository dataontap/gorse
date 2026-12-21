-- Task #811: PII-safe, append-only event facts for lifecycle/revenue reports.
ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS last_sim_type text;
ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS activation_observed_at timestamptz;
ALTER TABLE port_requests ADD COLUMN IF NOT EXISTS target_subscription_id integer REFERENCES user_subscriptions(id) ON DELETE SET NULL;
ALTER TABLE port_requests ADD COLUMN IF NOT EXISTS target_brand_id varchar REFERENCES brands(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS reporting_facts (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id varchar NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  brand_id varchar NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  source_system text NOT NULL,
  source_event_id text NOT NULL,
  source_entity_digest text,
  provenance text NOT NULL DEFAULT 'live' CHECK (provenance IN ('live','backfill','demo')),
  action text, category text, reason_code text, outcome text, feature text,
  sim_type text, device_type text, purchase_type text, activation_type text,
  disconnection_type text, feedback_type text, plan_code text,
  plan_name_snapshot text, charge_type text,
  amount_minor numeric(20,0), currency varchar(3), metric_value numeric(12,4),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reporting_facts_currency_chk CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  CONSTRAINT reporting_facts_money_chk CHECK (
    (amount_minor IS NULL AND currency IS NULL) OR
    (amount_minor IS NOT NULL AND currency IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS reporting_facts_source_event_uniq
  ON reporting_facts(organization_id, brand_id, source_system, source_event_id, event_type);
CREATE INDEX IF NOT EXISTS reporting_facts_report_window_idx
  ON reporting_facts(organization_id, brand_id, event_type, occurred_at);

-- Live/backfill facts remain auditable history. Corrections are new
-- compensating facts, never mutation or deletion of an old row. Demo facts
-- are lifecycle-owned fixtures and may be deleted by the unified demo clear.
CREATE OR REPLACE FUNCTION reject_reporting_fact_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (OLD.provenance = 'demo' OR OLD.event_type = 'coverage_started') THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE'
    AND current_setting('app.brandiq_demo_cleanup', true) = 'on'
    AND OLD.source_system IN (
      'orders','payments','user_subscriptions','subscription_events','device_history',
      'csat_responses','nps_responses','port_requests','oxio_lines'
    ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'reporting_facts is append-only; write a compensating fact';
END $$;
DROP TRIGGER IF EXISTS reporting_facts_append_only ON reporting_facts;
CREATE TRIGGER reporting_facts_append_only
  BEFORE UPDATE OR DELETE ON reporting_facts
  FOR EACH ROW EXECUTE FUNCTION reject_reporting_fact_mutation();

-- A marker records when each brand/report started producing trustworthy live
-- facts. It lets queries distinguish a covered zero from missing history.
INSERT INTO reporting_facts (
  organization_id, brand_id, event_type, occurred_at, source_system,
  source_event_id, provenance, category
)
SELECT
  b.organization_id, b.id, 'coverage_started', CURRENT_TIMESTAMP,
  'brandiq-reporting-v1', report.coverage_key, 'live', report.coverage_key
FROM brands b
CROSS JOIN (VALUES
  ('feature_change:subscriber-preference-v1'), ('device_line_pair'), ('sim_swap'), ('imei_change:verified-hardware-v2'),
  ('purchase'), ('renewal'), ('disconnection:service-cancellation-v3'), ('customer_feedback'),
  ('activation:pending-attribution-v2'), ('revenue')
) AS report(coverage_key)
WHERE b.organization_id IS NOT NULL
ON CONFLICT DO NOTHING;