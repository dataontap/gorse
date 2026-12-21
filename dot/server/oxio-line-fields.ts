import { db } from "@shared/db";
import { oxioLines, type User } from "@shared/schema";
import { eq, sql, inArray } from "drizzle-orm";
import { getOxioConfig } from "./oxio-client";

export interface EnvSafeLineFields {
  lineId: string | null;
  phoneNumber: string | null;
  iccid: string | null;
  activationUrl: string | null;
  activationCode: string | null;
  qrCodeUrl: string | null;
  status: string | null;
  countryCode: string | null;
  updatedAt: Date | null;
  /**
   * Task #728: true when the backing oxio_lines row is flagged with a SIM
   * credential fault (e.g. post-swap ICCID changed but Dot kept the old,
   * already-consumed activation code). When true, activationUrl /
   * activationCode / qrCodeUrl are blanked — serving them would install a
   * dead eSIM profile — while identity fields (phone, ICCID, status) remain.
   */
  simCredentialFault: boolean;
}

const EMPTY: EnvSafeLineFields = {
  lineId: null,
  phoneNumber: null,
  iccid: null,
  activationUrl: null,
  activationCode: null,
  qrCodeUrl: null,
  status: null,
  countryCode: null,
  updatedAt: null,
  simCredentialFault: false,
};

/**
 * Task #655: environment-safe view of the user's denormalized Dot line
 * fields. Returns the fields only when they belong to the CURRENTLY
 * configured Dot environment; otherwise (line archived, or the backing
 * `oxio_lines` row is tagged with a different environment) all-null so stale
 * staging credentials never surface as the active line in any display.
 *
 * Fails closed everywhere: a missing backing row, a legacy NULL-environment
 * row, or a lookup failure all mean staleness cannot be verified, so the
 * credentials are blanked rather than served.
 */
type LineFieldUser = Pick<
  User,
  | "oxioLineId"
  | "oxioPhoneNumber"
  | "oxioIccid"
  | "oxioActivationUrl"
  | "oxioActivationCode"
  | "oxioQrCodeUrl"
  | "oxioLineStatus"
  | "oxioLineCountry"
  | "oxioLineUpdatedAt"
>;

function toFields(user: LineFieldUser, simCredentialFault = false): EnvSafeLineFields {
  return {
    lineId: user.oxioLineId,
    phoneNumber: user.oxioPhoneNumber ?? null,
    iccid: user.oxioIccid ?? null,
    // Task #728: a flagged SIM credential fault blanks the installable
    // credentials (the code is known-dead) but keeps identity fields visible.
    activationUrl: simCredentialFault ? null : (user.oxioActivationUrl ?? null),
    activationCode: simCredentialFault ? null : (user.oxioActivationCode ?? null),
    qrCodeUrl: simCredentialFault ? null : (user.oxioQrCodeUrl ?? null),
    status: user.oxioLineStatus ?? null,
    countryCode: user.oxioLineCountry ?? null,
    updatedAt: user.oxioLineUpdatedAt ?? null,
    simCredentialFault,
  };
}

/**
 * Batch variant of {@link getEnvSafeUserLineFields}: one query for many users
 * (e.g. assistant search results). Returns a map keyed by `oxioLineId`.
 * Same policy: fields are served only when the backing `oxio_lines` row is
 * not archived and not from another environment.
 */
export async function getEnvSafeUserLineFieldsMap<T extends LineFieldUser>(
  usersIn: T[],
): Promise<Map<string, EnvSafeLineFields>> {
  const map = new Map<string, EnvSafeLineFields>();
  const lineIds = Array.from(new Set(usersIn.map((u) => u.oxioLineId).filter((v): v is string => !!v)));
  let staleLineIds = new Set<string>();
  let faultedLineIds = new Set<string>();
  if (lineIds.length > 0) {
    try {
      const cfg = getOxioConfig();
      const rows = await db
        .select({
          lineId: oxioLines.lineId,
          archivedText: sql<string | null>`${oxioLines.archivedAt}::text`,
          oxioEnvironment: oxioLines.oxioEnvironment,
          // ::text cast — neon-http parses timestamps as null (Task #728).
          simFaultText: sql<string | null>`${oxioLines.simFaultAt}::text`,
        })
        .from(oxioLines)
        .where(inArray(oxioLines.lineId, lineIds));
      // Only a present, non-archived row explicitly tagged with the current
      // environment passes; legacy NULL-env rows and MISSING rows are stale
      // by policy (fail closed).
      const validIds = new Set(
        rows
          .filter((r) => !r.archivedText && r.oxioEnvironment === cfg.environment)
          .map((r) => r.lineId),
      );
      staleLineIds = new Set(lineIds.filter((id) => !validIds.has(id)));
      faultedLineIds = new Set(rows.filter((r) => !!r.simFaultText).map((r) => r.lineId));
    } catch (err) {
      // Fail closed: staleness could not be verified, so treat every line as
      // stale rather than risk exposing archived/other-env credentials.
      console.warn("[oxio] getEnvSafeUserLineFieldsMap lookup failed; failing closed:", err);
      staleLineIds = new Set(lineIds);
    }
  }
  for (const u of usersIn) {
    if (!u.oxioLineId) continue;
    map.set(
      u.oxioLineId,
      staleLineIds.has(u.oxioLineId) ? EMPTY : toFields(u, faultedLineIds.has(u.oxioLineId)),
    );
  }
  return map;
}

export async function getEnvSafeUserLineFields(
  user: Pick<
    User,
    | "oxioLineId"
    | "oxioPhoneNumber"
    | "oxioIccid"
    | "oxioActivationUrl"
    | "oxioActivationCode"
    | "oxioQrCodeUrl"
    | "oxioLineStatus"
    | "oxioLineCountry"
    | "oxioLineUpdatedAt"
  >,
): Promise<EnvSafeLineFields> {
  if (!user.oxioLineId) return EMPTY;
  try {
    const cfg = getOxioConfig();
    // NOTE: archived_at read via ::text cast — neon-http parses every
    // timestamp as null, so the raw column can't be trusted for presence.
    const [row] = await db
      .select({
        archivedText: sql<string | null>`${oxioLines.archivedAt}::text`,
        oxioEnvironment: oxioLines.oxioEnvironment,
        // ::text cast — neon-http parses timestamps as null (Task #728).
        simFaultText: sql<string | null>`${oxioLines.simFaultAt}::text`,
      })
      .from(oxioLines)
      .where(eq(oxioLines.lineId, user.oxioLineId));
    // Only a present, non-archived row explicitly tagged with the current
    // environment passes; a missing row or legacy NULL-env row is stale by
    // policy (fail closed).
    if (!row || !!row.archivedText || row.oxioEnvironment !== cfg.environment) {
      return EMPTY;
    }
    return toFields(user, !!row.simFaultText);
  } catch (err) {
    // Fail closed: staleness could not be verified, so never serve the
    // credentials on a lookup failure.
    console.warn("[oxio] getEnvSafeUserLineFields lookup failed; failing closed:", err);
    return EMPTY;
  }
}
