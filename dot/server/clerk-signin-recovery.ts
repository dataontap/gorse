/**
 * Temporary operator-authorized enrollment of exact existing accounts.
 * Called only inside the verified-sign-in transaction, never at startup.
 * No role changes, identity creation, schema changes, or credential handling.
 */
type RecoveryDatabase = {
  query: (text: string, values?: any[]) => Promise<{ rows: any[] }>;
};

export async function enrolConfiguredSigninRecovery(
  db: RecoveryDatabase,
  input: {
    issuer: string;
    configuredIssuer: string;
    userId: string;
    verifiedEmail: string;
    config: string | undefined;
    now?: number;
  },
): Promise<boolean> {
  if (!input.config || input.issuer !== input.configuredIssuer) return false;
  let config: any;
  try {
    config = JSON.parse(input.config);
  } catch {
    throw new Error("Invalid sign-in recovery configuration");
  }
  if (!config || !Array.isArray(config.accounts) || config.accounts.length > 10 ||
      typeof config.expiresAt !== "string" || !Number.isFinite(Date.parse(config.expiresAt)) ||
      config.accounts.some((entry: any) => !entry ||
        typeof entry.userId !== "string" || typeof entry.email !== "string" ||
        !["owner", "user"].includes(entry.role))) {
    throw new Error("Invalid sign-in recovery configuration");
  }
  if (Date.parse(config.expiresAt) <= (input.now ?? Date.now())) return false;
  const matches = config.accounts.filter((entry: any) =>
    entry.userId === input.userId && entry.email.trim().toLowerCase() === input.verifiedEmail);
  if (matches.length !== 1) return false;
  const entry = matches[0];

  // Any previous enrollment or identity, including withdrawn/revoked ones,
  // excludes recovery. A successful claim therefore cannot be replayed to
  // restore access that an administrator later removes.
  const result = await db.query(
    `INSERT INTO auth_signin_cohort (issuer, user_id, email_lower, enrolled_by)
     SELECT $1, u.id, lower(u.email), 'operator:temporary-signin-recovery'
       FROM users u
      WHERE u.id=$2 AND lower(u.email)=$3 AND u.role=$4 AND u.enabled=true
        AND NOT EXISTS (
          SELECT 1 FROM auth_signin_cohort c WHERE c.issuer=$1 AND c.user_id=u.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM auth_identities i WHERE i.issuer=$1 AND i.user_id=u.id
        )
     ON CONFLICT DO NOTHING RETURNING user_id`,
    [input.issuer, input.userId, input.verifiedEmail, entry.role],
  );
  return result.rows.length === 1;
}
