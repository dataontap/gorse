import { randomUUID } from "node:crypto";
import { applicationPool } from "@shared/db";
import { executeTopUpSubmission } from "./topup-submission";
import { fixtureModeEnabled } from "./auto-reload-decision";
import { AutoReloadError, type AutoReloadExecutor } from "./auto-reload";

async function repairFixtureOrder(intentId: string, userId: string, planId: string, priceMinor: number, currency: string): Promise<void> {
  await applicationPool.query(
    `INSERT INTO orders(order_number,user_id,plan_id,order_type,status,source,actor_id,actor_role,
      payment_mode,settlement_status,metadata,completed_at)
     VALUES($1,$2,$3,'auto_reload_fixture','completed','auto_reload',$2,'automation','test','simulated',$4::jsonb,now())
     ON CONFLICT(order_number) DO NOTHING`, [`auto-reload-fixture:${intentId}`, userId, planId,
       JSON.stringify({ provenance: "mock_topup", paymentExecution: "simulated", carrierMode: "simulated", reloadGB: 1, priceMinor, currency })],
  );
  const verified = await applicationPool.query(
    `SELECT 1 FROM orders WHERE order_number=$1 AND user_id=$2 AND plan_id=$3
       AND order_type='auto_reload_fixture' AND payment_mode='test' AND settlement_status='simulated'
       AND (metadata->>'priceMinor')::integer=$4 AND metadata->>'currency'=$5`,
    [`auto-reload-fixture:${intentId}`, userId, planId, priceMinor, currency],
  );
  if (!verified.rowCount) throw new AutoReloadError("Fixture order identity or snapshot mismatch", 409);
}

/** Recovery reads simulator evidence only. It cannot submit or approve again. */
export async function reconcileAutoReloadFixtures(): Promise<number> {
  if (!fixtureModeEnabled()) return 0;
  const result = await applicationPool.query(
    `SELECT i.id,i.user_id,i.plan_id,i.price_minor,i.currency
     FROM auto_reload_intents i
     JOIN auto_reload_inbox b ON b.id=i.inbox_id
     JOIN auto_reload_fixture_fulfillments f ON f.intent_id=i.id AND f.submitted AND f.confirmed AND f.reload_gb=1
     JOIN payments p ON p.simulation_reference='auto-reload-fixture:'||i.id::text
       AND p.user_id=i.user_id AND p.amount=i.price_minor::numeric/100 AND p.currency=i.currency
       AND p.payment_mode='test' AND p.settlement_status='simulated'
     WHERE i.status='pending_reconciliation' OR
       (i.status='submitted' AND b.lease_until < now())
     ORDER BY i.created_at LIMIT 10`,
  );
  for (const row of result.rows) {
    await repairFixtureOrder(row.id, row.user_id, row.plan_id, row.price_minor, row.currency);
    await applicationPool.query(
      `UPDATE auto_reload_intents SET status='simulated',reason='Simulated delivery recovered from durable evidence',updated_at=now()
       WHERE id=$1 AND status IN ('submitted','pending_reconciliation')`, [row.id],
    );
    await applicationPool.query(
      "UPDATE auto_reload_inbox SET status='processed',lease_until=NULL WHERE id=(SELECT inbox_id FROM auto_reload_intents WHERE id=$1)", [row.id],
    );
  }
  return result.rowCount ?? 0;
}

/**
 * Isolated, explicit simulator using the SAME irreversible-boundary
 * orchestrator as attachTopUpPlanToLine. No Dot client or genuine allocation
 * mutations. Both manual and automatic work claim topup_purchase_guards.
 */
