import {optionalClient} from "./optional-client";
import { GoogleGenAI } from "@google/genai";

// Using Replit AI Integrations for Gemini
const ai = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  },
}));

export async function generateCFOEstimate(planData: any) {
  // Extract data safely with defaults
  const dataAmount = planData.generalDataAmount || 0;
  const dataUnit = planData.generalDataUnit || 'GB';
  const price = planData.price || '0';
  const voiceType = planData.voiceType || 'NoVoice';
  const smsType = planData.smsType || 'NoSMS';
  const duration = planData.duration || 'CalendarMonth';
  const name = planData.name || 'Unnamed Plan';

  const prompt = `
As a telecom CFO analyst, analyze this plan configuration and provide ARPU estimates for a calendar month:

Plan Details:
- Name: ${name}
- Duration: ${duration}
- Price: $${price}
- Voice: ${voiceType} ${voiceType === 'Custom' ? `(${planData.voiceMinutes || 0} minutes, $${planData.voiceOverageRate || '0'}/min overage)` : ''}
- SMS: ${smsType} ${smsType === 'Custom' ? `(${planData.smsCount || 0} messages, $${planData.smsOverageRate || '0'}/msg overage)` : ''}
- Data: ${dataAmount}${dataUnit} ${planData.fupThreshold ? `(FUP at ${planData.fupThreshold}GB, then ${planData.fupSpeed})` : ''}
- Roaming: ${planData.enableRoaming ? `Enabled (${planData.roamingType || 'RoamLikeHome'})` : 'Disabled'}
- Tax Allocation: Data ${planData.dataTaxPercent || 100}%, Voice ${planData.voiceTaxPercent || 0}%, SMS ${planData.smsTaxPercent || 0}%

Calculate and return ONLY a JSON object with these estimates for a calendar month:

{
  "estimatedVoiceARPU": "X.XX",
  "estimatedTextARPU": "X.XX", 
  "estimatedDataARPU": "X.XX",
  "totalARPU": "X.XX",
  "homeNetworkPortion": "XX%",
  "roamingNetworkPortion": "XX%",
  "overallEvaluation": "Professional summary of the plan's viability and market positioning",
  "kpiAnalysis": "Detailed analysis of key metrics like revenue per GB, margin estimates, and competitiveness",
  "contextualInsights": "Observations about how this plan fits within typical consumer or enterprise segments",
  "missedConfigurations": [
    {
      "item": "Name of missed setting",
      "explanation": "Why this is critical for profitability or operations"
    }
  ],
  "analysis": "Brief explanation of the calculation methodology"
}

Consider typical usage patterns, overage scenarios, revenue distribution, and regulatory requirements. Identify if specific taxes, regulatory IDs, or network policies (like FUP or QCI) are missing but would be beneficial. Return valid JSON only, no markdown formatting.
`;

  try {
    const result = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [{ role: "user", parts: [{ text: prompt }] }],
    });
    
    const text = result.text || "";
    
    console.log('Raw AI response:', text);
    
    // More robust JSON extraction
    let cleanedText = text.trim();
    
    // Remove markdown code blocks
    cleanedText = cleanedText.replace(/```json\n?/gi, '').replace(/```\n?/g, '').trim();
    
    // Find JSON object in the response
    const jsonMatch = cleanedText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      cleanedText = jsonMatch[0];
    }
    
    console.log('Cleaned text:', cleanedText);
    
    const estimateData = JSON.parse(cleanedText);
    return estimateData;
  } catch (error) {
    console.error('Error generating CFO estimate:', error);
    console.error('Plan data received:', JSON.stringify(planData, null, 2));
    throw new Error('Failed to generate CFO estimate: ' + (error instanceof Error ? error.message : String(error)));
  }
}

