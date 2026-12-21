// Keep personal communications requests separate from catalog plan changes.
export const ordinaryCustomizationFields = [
  "enableRoaming","roamingType","roamingCoverage","roamingCountries","roamingNetworks","roamingHotspot","roamingFup",
  "sendWelcomeSms","welcomeSmsMessage","rlhEnabled","rlhWebhookUrl","rlhTrackTalkUsage","rlhTrackTextUsage",
  "rlhTrackDataUsage","rlhUsageTimeframe","rlhPricePerTimeframe","paygCopyTalk","paygCopyText","paygCopyData",
  "paygTalkRate","paygTextRate","paygDataRate",
] as const;
export const legacyCustomizationRoutingFields = [
  "enableAdvancedCallRouting","advancedCallRoutingEndpoint","enableHuntGroup","huntGroupDestinations",
  "huntGroupFallbackToAgent","enableAiVoiceAgent","aiVoiceAgentTrigger","aiVoiceAgentGreeting",
  "aiVoiceAgentLanguage","aiVoiceAgentTone","aiVoiceAgentInstructions","aiVoiceAgentVoice",
] as const;
export function customizationSubmissionKind(body:Record<string,unknown>) {
  if(legacyCustomizationRoutingFields.some(key=>Object.hasOwn(body,key)))return "legacy_routing";
  if(Object.hasOwn(body,"communicationsRouting")&&[...ordinaryCustomizationFields,"selectedRoamingCountries"].some(key=>Object.hasOwn(body,key)))return "combined";
  return Object.hasOwn(body,"communicationsRouting")?"communications":"ordinary";
}
export function ordinaryCustomizationChanged(values:Record<string,any>,parent:Record<string,any>) {
  const comparable=(value:any,key:string)=>{
    if(value==null||value==="")return "";
    if(Array.isArray(value))return JSON.stringify([...value].sort());
    if(["rlhPricePerTimeframe","paygTalkRate","paygTextRate","paygDataRate"].includes(key))return String(Number(value));
    return String(value);
  };
  return ordinaryCustomizationFields.some(key=>{
    if(!Object.hasOwn(values,key))return false;
    const value=key==="roamingCountries"&&values.roamingCoverage==="specificCountries"?values.selectedRoamingCountries??values[key]:values[key];
    return comparable(value,key)!==comparable(parent[key],key);
  });
}
