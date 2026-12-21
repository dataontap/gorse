-- Task #836: a plan change is an immutable intent until every required
-- fulfillment child confirms.  The active subscription and canonical
-- assignment remain on previous_plan_id while status is pending.
CREATE TABLE IF NOT EXISTS subscription_plan_change_intents (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id integer NOT NULL REFERENCES user_subscriptions(id) ON DELETE RESTRICT,
  local_order_id integer NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
  fulfillment_order_id varchar REFERENCES service_fulfillment_orders(id) ON DELETE SET NULL,
  previous_plan_id varchar NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  new_plan_id varchar NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  request_intent_hash text NOT NULL,
  actor_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  failure_code text,
  failure_message text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT subscription_plan_change_intents_status_chk CHECK
    (status IN ('pending','confirmed','partial','failed','cancelled'))
);
CREATE INDEX IF NOT EXISTS subscription_plan_change_intents_subscription_idx
  ON subscription_plan_change_intents(subscription_id, created_at DESC);

CREATE OR REPLACE FUNCTION reject_plan_change_intent_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.subscription_id IS DISTINCT FROM OLD.subscription_id
    OR NEW.local_order_id IS DISTINCT FROM OLD.local_order_id
    OR NEW.previous_plan_id IS DISTINCT FROM OLD.previous_plan_id
    OR NEW.new_plan_id IS DISTINCT FROM OLD.new_plan_id
    OR NEW.request_intent_hash IS DISTINCT FROM OLD.request_intent_hash
    OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
    OR NEW.actor_role IS DISTINCT FROM OLD.actor_role
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'subscription plan-change intent identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS subscription_plan_change_intent_immutable
  ON subscription_plan_change_intents;
CREATE TRIGGER subscription_plan_change_intent_immutable
  BEFORE UPDATE ON subscription_plan_change_intents
  FOR EACH ROW EXECUTE FUNCTION reject_plan_change_intent_mutation();