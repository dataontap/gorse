export type CarrierSubmissionDisposition =
  | "not_submitted_retryable"
  | "definitive_rejection"
  | "uncertain"
  | "confirmed";

const AMBIGUOUS_HTTP_STATUSES = new Set([408, 409, 425, 429]);

export function carrierPostStatusIsDefinitiveRejection(
  status: number | null | undefined,
): boolean {
  return (
    typeof status === "number" &&
    status >= 400 &&
    status < 500 &&
    !AMBIGUOUS_HTTP_STATUSES.has(status)
  );
}

export function carrierPostFailureDisposition(
  status: number | null | undefined,
): "definitive_rejection" | "uncertain" {
  return carrierPostStatusIsDefinitiveRejection(status)
    ? "definitive_rejection"
    : "uncertain";
}