// CURP (Clave Única de Registro de Población) format validation.
//
// A CURP is the 18-character national identifier issued in Mexico. We validate
// by FORMAT ONLY (Task #413 is explicitly out of scope for the real
// CURP/RENAUT registry) — the structure is:
//
//   [A-Z]      initial letter of the first surname
//   [AEIOUX]   first internal vowel of the first surname
//   [A-Z]{2}   initial of the second surname + initial of the given name
//   \d{6}      date of birth YYMMDD
//   [HM]       sex (H = hombre / M = mujer)
//   <state>    2-letter state-of-birth code (incl. NE = born abroad)
//   [B-DF-HJ-NP-TV-Z]{3}  3 internal consonants (no vowels)
//   [A-Z\d]    homonym/century disambiguation char
//   \d         check digit
//
// Matching is case-insensitive on input but the canonical form is uppercase.

const CURP_STATE_CODES =
  "AS|BC|BS|CC|CL|CM|CS|CH|DF|DG|GT|GR|HG|JC|MC|MN|MS|NT|NL|OC|PL|QT|QR|SP|SL|SR|TC|TS|TL|VZ|YN|ZS|NE";

export const CURP_REGEX = new RegExp(
  `^[A-Z][AEIOUX][A-Z]{2}\\d{6}[HM](?:${CURP_STATE_CODES})[B-DF-HJ-NP-TV-Z]{3}[A-Z\\d]\\d$`,
);

/** Normalize a CURP candidate: trim + uppercase + strip inner whitespace. */
export function normalizeCurp(value: string | null | undefined): string {
  return (value ?? "").toString().trim().toUpperCase().replace(/\s+/g, "");
}

/** Returns true when `value` is a structurally valid 18-character CURP. */
export function isValidCurp(value: string | null | undefined): boolean {
  const normalized = normalizeCurp(value);
  if (normalized.length !== 18) return false;
  return CURP_REGEX.test(normalized);
}

export const CURP_FORMAT_MESSAGE =
  "Enter a valid 18-character CURP (e.g. GOMC900514HJCMRL08).";
