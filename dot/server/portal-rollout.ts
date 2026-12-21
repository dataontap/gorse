import type { PoolClient } from 'pg';
import { sessionPool } from '@shared/db';

/** The schema may ship before the separately approved brand consolidation. */
export async function portalRolloutReady(db: Pick<PoolClient, 'query'> = sessionPool) {
  if (process.env.NODE_ENV === 'production' && process.env.SUBSCRIBER_PORTAL_ROLLOUT !== '1') return false;
  const schema = await db.query(`SELECT to_regclass('subscriber_portal_brands') IS NOT NULL AND
    to_regclass('subscriber_portal_aliases') IS NOT NULL AND to_regclass('subscriber_portal_accounts') IS NOT NULL AS installed`);
  if (!schema.rows[0]?.installed) return false;
  const bound = await db.query(`SELECT count(*) = 2 AS initialized FROM subscriber_portal_brands WHERE builtin IN ('oxio','dot')`);
  return bound.rows[0]?.initialized === true;
}
