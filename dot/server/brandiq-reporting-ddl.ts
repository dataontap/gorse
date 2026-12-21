/**
 * Transactional BrandIQ fact capture.
 *
 * Application writers may call shared TypeScript capture helpers for
 * readability and immediate diagnostics. These database triggers are the
 * durability boundary: the canonical row and its aggregate, PII-safe fact are
 * committed together, and the unique source identity makes the app-level
 * delivery a harmless no-op.
 */
export const BRANDIQ_CANONICAL_CAPTURE_DDL = String.raw`
ALTER TABLE port_requests ADD COLUMN IF NOT EXISTS target_subscription_id integer REFERENCES user_subscriptions(id) ON DELETE SET NULL;
ALTER TABLE port_requests ADD COLUMN IF NOT EXISTS target_brand_id varchar REFERENCES brands(id) ON DELETE SET NULL;
ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS activation_observed_at timestamptz;

CREATE OR REPLACE FUNCTION is_brandiq_demo_user(candidate_user_id varchar) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE((
    SELECT lower(email) LIKE '%@wnoc-demo.example'
    FROM users
    WHERE id = candidate_user_id
  ), false)
$$;

CREATE OR REPLACE FUNCTION stamp_brandiq_line_activation_observed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.activation_observed_at IS NULL
    AND upper(COALESCE(NEW.status,'')) IN ('ACTIVE','ACTIVATED') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.activation_observed_at := COALESCE(NEW.updated_at, NEW.created_at, CURRENT_TIMESTAMP);
    ELSIF upper(COALESCE(OLD.status,'')) IN
      ('INITIATING','PENDING','PENDING_ACTIVATION','CREATED','PROVISIONING') THEN
      NEW.activation_observed_at := COALESCE(NEW.updated_at, NEW.created_at, CURRENT_TIMESTAMP);
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION emit_brandiq_fact_from_canonical() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  occurred timestamptz;
  kind text;
  charge text;
  provenance_value text;
  scope_subscription integer;
  should_emit boolean;
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    occurred := CURRENT_TIMESTAMP;
    IF (OLD.connectivity_prefs->>'roamingEnabled') IS DISTINCT FROM (NEW.connectivity_prefs->>'roamingEnabled')
      AND (NEW.connectivity_prefs->>'roamingEnabled') IN ('true','false') THEN
      provenance_value := CASE WHEN is_brandiq_demo_user(NEW.id) THEN 'demo' ELSE 'live' END;
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, action, feature, plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'feature_change', occurred, 'users',
             NEW.id || ':roaming_enabled:' || floor(extract(epoch FROM occurred) * 1000)::bigint,
             provenance_value,
             CASE WHEN (NEW.connectivity_prefs->>'roamingEnabled')::boolean THEN 'added' ELSE 'removed' END,
             'roaming_enabled', p.plan_identifier, p.name
      FROM user_subscriptions s
      JOIN plans p ON p.id = s.plan_id
      JOIN brands b ON b.id = p.brand_id
      WHERE s.id = (
        SELECT candidate.id
        FROM user_subscriptions candidate
        WHERE candidate.user_id = NEW.id
        ORDER BY CASE WHEN candidate.status = 'active' THEN 0 ELSE 1 END,
                 candidate.updated_at DESC NULLS LAST,
                 candidate.id DESC
        LIMIT 1
      )
        AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;

  ELSIF TG_TABLE_NAME = 'device_history' THEN
    provenance_value := CASE WHEN is_brandiq_demo_user(NEW.user_id) THEN 'demo' ELSE 'live' END;
    occurred := COALESCE(NEW.updated_at, NEW.first_seen_at, CURRENT_TIMESTAMP);
    scope_subscription := COALESCE(NEW.subscription_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.subscription_id ELSE NULL END);
    IF scope_subscription IS NOT NULL AND (
      TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD.subscription_id IS DISTINCT FROM NEW.subscription_id)
    ) THEN
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, action, device_type, plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'device_line_pair',
             CASE WHEN TG_OP = 'INSERT' THEN COALESCE(NEW.first_seen_at, occurred) ELSE occurred END,
             'device_history',
             NEW.id || ':device_line_pair:' || floor(extract(epoch FROM
               CASE WHEN TG_OP = 'INSERT' THEN COALESCE(NEW.first_seen_at, occurred) ELSE occurred END
             ) * 1000)::bigint,
              provenance_value,
             CASE WHEN TG_OP = 'INSERT' OR OLD.subscription_id IS NULL THEN 'paired'
                  WHEN NEW.subscription_id IS NULL THEN 'unpaired' ELSE 'changed' END,
             COALESCE(NEW.device_type, 'other'), p.plan_identifier, p.name
      FROM user_subscriptions s
      JOIN plans p ON p.id = s.plan_id
      JOIN brands b ON b.id = p.brand_id
      WHERE s.id = scope_subscription AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;
    IF TG_OP = 'UPDATE'
      AND OLD.imei IS DISTINCT FROM NEW.imei
      AND NEW.subscription_id IS NOT NULL
      AND NOT (COALESCE(NEW.metadata, '{}'::jsonb) ? 'userAgent')
      AND COALESCE(NEW.metadata->>'identitySource', '') <> 'browser_fingerprint' THEN
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, action, device_type, plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'imei_change', occurred, 'device_history',
             NEW.id || ':imei_change:' || floor(extract(epoch FROM occurred) * 1000)::bigint,
              provenance_value, 'changed', COALESCE(NEW.device_type, 'other'), p.plan_identifier, p.name
      FROM user_subscriptions s
      JOIN plans p ON p.id = s.plan_id
      JOIN brands b ON b.id = p.brand_id
      WHERE s.id = NEW.subscription_id AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;

  ELSIF TG_TABLE_NAME = 'orders' THEN
    provenance_value := CASE WHEN is_brandiq_demo_user(NEW.user_id) THEN 'demo' ELSE 'live' END;
    IF NEW.status = 'completed'
      AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status)
      AND NEW.completed_at IS NOT NULL THEN
    kind := CASE
      WHEN NEW.order_type ~* 'topup' THEN 'top_up'
      WHEN NEW.order_type ~* 'renew' THEN 'renewal'
      WHEN NEW.order_type ~* 'add.?on|feature' THEN 'add_on'
      WHEN NEW.order_type ~* 'subscription_created|plan_purchase|plan_order' THEN 'plan'
      WHEN NEW.order_type ~* '^(esim|physical)$' THEN 'other'
      ELSE NULL END;
    IF kind IS NOT NULL AND NEW.plan_id IS NOT NULL THEN
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, action, purchase_type, plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'purchase', NEW.completed_at, 'orders',
              NEW.id::text, provenance_value,
              CASE WHEN COALESCE(NEW.payment_mode, 'live') = 'test'
                THEN 'simulated_test_purchase' ELSE NULL END,
              kind, p.plan_identifier, p.name
      FROM plans p JOIN brands b ON b.id = p.brand_id
      WHERE p.id = NEW.plan_id AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
      IF kind = 'renewal' THEN
        INSERT INTO reporting_facts (
          organization_id, brand_id, event_type, occurred_at, source_system,
          source_event_id, provenance, outcome, plan_code, plan_name_snapshot
        )
        SELECT b.organization_id, b.id, 'renewal', NEW.completed_at, 'orders',
                NEW.id::text, provenance_value, 'succeeded', p.plan_identifier, p.name
        FROM plans p JOIN brands b ON b.id = p.brand_id
        WHERE p.id = NEW.plan_id AND b.organization_id IS NOT NULL
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
    END IF;

  ELSIF TG_TABLE_NAME = 'payments' THEN
    provenance_value := CASE WHEN is_brandiq_demo_user(NEW.user_id) THEN 'demo' ELSE 'live' END;
    IF NEW.subscription_id IS NOT NULL
      AND COALESCE(NEW.payment_mode, 'live') = 'live'
      AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    charge := concat_ws(' ', NEW.metadata->>'chargeType', NEW.metadata->>'purchaseType', NEW.metadata->>'orderType');
    charge := CASE WHEN charge ~* 'top.?up' THEN 'top_up'
                   WHEN charge ~* 'add.?on|feature' THEN 'add_on'
                   WHEN charge ~* 'renew' THEN 'renewal'
                   WHEN charge ~* 'subscription|plan' OR charge = '' THEN 'plan'
                   ELSE 'other' END;
    occurred := CASE WHEN NEW.status = 'completed' THEN NEW.paid_at ELSE NEW.created_at END;
    IF charge = 'renewal' AND NEW.status IN ('completed','failed','declined','cancelled') AND occurred IS NOT NULL THEN
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, outcome, reason_code, plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'renewal', occurred, 'payments',
              NEW.id || ':renewal', provenance_value,
             CASE WHEN NEW.status = 'completed' THEN 'succeeded' ELSE 'failed' END,
             CASE WHEN NEW.status = 'completed' THEN NULL ELSE NEW.status END,
             p.plan_identifier, p.name
      FROM user_subscriptions s JOIN plans p ON p.id = s.plan_id JOIN brands b ON b.id = p.brand_id
      WHERE s.id = NEW.subscription_id AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;
    IF NEW.status = 'completed' AND NEW.paid_at IS NOT NULL
      AND COALESCE(NEW.settlement_status, 'settled') = 'settled'
      AND upper(NEW.currency) ~ '^[A-Z]{3}$' THEN
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, charge_type, amount_minor, currency,
        plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'revenue', NEW.paid_at, 'payments',
              NEW.id::text, provenance_value, charge, round(NEW.amount * 100), upper(NEW.currency),
             p.plan_identifier, p.name
      FROM user_subscriptions s JOIN plans p ON p.id = s.plan_id JOIN brands b ON b.id = p.brand_id
      WHERE s.id = NEW.subscription_id AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;
    END IF;

  ELSIF TG_TABLE_NAME = 'user_subscriptions' THEN
    provenance_value := CASE WHEN is_brandiq_demo_user(NEW.user_id) THEN 'demo' ELSE 'live' END;
    IF lower(COALESCE(NEW.status,'')) = 'cancelled'
      AND lower(COALESCE(OLD.status,'')) IS DISTINCT FROM 'cancelled'
      AND lower(COALESCE(OLD.status,'')) IN ('active','suspended','grace_period')
      AND COALESCE(NEW.metadata->>'topUp', 'false') <> 'true'
      AND NEW.metadata->>'reservationToken' IS NULL THEN
      occurred := COALESCE(NEW.cancelled_at, NEW.updated_at, CURRENT_TIMESTAMP);
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, disconnection_type, reason_code, outcome,
        plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'disconnection', occurred,
             'user_subscriptions', NEW.id || ':cancelled', provenance_value,
             'cancellation', 'status_changed', 'completed',
             p.plan_identifier, p.name
      FROM plans p
      JOIN brands b ON b.id = p.brand_id
      WHERE p.id = NEW.plan_id AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;

  ELSIF TG_TABLE_NAME = 'subscription_events' THEN
    provenance_value := CASE WHEN is_brandiq_demo_user(NEW.user_id) THEN 'demo' ELSE 'live' END;
    IF NEW.to_state = 'cancelled'
      AND lower(COALESCE(NEW.from_state,'')) IN ('active','suspended','grace_period') THEN
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, disconnection_type, reason_code, plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'disconnection', COALESCE(s.cancelled_at, NEW.created_at, CURRENT_TIMESTAMP),
              'user_subscriptions', NEW.subscription_id || ':cancelled', provenance_value,
             'cancellation', left(NEW.event_type, 80), p.plan_identifier, p.name
      FROM user_subscriptions s JOIN plans p ON p.id = s.plan_id JOIN brands b ON b.id = p.brand_id
      WHERE s.id = NEW.subscription_id
        AND COALESCE(s.metadata->>'topUp', 'false') <> 'true'
        AND s.metadata->>'reservationToken' IS NULL
        AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;

  ELSIF TG_TABLE_NAME IN ('csat_responses','nps_responses') THEN
    provenance_value := CASE WHEN is_brandiq_demo_user(NEW.respondent_id) THEN 'demo' ELSE 'live' END;
    IF NEW.brand_id IS NOT NULL THEN
      INSERT INTO reporting_facts (
      organization_id, brand_id, event_type, occurred_at, source_system,
      source_event_id, provenance, feedback_type, metric_value, outcome
    )
    SELECT b.organization_id, b.id, 'customer_feedback', COALESCE(NEW.created_at, CURRENT_TIMESTAMP),
           TG_TABLE_NAME, NEW.id::text, provenance_value,
           CASE WHEN TG_TABLE_NAME = 'csat_responses' THEN 'csat' ELSE 'nps' END,
           NEW.score, 'submitted'
    FROM brands b WHERE b.id = NEW.brand_id AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;

  ELSIF TG_TABLE_NAME = 'port_requests' THEN
    SELECT CASE WHEN is_brandiq_demo_user(s.user_id) THEN 'demo' ELSE 'live' END
      INTO provenance_value
    FROM user_subscriptions s
    WHERE s.id = NEW.target_subscription_id;
    IF NEW.status IN ('completed','error','cancelled')
      AND NEW.direction IN ('inbound','outbound')
      AND NEW.target_subscription_id IS NOT NULL
      AND NEW.target_brand_id IS NOT NULL
      AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    occurred := COALESCE(NEW.updated_at, CURRENT_TIMESTAMP);
    INSERT INTO reporting_facts (
      organization_id, brand_id, event_type, occurred_at, source_system,
      source_event_id, provenance, activation_type, disconnection_type,
      category, outcome, reason_code, plan_code, plan_name_snapshot
    )
    SELECT b.organization_id, b.id,
           CASE WHEN NEW.status = 'completed' AND NEW.direction = 'inbound' THEN 'activation'
                WHEN NEW.status = 'completed' THEN 'disconnection' ELSE 'port_request' END,
            occurred, 'port_requests', NEW.id || ':' || NEW.status, provenance_value,
           CASE WHEN NEW.status = 'completed' AND NEW.direction = 'inbound' THEN 'port_in' ELSE NULL END,
           CASE WHEN NEW.status = 'completed' AND NEW.direction = 'outbound' THEN 'port_out' ELSE NULL END,
           CASE WHEN NEW.status <> 'completed' THEN NEW.direction ELSE NULL END,
           CASE WHEN NEW.status <> 'completed' THEN NEW.status ELSE NULL END,
           CASE WHEN NEW.status <> 'completed' THEN NEW.status ELSE NULL END,
            p.plan_identifier, p.name
    FROM user_subscriptions s JOIN plans p ON p.id = s.plan_id JOIN brands b ON b.id = p.brand_id
    WHERE s.id = NEW.target_subscription_id
      AND b.id = NEW.target_brand_id
      AND b.organization_id IS NOT NULL
    ON CONFLICT DO NOTHING;
    END IF;

  ELSIF TG_TABLE_NAME = 'oxio_lines' THEN
    provenance_value := CASE WHEN is_brandiq_demo_user(NEW.user_id) THEN 'demo' ELSE 'live' END;
    occurred := COALESCE(NEW.updated_at, NEW.created_at, CURRENT_TIMESTAMP);
    IF TG_OP = 'UPDATE' AND OLD.iccid IS DISTINCT FROM NEW.iccid
      AND NEW.subscription_id IS NOT NULL AND NEW.last_sim_type IN ('eSIM','pSIM') THEN
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, sim_type, outcome, plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'sim_swap', occurred, 'oxio_lines',
             NEW.id || ':sim_swap:' || floor(extract(epoch FROM occurred) * 1000)::bigint,
             provenance_value, NEW.last_sim_type, 'completed', p.plan_identifier, p.name
      FROM user_subscriptions s JOIN plans p ON p.id = s.plan_id JOIN brands b ON b.id = p.brand_id
      WHERE s.id = NEW.subscription_id AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;
    IF TG_OP = 'UPDATE'
      AND upper(COALESCE(NEW.status,'')) = 'DEACTIVATED'
      AND upper(COALESCE(OLD.status,'')) <> 'DEACTIVATED'
      AND NEW.subscription_id IS NOT NULL THEN
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, disconnection_type, outcome, plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'disconnection', occurred, 'oxio_lines',
             NEW.id || ':deactivation:' || floor(extract(epoch FROM occurred) * 1000)::bigint,
             provenance_value, 'deactivation', 'completed', p.plan_identifier, p.name
      FROM user_subscriptions s JOIN plans p ON p.id = s.plan_id JOIN brands b ON b.id = p.brand_id
      WHERE s.id = NEW.subscription_id AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;
    should_emit := false;
    IF NEW.subscription_id IS NOT NULL THEN
      IF TG_OP = 'INSERT'
        AND upper(COALESCE(NEW.status,'')) IN ('ACTIVE','ACTIVATED')
        AND NEW.activation_observed_at IS NOT NULL THEN
        should_emit := true;
      ELSIF TG_OP = 'UPDATE' THEN
        IF upper(COALESCE(NEW.status,'')) IN ('ACTIVE','ACTIVATED')
          AND upper(COALESCE(OLD.status,'')) NOT IN ('ACTIVE','ACTIVATED')
          AND NEW.activation_observed_at IS NOT NULL THEN
          should_emit := true;
        ELSIF OLD.subscription_id IS NULL
          AND NEW.subscription_id IS NOT NULL
          AND NEW.activation_observed_at IS NOT NULL THEN
          should_emit := true;
        END IF;
      END IF;
    END IF;
    IF should_emit THEN
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, activation_type, outcome, plan_code, plan_name_snapshot
      )
      SELECT b.organization_id, b.id, 'activation', NEW.activation_observed_at,
             'oxio_lines', NEW.line_id || ':activation', provenance_value, 'new_number', 'completed',
             p.plan_identifier, p.name
      FROM user_subscriptions s JOIN plans p ON p.id = s.plan_id JOIN brands b ON b.id = p.brand_id
      WHERE s.id = NEW.subscription_id AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;
    IF TG_OP = 'UPDATE'
      AND OLD.subscription_id IS NULL
      AND NEW.subscription_id IS NOT NULL
      AND NEW.activation_observed_at IS NULL
      AND upper(COALESCE(NEW.status,'')) IN ('ACTIVE','ACTIVATED','PAUSED','SUSPENDED','DEACTIVATED') THEN
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, category, reason_code
      )
      SELECT b.organization_id, b.id, 'coverage_gap', CURRENT_TIMESTAMP,
             'oxio_lines', NEW.id || ':activation-attribution-gap', provenance_value,
             'activation:pending-attribution-v2', 'missing_activation_observed_at'
      FROM user_subscriptions s JOIN plans p ON p.id = s.plan_id JOIN brands b ON b.id = p.brand_id
      WHERE s.id = NEW.subscription_id AND b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS brandiq_facts_plans ON plans;
DROP TRIGGER IF EXISTS brandiq_facts_users ON users;
CREATE TRIGGER brandiq_facts_users AFTER UPDATE OF connectivity_prefs ON users
  FOR EACH ROW EXECUTE FUNCTION emit_brandiq_fact_from_canonical();
DROP TRIGGER IF EXISTS brandiq_facts_devices ON device_history;
CREATE TRIGGER brandiq_facts_devices AFTER INSERT OR UPDATE ON device_history
  FOR EACH ROW EXECUTE FUNCTION emit_brandiq_fact_from_canonical();
DROP TRIGGER IF EXISTS brandiq_facts_orders ON orders;
CREATE TRIGGER brandiq_facts_orders AFTER INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION emit_brandiq_fact_from_canonical();
DROP TRIGGER IF EXISTS brandiq_facts_payments ON payments;
CREATE TRIGGER brandiq_facts_payments AFTER INSERT OR UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION emit_brandiq_fact_from_canonical();
DROP TRIGGER IF EXISTS brandiq_facts_user_subscriptions ON user_subscriptions;
CREATE TRIGGER brandiq_facts_user_subscriptions AFTER UPDATE OF status, cancelled_at ON user_subscriptions
  FOR EACH ROW EXECUTE FUNCTION emit_brandiq_fact_from_canonical();
DROP TRIGGER IF EXISTS brandiq_facts_subscription_events ON subscription_events;
CREATE TRIGGER brandiq_facts_subscription_events AFTER INSERT ON subscription_events
  FOR EACH ROW EXECUTE FUNCTION emit_brandiq_fact_from_canonical();
DROP TRIGGER IF EXISTS brandiq_facts_csat ON csat_responses;
CREATE TRIGGER brandiq_facts_csat AFTER INSERT ON csat_responses
  FOR EACH ROW EXECUTE FUNCTION emit_brandiq_fact_from_canonical();
DROP TRIGGER IF EXISTS brandiq_facts_nps ON nps_responses;
CREATE TRIGGER brandiq_facts_nps AFTER INSERT ON nps_responses
  FOR EACH ROW EXECUTE FUNCTION emit_brandiq_fact_from_canonical();
DROP TRIGGER IF EXISTS brandiq_facts_ports ON port_requests;
CREATE TRIGGER brandiq_facts_ports AFTER INSERT OR UPDATE ON port_requests
  FOR EACH ROW EXECUTE FUNCTION emit_brandiq_fact_from_canonical();
DROP TRIGGER IF EXISTS brandiq_stamp_oxio_activation_insert ON oxio_lines;
CREATE TRIGGER brandiq_stamp_oxio_activation_insert BEFORE INSERT ON oxio_lines
  FOR EACH ROW EXECUTE FUNCTION stamp_brandiq_line_activation_observed();
DROP TRIGGER IF EXISTS brandiq_stamp_oxio_activation_update ON oxio_lines;
CREATE TRIGGER brandiq_stamp_oxio_activation_update BEFORE UPDATE OF status, subscription_id ON oxio_lines
  FOR EACH ROW EXECUTE FUNCTION stamp_brandiq_line_activation_observed();
DROP TRIGGER IF EXISTS brandiq_facts_oxio_lines ON oxio_lines;
CREATE TRIGGER brandiq_facts_oxio_lines AFTER INSERT OR UPDATE ON oxio_lines
  FOR EACH ROW EXECUTE FUNCTION emit_brandiq_fact_from_canonical();
`;