export const executeAutoReloadFixture: AutoReloadExecutor = async (input) => {
  if (!fixtureModeEnabled()) throw new AutoReloadError("Controlled fixtures are disabled", 503);
  const token = randomUUID();
  const claim = await applicationPool.query(
    `INSERT INTO topup_purchase_guards(user_id,plan_id,claimed_at,claim_token,held)
     VALUES($1,$2,now(),$3,true)
     ON CONFLICT(user_id,plan_id) DO UPDATE SET claimed_at=now(),claim_token=excluded.claim_token,held=true
     WHERE topup_purchase_guards.held IS NOT TRUE
       AND topup_purchase_guards.claimed_at < now()-interval '5 seconds'
     RETURNING claim_token`, [input.userId, input.planId, token],
  );
  if (!claim.rowCount) throw new AutoReloadError("Shared top-up purchase guard is held", 409);
  let preserve = true;
  const reference = `auto-reload-fixture:${input.intentId}`;
  try {
    // Persist adapter intent before executing the shared boundary. The parent
    // decision intent already reserves limits and deduplicates the episode.
    await applicationPool.query(
      "INSERT INTO auto_reload_fixture_fulfillments(intent_id) VALUES($1) ON CONFLICT DO NOTHING", [input.intentId],
    );
    const previous = await applicationPool.query("SELECT submitted,confirmed FROM auto_reload_fixture_fulfillments WHERE intent_id=$1", [input.intentId]);
    if (previous.rows[0]?.submitted) {
      if (previous.rows[0].confirmed) await repairFixtureOrder(input.intentId, input.userId, input.planId, input.priceMinor, input.currency);
      return { status: previous.rows[0]?.confirmed ? "simulated" : "pending_reconciliation" };
    }
    const result = await executeTopUpSubmission({
      beforeSubmit: input.beforeSubmit,
      approveMockPayment: async () => {
        await applicationPool.query(
          `INSERT INTO payments(user_id,amount,currency,status,payment_mode,settlement_status,simulation_reference,
            payment_method,transaction_id,source,actor_id,actor_role,description,metadata)
           VALUES($1,$2,$3,'completed','test','simulated',$4,'mock',$4,'auto_reload',$1,'automation',
             'Controlled fixture: mock approval only; no funds collected',
             '{"provenance":"mock_topup","paymentExecution":"simulated","carrierMode":"simulated","approval":"approved"}')
           ON CONFLICT(simulation_reference) WHERE simulation_reference IS NOT NULL DO NOTHING`,
          [input.userId, (input.priceMinor / 100).toFixed(2), input.currency, reference],
        );
        const confirmed = await applicationPool.query(
          `SELECT 1 FROM payments WHERE simulation_reference=$1 AND user_id=$2
             AND amount=$3 AND currency=$4 AND payment_mode='test' AND settlement_status='simulated'`,
          [reference, input.userId, (input.priceMinor / 100).toFixed(2), input.currency],
        );
        if (!confirmed.rowCount) throw new AutoReloadError("Mock approval snapshot mismatch", 409);
      },
      persistSubmissionFence: async () => {
        await applicationPool.query("UPDATE auto_reload_fixture_fulfillments SET submitted=true WHERE intent_id=$1", [input.intentId]);
      },
      submit: async () => {
        // This is a SIMULATED allocation only. Never write oxio_lines,
        // user_subscriptions, or genuine carrier remaining balances.
        await applicationPool.query("UPDATE auto_reload_fixture_fulfillments SET confirmed=true WHERE intent_id=$1 AND submitted=true", [input.intentId]);
      },
      confirm: async () => {
        const result = await applicationPool.query(
          "SELECT 1 FROM auto_reload_fixture_fulfillments WHERE intent_id=$1 AND submitted=true AND confirmed=true AND reload_gb=1", [input.intentId],
        );
        return result.rowCount === 1;
      },
      markConfirmed: async () => {
        await repairFixtureOrder(input.intentId, input.userId, input.planId, input.priceMinor, input.currency);
      },
    });
    preserve = result.submitted;
    return { status: result.outcome === "confirmed" ? "simulated" : result.outcome === "unknown" ? "pending_reconciliation" : "failed" };
  } finally {
    await applicationPool.query(
      `UPDATE topup_purchase_guards SET held=false,claimed_at=CASE WHEN $4 THEN now() ELSE to_timestamp(0) END
       WHERE user_id=$1 AND plan_id=$2 AND claim_token=$3`, [input.userId, input.planId, token, preserve],
    );
  }
};