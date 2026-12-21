const forbidden = /(?:qr|qrcode|lpa|iccid|imsi|msisdn|imei|eid|activation_?code|activation_?url|token|secret|password|payment|card|cvv|cvc|provider)/i;

/** Last-line containment for model-facing output; callers must still project safe fields. */
export function sanitizeMcpOutput(value: unknown): unknown {
  if (typeof value === "string") {
    return /(?:LPA\s*[:$]|data:image|\b(?:ICCID|IMSI|MSISDN|IMEI|EID)\b|\b\d{10,22}\b)/i.test(value)
      ? "[REDACTED SENSITIVE DATA]" : value;
  }
  if (Array.isArray(value)) return value.map(sanitizeMcpOutput);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !forbidden.test(key))
    .map(([key, child]) => [key, sanitizeMcpOutput(child)]));
}