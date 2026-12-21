import argon2 from "argon2";
import type { User } from "@shared/schema";

// Argon2id password hashing for email+password login. Argon2 is already a
// project dependency (SCIM token + ACP API-key hashing), so we reuse it here
// rather than introducing a second KDF.

export async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, { type: argon2.argon2id });
}

export async function verifyPassword(
  hash: string | null | undefined,
  plain: string,
): Promise<boolean> {
  if (!hash) return false;
  try {
    return await argon2.verify(hash, plain);
  } catch {
    // Malformed/legacy hash — treat as a non-match rather than throwing.
    return false;
  }
}

// Minimum password policy for any password set through the platform (admin
// create, admin reset, invite acceptance). Kept intentionally simple: a
// length floor is the highest-value check for a shared/seeded credential.
export const MIN_PASSWORD_LENGTH = 8;

export function passwordPolicyError(plain: unknown): string | null {
  if (typeof plain !== "string" || plain.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  return null;
}

// Defensively strip the password hash (and any future secret column) from a
// user record before it is returned to a caller / serialized to the client.
export function stripUserSecrets<T extends Partial<User> | undefined | null>(
  user: T,
): T {
  if (!user) return user;
  const clone: any = { ...(user as any) };
  delete clone.passwordHash;
  return clone;
}
