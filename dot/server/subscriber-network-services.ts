export interface SubscriberServicePlan {
  generalDataAmount?: number | null;
  generalDataUnit?: string | null;
  voiceType?: string | null;
  voiceMinutes?: number | null;
  smsType?: string | null;
  smsCount?: number | null;
  enableHotspot?: boolean | null;
  enableWifiCalling?: boolean | null;
  enableVoicemail?: boolean | null;
  voicemailStorageDuration?: number | null;
  voicemailMaxDuration?: number | null;
  voicemailTranscription?: boolean | null;
  voicemailNotification?: boolean | null;
  voicemailApplyInRoaming?: boolean | null;
  roamingType?: string | null;
  require911Address?: boolean | null;
  restrictServiceInRoamCountries?: boolean | null;
}

export function buildSubscriberNetworkServices(
  plan: SubscriberServicePlan | null | undefined,
  connectivity: string[] = [],
) {
  const hasTech = (tech: string) =>
    connectivity.length > 0
      ? connectivity.some((value) => String(value).toUpperCase().includes(tech))
      : tech === "LTE";
  const voiceType = plan?.voiceType ?? null;
  const smsType = plan?.smsType ?? null;
  const roamingType = plan?.roamingType ?? null;

  return [
    {
      key: "data",
      provisioned: true,
      unlimited: plan?.generalDataAmount == null,
      amount: plan?.generalDataAmount ?? null,
      unit: plan?.generalDataUnit ?? "GB",
    },
    {
      key: "voice",
      provisioned: !!voiceType && voiceType !== "NoVoice",
      unlimited: voiceType === "Unlimited",
      minutes: plan?.voiceMinutes ?? null,
    },
    {
      key: "sms",
      provisioned: !!smsType && smsType !== "NoSMS",
      unlimited: smsType === "Unlimited",
      count: plan?.smsCount ?? null,
    },
    { key: "hotspot", provisioned: !!plan?.enableHotspot },
    {
      key: "wifiCalling",
      provisioned: !!plan?.enableWifiCalling,
      configuration: {
        requires911Address: !!plan?.require911Address,
        restrictedWhileRoaming: !!plan?.restrictServiceInRoamCountries,
      },
    },
    {
      key: "voicemail",
      provisioned: !!plan?.enableVoicemail,
      configuration: {
        storageDays: plan?.voicemailStorageDuration ?? null,
        maximumMessageSeconds: plan?.voicemailMaxDuration ?? null,
        transcription: !!plan?.voicemailTranscription,
        notifications: !!plan?.voicemailNotification,
        availableWhileRoaming: !!plan?.voicemailApplyInRoaming,
      },
    },
    {
      key: "roaming",
      provisioned: !!roamingType && roamingType !== "None",
      roamingType,
    },
    { key: "lte", provisioned: hasTech("LTE") || hasTech("4G") },
    { key: "5g", provisioned: hasTech("5G") },
  ];
}