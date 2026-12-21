export const ACP_SAVED_KEY_PLACEHOLDER = "<YOUR_SAVED_API_KEY>";

export interface AcpKeySetupInput {
  name: string;
  keyPrefix: string;
  permissions: string[];
  openApiUrl: string;
}

export function buildAcpKeySetupGuide(input: AcpKeySetupInput): string {
  const permissions = new Set(input.permissions);
  const actions: string[] = [];

  if (permissions.has("profile:read")) {
    actions.push("- Profile discovery: listSimProfiles");
  }
  if (permissions.has("invite:create")) {
    actions.push("- Subscriber invitation requests: createOxioInvitation");
  }
  if (permissions.has("line:activate")) {
    actions.push("- Direct line activation: activateOxioLine (requires a unique Idempotency-Key)");
  }
  if (permissions.has("order:list")) actions.push("- Legacy order list access");
  if (permissions.has("order:status")) actions.push("- Legacy order status access");
  if (permissions.has("order:esim")) actions.push("- Legacy eSIM order access");
  if (permissions.has("order:physical")) actions.push("- Legacy physical SIM order access");

  return [
    `ChatGPT Actions — OXIO ACP setup for ${input.name}`,
    "",
    `Key identifier: ${input.keyPrefix}${"•".repeat(12)}`,
    `OpenAPI import URL: ${input.openApiUrl}`,
    "Authentication type: API Key",
    "Auth type: Bearer",
    "Header: Authorization",
    `API key value: ${ACP_SAVED_KEY_PLACEHOLDER}`,
    "",
    "Important: the original API key is shown only once when created and cannot be recovered.",
    `Replace ${ACP_SAVED_KEY_PLACEHOLDER} with the API key you saved at creation time.`,
    "",
    "Actions allowed by this key's current permissions:",
    ...(actions.length ? actions : ["- None"]),
    "",
    "Do not configure or instruct the assistant to use actions that are not listed above.",
    "Never ask for or reveal an eSIM activation code, LPA, IMSI, ICCID, shipping details, customer data, invitation tokens, or account-existence signals.",
    "Direct subscribers to https://OXIOnetwork.com/me for sign-in and eSIM profile/install details.",
    "",
    "Lost the saved secret? Revoke this key first, then create and configure a replacement. Do not leave unexplained active keys.",
  ].join("\n");
}