export async function generateCampaignFromDescription(description: string) {
  const prompt = `
You are a telecom marketing campaign expert. Based on this natural language description, generate a structured campaign draft.

User's description: "${description}"

Generate a campaign configuration as a JSON object with these fields:
- name: A clear, actionable campaign name
- description: A brief summary of the campaign's purpose and goals
- type: One of "marketing", "informational", "regulatory_compliance", "operations"
- channel: One of "sms", "rcs", "email", "push", "in_app" (choose the most appropriate)
- content: The actual message/content for the campaign (ready to send). For SMS keep under 160 chars, for email write full HTML-friendly content.
- targetAudience: A description of who should receive this campaign (e.g. "All active subscribers", "Users on prepaid plans", "Subscribers with expiring plans in 7 days")
- suggestedSchedule: When to send this (e.g. "Immediately", "Next Monday at 9AM", "Weekly on Fridays")
- metadata: An object with additional AI-suggested fields:
  - estimatedReach: Estimated percentage of subscriber base
  - priority: "low" | "medium" | "high" | "urgent"
  - complianceNotes: Any regulatory considerations
  - suggestedFollowUp: A follow-up campaign idea

Return ONLY a valid JSON object, no markdown formatting or explanations.
`;

  try {
    const result = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [{ role: "user", parts: [{ text: prompt }] }],
    });

    const text = result.text || "";
    let cleanedText = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
    const jsonMatch = cleanedText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      cleanedText = jsonMatch[0];
    }
    return JSON.parse(cleanedText);
  } catch (error) {
    console.error('Error generating campaign with AI:', error);
    throw new Error('Failed to generate campaign with AI');
  }
}

// Allowed enum values for AI-generated plans. Anything outside these sets
// is dropped or coerced before the response is returned to the wizard so
// the form does not end up in an invalid state.
const PLAN_ENUMS = {
  eligibility: ["Individual", "Pooled", "Shared"],
  planClass: ["Base", "Booster"],
  recurrence: ["Subscription", "OneTime"],
  duration: ["CalendarMonth", "30Days", "7Days", "Year", "Custom"],
  gracePeriodType: ["1Day", "2Days", "1Week", "2Weeks", "Custom"],
  generalDataUnit: ["GB", "MB"],
  fupSpeed: ["256Kbps", "1Mbps", "2Mbps", "5Mbps"],
  voiceType: ["Custom", "Unlimited", "NoVoice"],
  smsType: ["Custom", "Unlimited", "NoSMS"],
  roamingType: ["RoamLikeHome", "PAYG", "None"],
} as const;

const URL_REGEX = /https?:\/\/[^\s)<>"']+/i;
const MAX_FETCH_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 8000;
const MAX_EXTRACTED_CHARS = 6000;

async function fetchUrlText(
  url: string,
): Promise<{ text: string | null; error: string | null }> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { "User-Agent": "OXIO-PlanWizard/1.0" },
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { text: null, error: `URL returned HTTP ${res.status}` };
    }
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (!ct.includes("text/html") && !ct.includes("text/plain") && !ct.includes("application/xhtml")) {
      return { text: null, error: `Unsupported content-type ${ct || "unknown"}` };
    }
    const reader = res.body?.getReader();
    if (!reader) return { text: null, error: "Empty response body" };
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        received += value.byteLength;
        if (received > MAX_FETCH_BYTES) {
          try { await reader.cancel(); } catch {}
          break;
        }
        chunks.push(value);
      }
    }
    const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    const raw = buf.toString("utf-8");
    const stripped = raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, " ")
      .trim();
    if (!stripped) return { text: null, error: "No readable text found at URL" };
    return { text: stripped.slice(0, MAX_EXTRACTED_CHARS), error: null };
  } catch (e: any) {
    const msg = e?.name === "AbortError" ? "URL fetch timed out" : (e?.message || "Failed to fetch URL");
    return { text: null, error: msg };
  }
}

function pickEnum<T extends readonly string[]>(
  value: unknown,
  allowed: T,
): T[number] | undefined {
  if (typeof value !== "string") return undefined;
  const match = allowed.find((v) => v.toLowerCase() === value.toLowerCase());
  return match;
}

function normalizePlan(input: any): Record<string, any> | null {
  if (!input || typeof input !== "object") return null;
  const out: Record<string, any> = { ...input };
  for (const [field, allowed] of Object.entries(PLAN_ENUMS)) {
    if (out[field] !== undefined) {
      const matched = pickEnum(out[field], allowed as readonly string[]);
      if (matched) out[field] = matched;
      else delete out[field];
    }
  }
  // Coerce common numeric/string mismatches.
  if (out.price !== undefined && out.price !== null) out.price = String(out.price);
  if (out.overageCharges !== undefined && out.overageCharges !== null) out.overageCharges = String(out.overageCharges);
  if (out.voiceOverageRate !== undefined && out.voiceOverageRate !== null) out.voiceOverageRate = String(out.voiceOverageRate);
  if (out.smsOverageRate !== undefined && out.smsOverageRate !== null) out.smsOverageRate = String(out.smsOverageRate);
  if (typeof out.generalDataAmount === "number") out.generalDataAmount = String(out.generalDataAmount);
  if (typeof out.voiceMinutes === "number") out.voiceMinutes = String(out.voiceMinutes);
  if (typeof out.smsCount === "number") out.smsCount = String(out.smsCount);
  if (Array.isArray(out.countries) && !out.country) {
    out.country = out.countries;
    delete out.countries;
  }
  if (typeof out.country === "string") out.country = [out.country];
  return out;
}

