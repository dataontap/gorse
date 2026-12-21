// Task #728: behavioral cases for the stale-activation-code detector.
// Prints one JSON line: an array of { name, got } results.
import { isFreshCredential, isStaleActivationCode, normalizeLpa } from "../server/oxio-sim-fault";

const OLD = { iccid: "8910650610001299131F", activationCode: "LPA:1$rsp.example.com$OX589EFD", activationUrl: null };
const cases: Array<{ name: string; got: boolean }> = [
  // The real incident: ICCID changed, code identical -> fault.
  { name: "iccid_changed_code_same", got: isStaleActivationCode(OLD, { iccid: "8910650610001299172F", activationCode: "LPA:1$rsp.example.com$OX589EFD", activationUrl: null }) },
  // Code differing only by LPA: prefix still counts as the SAME code.
  { name: "iccid_changed_code_same_prefix_variant", got: isStaleActivationCode(OLD, { iccid: "8910650610001299172F", activationCode: "1$rsp.example.com$OX589EFD", activationUrl: null }) },
  // Fresh code with the new ICCID -> healthy.
  { name: "iccid_changed_code_new", got: isStaleActivationCode(OLD, { iccid: "8910650610001299172F", activationCode: "LPA:1$rsp.example.com$NEWCODE1", activationUrl: null }) },
  // Same ICCID (no swap) -> never a fault even with same code.
  { name: "iccid_same", got: isStaleActivationCode(OLD, OLD) },
  // Partial payloads never trigger.
  { name: "next_missing_code", got: isStaleActivationCode(OLD, { iccid: "8910650610001299172F", activationCode: null, activationUrl: null }) },
  { name: "prev_missing_iccid", got: isStaleActivationCode({ iccid: null, activationCode: OLD.activationCode, activationUrl: null }, { iccid: "8910650610001299172F", activationCode: OLD.activationCode, activationUrl: null }) },
  { name: "next_missing_iccid", got: isStaleActivationCode(OLD, { iccid: null, activationCode: OLD.activationCode, activationUrl: null }) },
  // activationUrl used as the credential source when code is absent.
  { name: "url_fallback_stale", got: isStaleActivationCode({ iccid: OLD.iccid, activationCode: null, activationUrl: OLD.activationCode }, { iccid: "8910650610001299172F", activationCode: null, activationUrl: OLD.activationCode }) },
  { name: "normalize_strips_prefix", got: normalizeLpa("LPA:1$x$y") === "1$x$y" && normalizeLpa("  ") === null },
  // isFreshCredential — the ONLY predicate allowed to clear a fault.
  // Same code with/without the LPA: prefix is NOT fresh (must stay flagged).
  { name: "fresh_prefix_variant_not_fresh", got: isFreshCredential(OLD, { iccid: "8910650610001299172F", activationCode: "1$rsp.example.com$OX589EFD", activationUrl: null }) },
  // A genuinely new code IS fresh.
  { name: "fresh_new_code", got: isFreshCredential(OLD, { iccid: "8910650610001299172F", activationCode: "LPA:1$rsp.example.com$NEWCODE1", activationUrl: null }) },
  // URL-only credentials: same URL is not fresh, new URL is.
  { name: "fresh_url_only_stale", got: isFreshCredential({ iccid: OLD.iccid, activationCode: null, activationUrl: OLD.activationCode }, { iccid: "8910650610001299172F", activationCode: null, activationUrl: OLD.activationCode }) },
  { name: "fresh_url_only_new", got: isFreshCredential({ iccid: OLD.iccid, activationCode: null, activationUrl: OLD.activationCode }, { iccid: "8910650610001299172F", activationCode: null, activationUrl: "LPA:1$rsp.example.com$URLNEW22" }) },
  // No credential at all can never prove freshness.
  { name: "fresh_missing_code_not_fresh", got: isFreshCredential(OLD, { iccid: "8910650610001299172F", activationCode: null, activationUrl: null }) },
  // No PRIOR credential to compare against -> fail closed (a blanked local
  // copy must not let OXIO re-serve the same dead code as "new").
  { name: "fresh_no_prior_credential_not_fresh", got: isFreshCredential({ iccid: OLD.iccid, activationCode: null, activationUrl: null }, { iccid: "8910650610001299172F", activationCode: "LPA:1$rsp.example.com$ANYCODE9", activationUrl: null }) },
];
console.log(JSON.stringify(cases));
