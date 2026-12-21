import { getChannelDisplay } from "./constants";
import { selectPrimaryWirelessSubscription, type WirelessSubscriptionLike } from "./usage-display";
export type Subscription = WirelessSubscriptionLike & { id: number; planId: string; planName?: string };
export type Scope = { subscriptionId: number; lineId: string; planId: string; environment: string };
export function choosePlan(rows: Subscription[], params: URLSearchParams) {
  const active = rows.filter(
    (s) => s.status === "active" && (s.serviceType ?? "wireless") === "wireless" && s.planId,
  );
  const chosen =
    active.find(
      (s) => String(s.id) === params.get("subscriptionId") && (!params.has("id") || s.planId === params.get("id")),
    ) ??
    selectPrimaryWirelessSubscription(active.filter((s) => s.planId === params.get("id"))) ??
    selectPrimaryWirelessSubscription(active);
  return { active, chosen };
}
export function matchingLines(scopes: Scope[], sub: Subscription) {
  return scopes.filter((s) => s.subscriptionId === sub.id && s.planId === sub.planId);
}
export function draftKey(account: string, sub: Subscription, line?: Scope) {
  return "subscriber-plan:v1:" + JSON.stringify([account, sub.id, sub.planId, line?.environment, line?.lineId]);
}
type Fields = Record<string, unknown>;
// Keep only user changes, never a copy of the entire subscription or line profile.
export function draftChanges(base: Fields, values: Fields) {
  return Object.fromEntries(
    Object.entries(values).filter(
      ([k, v]) =>
        ![
          "id",
          "userId",
          "sessionUid",
          "status",
          "version",
          "createdAt",
          "updatedAt",
          "countrySearch",
          "__proto__",
          "constructor",
          "prototype",
        ].includes(k) && JSON.stringify(base[k]) !== JSON.stringify(v),
    ),
  );
}
export function shareSummary(values: Fields) {
  // Positive list only: no free text, routing destinations, webhooks or internal IDs.
  const lines = ["Plan configuration · preview only"];
  function section(title: string, fields: string, source: Fields = values) {
    const rows: string[] = [];
    for (const key of fields.split(" ")) {
      const raw = source[key];
      const val = key === "channels" && Array.isArray(raw) ? raw.map(getChannelDisplay) : raw;
      const items = (Array.isArray(val) ? val : [val])
        .filter((x) => ["boolean", "number", "string"].includes(typeof x) && String(x).trim())
        .map((x) => (typeof x === "boolean" ? (x ? "Yes" : "No") : String(x).replace(/[\r\n]/g, " ")));
      if (items.length) {
        const label = key.replace(/([A-Z])/g, " $1");
        rows.push(`${label[0].toUpperCase() + label.slice(1)}: ${items.join(", ")}`);
      }
    }
    if (rows.length) lines.push("", title, ...rows);
  }
  section(
    "Service & coverage",
    "serviceType eligibility maxSharedLines maxPooledLines country enableRoaming applyDeviceManagement",
  );
  if (values.enableRoaming)
    section(
      "Roaming",
      "roamingType roamingCoverage roamingHotspot roamingFup rlhUsageTimeframe rlhTimeframe rlhDataUsage rlhOutgoingTalk rlhOutgoingText restrictServiceInRoamCountries" +
        (values.roamingCoverage === "allCountries" ? "" : " selectedRoamingCountries"),
    );
  section(
    "Lifecycle",
    "planClass recurrence supportedRecurrence duration contractTermMonths customDuration oneTimeUseOnly gracePeriodType customGracePeriod fixedTermCycles fixedTermDuration graceActions expiryActions",
  );
  section(
    "Data",
    "generalDataAmount generalDataUnit enableHotspot enableDataSharing dailyDataLimit fupThreshold fupSpeed qciPriority downloadMbps uploadMbps",
  );
  if (Array.isArray(values.dataBlocks))
    values.dataBlocks.forEach((b, i) => {
      if (b)
        section(
          `Data allowance ${i + 1}`,
          "amount unit speed appliesToHome appliesToRoam enableHotspot qciPriority",
          b,
        );
    });
  section(
    "Voice & messaging",
    "voiceType voiceMinutes markVoiceUnlimited smsType smsCount markSmsUnlimited enableIdd iddMinutes enableAdvancedCallRouting enableAdvancedMessageRouting enableHuntGroup enableAiVoiceAgent enableShortcodes enableWifiCalling enableVoiceClone voiceFupAction voiceFupThreshold",
  );
  section(
    "Pricing & channels",
    "price currency taxIncluded overageCharges voiceOverageRate smsOverageRate iddRate iddOverageRate paygTalkRate paygTextRate paygDataRate rlhPricePerTimeframe channels kycRequired",
  );
  section("Satellite", "enableSatellite satelliteDataAllowance satellitePremiumRequired satellitePremiumPrice");
  section(
    "Voicemail",
    "enableVoicemail voicemailApplyInRoaming voicemailMaxDuration voicemailNotification voicemailStorageDuration voicemailTranscription",
  );
  section(
    "International calls",
    "iddFromHomeCountry iddViaHomeWhileRoaming iddOveragePolicy iddHighRateNotification iddHighRateThreshold iddAfterCallSummary",
  );
  section(
    "Verification",
    "kycEsimAuthenticate kycRealNameRequired kycVerifiedAddressRequired kycVerifiedIdRequired kycVerifyBiometrics",
  );
  section(
    "Billing",
    "telecomTaxesIncluded billOn billTo voiceApplyRateInRoaming smsApplyRateInRoaming sendPricingSms sendWelcomeSms sendWelcomeSmsOnFirstAttach",
  );
  section(
    "Network options",
    "ocsEnabled ocsQuotaManagement ocsSharedWalletEnabled hssEnabled hssRoamingRestriction hssQciValue hssAmbrDownlink hssAmbrUplink",
  );
  return lines.join("\n");
}