export async function generatePlanFromDescription(description: string) {
  const urlMatch = description.match(URL_REGEX);
  let urlText: string | null = null;
  let urlError: string | null = null;
  let sourceUrl: string | null = null;
  if (urlMatch) {
    sourceUrl = urlMatch[0];
    const fetched = await fetchUrlText(sourceUrl);
    urlText = fetched.text;
    urlError = fetched.error;
  }

  const sourceContext = urlText
    ? `\n\nReference article fetched from ${sourceUrl}:\n"""\n${urlText}\n"""\n`
    : "";

  const prompt = `
You are configuring telecommunications plans for an MVNO.

Admin instruction: "${description}"
${sourceContext}
Return JSON of the shape:
{
  "plans": [ { ...planFields } ]
}

If the reference clearly describes a base plan PLUS one or more add-ons / boosters (e.g. extra data pack, international booster), emit them as SEPARATE entries in the plans array. The first entry MUST be the primary Base plan. Boosters use planClass="Booster". If only one plan is described, return a single-entry array.

Each plan object should populate as many of these fields as the source/instruction supports:
- name (catchy plan name)
- description (1-2 sentence summary)
- eligibility: "Individual" | "Pooled" | "Shared"
- externalSku, fccUniquePlanId (realistic-looking codes)
- country: array of country names (e.g. ["United States"])
- planClass: "Base" | "Booster"
- recurrence: "Subscription" | "OneTime"
- duration: "CalendarMonth" | "30Days" | "7Days" | "Year" | "Custom"
- gracePeriodType: "1Day" | "2Days" | "1Week" | "2Weeks" | "Custom"
- generalDataAmount (number, in chosen unit), generalDataUnit: "GB" | "MB"
- enableHotspot, enableDataSharing (booleans)
- fupThreshold (number), fupSpeed: "256Kbps" | "1Mbps" | "2Mbps" | "5Mbps"
- overageCharges (string, per GB)
- voiceType: "Custom" | "Unlimited", voiceMinutes (number), voiceOverageRate (string), markVoiceUnlimited (bool)
- smsType: "Custom" | "Unlimited", smsCount (number), smsOverageRate (string), markSmsUnlimited (bool)
- price (string monthly price), currency: "USD", taxIncluded (bool)
- enableRoaming (bool), roamingType: "RoamLikeHome" | "PAYG" | "None"

Reflect any pricing, data caps, voice/SMS allowances, and roaming details that appear in the reference article. Do NOT invent prices if the source provides them. Return ONLY the JSON object, no markdown or commentary.
`;

  let text = "";
  try {
    const result = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [{ role: "user", parts: [{ text: prompt }] }],
    });
    text = result.text || "";
  } catch (error: any) {
    console.error("Error generating plan with AI:", error);
    throw new Error(error?.message ? `AI request failed: ${error.message}` : "AI request failed");
  }

  const cleaned = text.replace(/```json\n?/gi, "").replace(/```\n?/g, "").trim();
  let parsed: any;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    // Try to recover a JSON object from any surrounding prose.
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try { parsed = JSON.parse(match[0]); } catch {}
    }
    if (!parsed) {
      throw new Error("AI returned an invalid response. Please try again.");
    }
  }

  let plansArr: any[];
  if (Array.isArray(parsed?.plans)) plansArr = parsed.plans;
  else if (Array.isArray(parsed)) plansArr = parsed;
  else plansArr = [parsed];

  const plans = plansArr.map(normalizePlan).filter((p): p is Record<string, any> => !!p);
  if (plans.length === 0) {
    throw new Error("AI did not return any usable plans. Please try again.");
  }

  return {
    plans,
    sourceUrl,
    urlError,
  };
}

