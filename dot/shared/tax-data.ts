export interface StateTax {
  name: string;
  rate: number;
  outrightFee: number;
  appliesToData: number;
  appliesToAccess: number;
  appliesToVoice: number;
  appliesToIldVoice: number;
  appliesToSms: number;
}

export interface StateTaxData {
  taxes: StateTax[];
  totalTransactionTax: number;
}

export interface TaxEstimationInput {
  state: string;
  arpu: number;
  dataArpuPercent: number;
  accessArpuPercent: number;
  voiceArpuPercent: number;
  ildVoiceArpuPercent: number;
  smsArpuPercent: number;
}

export interface TaxEstimationResult {
  state: string;
  totalArpu: number;
  arpuBreakdown: {
    dataArpu: number;
    accessArpu: number;
    voiceArpu: number;
    ildVoiceArpu: number;
    smsArpu: number;
  };
  taxBreakdown: {
    flatFees: number;
    accessTaxes: number;
    voiceTaxes: number;
    ildVoiceTaxes: number;
    dataTaxes: number;
    smsTaxes: number;
  };
  totalCommunicationTax: number;
  effectiveTaxRate: number;
  taxDetails: Array<{
    name: string;
    amount: number;
    type: "flat" | "percentage";
  }>;
}

export const US_STATE_ABBREVIATIONS: Record<string, string> = {
  "Alabama": "AL",
  "Alaska": "AK",
  "Arizona": "AZ",
  "Arkansas": "AR",
  "California": "CA",
  "Colorado": "CO",
  "Connecticut": "CT",
  "Delaware": "DE",
  "District of Columbia": "DC",
  "Florida": "FL",
  "Georgia": "GA",
  "Hawaii": "HI",
  "Idaho": "ID",
  "Illinois": "IL",
  "Indiana": "IN",
  "Iowa": "IA",
  "Kansas": "KS",
  "Kentucky": "KY",
  "Louisiana": "LA",
  "Maine": "ME",
  "Maryland": "MD",
  "Massachusetts": "MA",
  "Michigan": "MI",
  "Minnesota": "MN",
  "Mississippi": "MS",
  "Missouri": "MO",
  "Montana": "MT",
  "Nebraska": "NE",
  "Nevada": "NV",
  "New Hampshire": "NH",
  "New Jersey": "NJ",
  "New Mexico": "NM",
  "New York": "NY",
  "North Carolina": "NC",
  "North Dakota": "ND",
  "Ohio": "OH",
  "Oklahoma": "OK",
  "Oregon": "OR",
  "Pennsylvania": "PA",
  "Rhode Island": "RI",
  "South Carolina": "SC",
  "South Dakota": "SD",
  "Tennessee": "TN",
  "Texas": "TX",
  "Utah": "UT",
  "Vermont": "VT",
  "Virginia": "VA",
  "Washington": "WA",
  "West Virginia": "WV",
  "Wisconsin": "WI",
  "Wyoming": "WY"
};

export const stateTaxData: Record<string, StateTaxData> = {
  "Alabama": {
    taxes: [
      { name: "State sales tax", rate: 0.04, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.04, appliesToVoice: 0, appliesToIldVoice: 0.04, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.05, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.05, appliesToVoice: 0, appliesToIldVoice: 0.05, appliesToSms: 0 },
      { name: "State USF", rate: 0.0055, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0055, appliesToVoice: 0, appliesToIldVoice: 0.0055, appliesToSms: 0 },
      { name: "911 tax", rate: 0, outrightFee: 1.86, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.86,
  },
  "Alaska": {
    taxes: [
      { name: "Local sales tax", rate: 0.018, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.018, appliesToVoice: 0, appliesToIldVoice: 0.018, appliesToSms: 0 },
      { name: "State USF", rate: 0.0089, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0089, appliesToVoice: 0, appliesToIldVoice: 0.0089, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 2.00, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 2.00,
  },
  "Arizona": {
    taxes: [
      { name: "Transaction privilege tax", rate: 0.056, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.056, appliesToVoice: 0, appliesToIldVoice: 0.056, appliesToSms: 0 },
      { name: "Local TPT", rate: 0.028, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.028, appliesToVoice: 0, appliesToIldVoice: 0.028, appliesToSms: 0 },
      { name: "State USF", rate: 0.0042, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0042, appliesToVoice: 0, appliesToIldVoice: 0.0042, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.80, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.80,
  },
  "Arkansas": {
    taxes: [
      { name: "State sales tax", rate: 0.065, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.065, appliesToVoice: 0, appliesToIldVoice: 0.065, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.03, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.03, appliesToVoice: 0, appliesToIldVoice: 0.03, appliesToSms: 0 },
      { name: "State USF", rate: 0.007, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.007, appliesToVoice: 0, appliesToIldVoice: 0.007, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.65, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.65,
  },
  "California": {
    taxes: [
      { name: "State sales tax", rate: 0.0725, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0725, appliesToVoice: 0, appliesToIldVoice: 0.0725, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.025, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.025, appliesToVoice: 0, appliesToIldVoice: 0.025, appliesToSms: 0 },
      { name: "CA PUC surcharge", rate: 0.0056, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0056, appliesToVoice: 0.0056, appliesToIldVoice: 0.0056, appliesToSms: 0 },
      { name: "CA Teleconnect Fund", rate: 0.0108, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.0108, appliesToIldVoice: 0.0108, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.80, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.80,
  },
  "Colorado": {
    taxes: [
      { name: "State sales tax", rate: 0.029, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.029, appliesToVoice: 0, appliesToIldVoice: 0.029, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.047, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.047, appliesToVoice: 0, appliesToIldVoice: 0.047, appliesToSms: 0 },
      { name: "HUTF fee", rate: 0, outrightFee: 0.50, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.38, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.88,
  },
  "Connecticut": {
    taxes: [
      { name: "State sales tax", rate: 0.0635, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0635, appliesToVoice: 0, appliesToIldVoice: 0.0635, appliesToSms: 0 },
      { name: "CT USF", rate: 0.0564, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.0564, appliesToIldVoice: 0.0564, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.75, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.75,
  },
  "Delaware": {
    taxes: [
      { name: "State USF", rate: 0.005, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.005, appliesToVoice: 0, appliesToIldVoice: 0.005, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.60, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.60,
  },
  "District of Columbia": {
    taxes: [
      { name: "DC sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "DC telecom tax", rate: 0.11, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.11, appliesToIldVoice: 0.11, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.76, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.76,
  },
  "Florida": {
    taxes: [
      { name: "State sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.012, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.012, appliesToVoice: 0, appliesToIldVoice: 0.012, appliesToSms: 0 },
      { name: "Communications services tax", rate: 0.072, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.072, appliesToIldVoice: 0.072, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.40, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.40,
  },
  "Georgia": {
    taxes: [
      { name: "State sales tax", rate: 0.04, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.04, appliesToVoice: 0, appliesToIldVoice: 0.04, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.038, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.038, appliesToVoice: 0, appliesToIldVoice: 0.038, appliesToSms: 0 },
      { name: "State USF", rate: 0.0062, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0062, appliesToVoice: 0, appliesToIldVoice: 0.0062, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.50, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.50,
  },
  "Hawaii": {
    taxes: [
      { name: "General excise tax", rate: 0.04, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.04, appliesToVoice: 0.04, appliesToIldVoice: 0.04, appliesToSms: 0 },
      { name: "County surcharge", rate: 0.005, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.005, appliesToVoice: 0.005, appliesToIldVoice: 0.005, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.27, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.27,
  },
  "Idaho": {
    taxes: [
      { name: "State sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "State USF", rate: 0.0072, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0072, appliesToVoice: 0, appliesToIldVoice: 0.0072, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.00, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.00,
  },
  "Illinois": {
    taxes: [
      { name: "State sales tax", rate: 0.0625, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0625, appliesToVoice: 0, appliesToIldVoice: 0.0625, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.045, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.045, appliesToVoice: 0, appliesToIldVoice: 0.045, appliesToSms: 0 },
      { name: "Telecom excise tax", rate: 0.07, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.07, appliesToIldVoice: 0.07, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.50, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.50,
  },
  "Indiana": {
    taxes: [
      { name: "State sales tax", rate: 0.07, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.07, appliesToVoice: 0, appliesToIldVoice: 0.07, appliesToSms: 0 },
      { name: "State USF", rate: 0.0048, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0048, appliesToVoice: 0, appliesToIldVoice: 0.0048, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.00, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.00,
  },
  "Iowa": {
    taxes: [
      { name: "State sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "Local option tax", rate: 0.01, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.01, appliesToVoice: 0, appliesToIldVoice: 0.01, appliesToSms: 0 },
      { name: "State USF", rate: 0.0112, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0112, appliesToVoice: 0, appliesToIldVoice: 0.0112, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.00, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.00,
  },
  "Kansas": {
    taxes: [
      { name: "State sales tax", rate: 0.065, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.065, appliesToVoice: 0, appliesToIldVoice: 0.065, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.028, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.028, appliesToVoice: 0, appliesToIldVoice: 0.028, appliesToSms: 0 },
      { name: "State USF", rate: 0.063, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.063, appliesToIldVoice: 0.063, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.53, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.53,
  },
  "Kentucky": {
    taxes: [
      { name: "State sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "State gross revenues tax", rate: 0.03, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.03, appliesToIldVoice: 0.03, appliesToSms: 0 },
      { name: "State USF", rate: 0.0131, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0131, appliesToVoice: 0, appliesToIldVoice: 0.0131, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.70, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.70,
  },
  "Louisiana": {
    taxes: [
      { name: "State sales tax", rate: 0.0445, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0445, appliesToVoice: 0, appliesToIldVoice: 0.0445, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.055, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.055, appliesToVoice: 0, appliesToIldVoice: 0.055, appliesToSms: 0 },
      { name: "State USF", rate: 0.0035, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0035, appliesToVoice: 0, appliesToIldVoice: 0.0035, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.85, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.85,
  },
  "Maine": {
    taxes: [
      { name: "State sales tax", rate: 0.055, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.055, appliesToVoice: 0, appliesToIldVoice: 0.055, appliesToSms: 0 },
      { name: "State USF", rate: 0.0046, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0046, appliesToVoice: 0, appliesToIldVoice: 0.0046, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.45, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.45,
  },
  "Maryland": {
    taxes: [
      { name: "State sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "State USF", rate: 0.004, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.004, appliesToVoice: 0, appliesToIldVoice: 0.004, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.00, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.00,
  },
  "Massachusetts": {
    taxes: [
      { name: "State sales tax", rate: 0.0625, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0625, appliesToVoice: 0, appliesToIldVoice: 0.0625, appliesToSms: 0 },
      { name: "State USF", rate: 0.005, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.005, appliesToVoice: 0, appliesToIldVoice: 0.005, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.00, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.00,
  },
  "Michigan": {
    taxes: [
      { name: "State sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "State USF", rate: 0.0036, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0036, appliesToVoice: 0, appliesToIldVoice: 0.0036, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.25, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.25,
  },
  "Minnesota": {
    taxes: [
      { name: "State sales tax", rate: 0.06875, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06875, appliesToVoice: 0, appliesToIldVoice: 0.06875, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.02, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.02, appliesToVoice: 0, appliesToIldVoice: 0.02, appliesToSms: 0 },
      { name: "Telecom access surcharge", rate: 0.0075, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.0075, appliesToIldVoice: 0.0075, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.08, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.08,
  },
  "Mississippi": {
    taxes: [
      { name: "State sales tax", rate: 0.07, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.07, appliesToVoice: 0, appliesToIldVoice: 0.07, appliesToSms: 0 },
      { name: "State USF", rate: 0.004, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.004, appliesToVoice: 0, appliesToIldVoice: 0.004, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.00, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.00,
  },
  "Missouri": {
    taxes: [
      { name: "State sales tax", rate: 0.04225, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.04225, appliesToVoice: 0, appliesToIldVoice: 0.04225, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.045, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.045, appliesToVoice: 0, appliesToIldVoice: 0.045, appliesToSms: 0 },
      { name: "State USF", rate: 0.009, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.009, appliesToVoice: 0, appliesToIldVoice: 0.009, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.75, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.75,
  },
  "Montana": {
    taxes: [
      { name: "State USF", rate: 0.0088, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0088, appliesToVoice: 0, appliesToIldVoice: 0.0088, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.00, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.00,
  },
  "Nebraska": {
    taxes: [
      { name: "State sales tax", rate: 0.055, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.055, appliesToVoice: 0, appliesToIldVoice: 0.055, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.02, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.02, appliesToVoice: 0, appliesToIldVoice: 0.02, appliesToSms: 0 },
      { name: "State USF", rate: 0.0634, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.0634, appliesToIldVoice: 0.0634, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.70, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.70,
  },
  "Nevada": {
    taxes: [
      { name: "State sales tax", rate: 0.0685, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0685, appliesToVoice: 0, appliesToIldVoice: 0.0685, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.0146, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0146, appliesToVoice: 0, appliesToIldVoice: 0.0146, appliesToSms: 0 },
      { name: "State USF", rate: 0.004, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.004, appliesToVoice: 0, appliesToIldVoice: 0.004, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.25, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.25,
  },
  "New Hampshire": {
    taxes: [
      { name: "Communications services tax", rate: 0.07, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.07, appliesToIldVoice: 0.07, appliesToSms: 0 },
      { name: "State USF", rate: 0.0044, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0044, appliesToVoice: 0, appliesToIldVoice: 0.0044, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.75, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.75,
  },
  "New Jersey": {
    taxes: [
      { name: "State sales tax", rate: 0.06625, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06625, appliesToVoice: 0, appliesToIldVoice: 0.06625, appliesToSms: 0 },
      { name: "Telecom excise tax", rate: 0.028, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.028, appliesToIldVoice: 0.028, appliesToSms: 0 },
      { name: "State USF", rate: 0.0049, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0049, appliesToVoice: 0, appliesToIldVoice: 0.0049, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.90, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.90,
  },
  "New Mexico": {
    taxes: [
      { name: "Gross receipts tax", rate: 0.05125, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.05125, appliesToVoice: 0, appliesToIldVoice: 0.05125, appliesToSms: 0 },
      { name: "Local GRT", rate: 0.028, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.028, appliesToVoice: 0, appliesToIldVoice: 0.028, appliesToSms: 0 },
      { name: "State USF", rate: 0.0086, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0086, appliesToVoice: 0, appliesToIldVoice: 0.0086, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.51, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.51,
  },
  "New York": {
    taxes: [
      { name: "State sales tax", rate: 0.04, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.04, appliesToVoice: 0, appliesToIldVoice: 0.04, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.045, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.045, appliesToVoice: 0, appliesToIldVoice: 0.045, appliesToSms: 0 },
      { name: "MTA surcharge", rate: 0.00375, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.00375, appliesToVoice: 0, appliesToIldVoice: 0.00375, appliesToSms: 0 },
      { name: "State USF", rate: 0.0048, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0048, appliesToVoice: 0, appliesToIldVoice: 0.0048, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.20, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.20,
  },
  "North Carolina": {
    taxes: [
      { name: "State sales tax", rate: 0.0475, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0475, appliesToVoice: 0, appliesToIldVoice: 0.0475, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.0225, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0225, appliesToVoice: 0, appliesToIldVoice: 0.0225, appliesToSms: 0 },
      { name: "State USF", rate: 0.005, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.005, appliesToVoice: 0, appliesToIldVoice: 0.005, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.60, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.60,
  },
  "North Dakota": {
    taxes: [
      { name: "State sales tax", rate: 0.05, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.05, appliesToVoice: 0, appliesToIldVoice: 0.05, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.025, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.025, appliesToVoice: 0, appliesToIldVoice: 0.025, appliesToSms: 0 },
      { name: "State USF", rate: 0.0065, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0065, appliesToVoice: 0, appliesToIldVoice: 0.0065, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.00, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.00,
  },
  "Ohio": {
    taxes: [
      { name: "State sales tax", rate: 0.0575, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0575, appliesToVoice: 0, appliesToIldVoice: 0.0575, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.0175, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0175, appliesToVoice: 0, appliesToIldVoice: 0.0175, appliesToSms: 0 },
      { name: "Municipal telecom tax", rate: 0.05, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.05, appliesToIldVoice: 0.05, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.25, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.25,
  },
  "Oklahoma": {
    taxes: [
      { name: "State sales tax", rate: 0.045, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.045, appliesToVoice: 0, appliesToIldVoice: 0.045, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.048, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.048, appliesToVoice: 0, appliesToIldVoice: 0.048, appliesToSms: 0 },
      { name: "State USF", rate: 0.022, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.022, appliesToIldVoice: 0.022, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.75, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.75,
  },
  "Oregon": {
    taxes: [
      { name: "State USF", rate: 0.085, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.085, appliesToIldVoice: 0.085, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.75, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.75,
  },
  "Pennsylvania": {
    taxes: [
      { name: "State sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.02, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.02, appliesToVoice: 0, appliesToIldVoice: 0.02, appliesToSms: 0 },
      { name: "PA gross receipts tax", rate: 0.05, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.05, appliesToIldVoice: 0.05, appliesToSms: 0 },
      { name: "State USF", rate: 0.0062, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0062, appliesToVoice: 0, appliesToIldVoice: 0.0062, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.65, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.65,
  },
  "Rhode Island": {
    taxes: [
      { name: "State sales tax", rate: 0.07, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.07, appliesToVoice: 0, appliesToIldVoice: 0.07, appliesToSms: 0 },
      { name: "State USF", rate: 0.004, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.004, appliesToVoice: 0, appliesToIldVoice: 0.004, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.26, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.26,
  },
  "South Carolina": {
    taxes: [
      { name: "State sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.03, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.03, appliesToVoice: 0, appliesToIldVoice: 0.03, appliesToSms: 0 },
      { name: "State USF", rate: 0.0038, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0038, appliesToVoice: 0, appliesToIldVoice: 0.0038, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.62, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.62,
  },
  "South Dakota": {
    taxes: [
      { name: "State sales tax", rate: 0.042, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.042, appliesToVoice: 0, appliesToIldVoice: 0.042, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.02, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.02, appliesToVoice: 0, appliesToIldVoice: 0.02, appliesToSms: 0 },
      { name: "Gross receipts tax", rate: 0.04, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.04, appliesToIldVoice: 0.04, appliesToSms: 0 },
      { name: "State USF", rate: 0.012, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.012, appliesToVoice: 0, appliesToIldVoice: 0.012, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.25, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.25,
  },
  "Tennessee": {
    taxes: [
      { name: "State sales tax", rate: 0.07, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.07, appliesToVoice: 0, appliesToIldVoice: 0.07, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.0275, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0275, appliesToVoice: 0, appliesToIldVoice: 0.0275, appliesToSms: 0 },
      { name: "State USF", rate: 0.004, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.004, appliesToVoice: 0, appliesToIldVoice: 0.004, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.16, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.16,
  },
  "Texas": {
    taxes: [
      { name: "State sales tax", rate: 0.0625, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0625, appliesToVoice: 0, appliesToIldVoice: 0.0625, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.02, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.02, appliesToVoice: 0, appliesToIldVoice: 0.02, appliesToSms: 0 },
      { name: "State USF", rate: 0.034, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.034, appliesToIldVoice: 0.034, appliesToSms: 0 },
      { name: "Municipal fees", rate: 0.04, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.04, appliesToIldVoice: 0.04, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.50, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.50,
  },
  "Utah": {
    taxes: [
      { name: "State sales tax", rate: 0.061, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.061, appliesToVoice: 0, appliesToIldVoice: 0.061, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.024, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.024, appliesToVoice: 0, appliesToIldVoice: 0.024, appliesToSms: 0 },
      { name: "State USF", rate: 0.0087, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0087, appliesToVoice: 0, appliesToIldVoice: 0.0087, appliesToSms: 0 },
      { name: "Municipal telecom tax", rate: 0.035, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.035, appliesToIldVoice: 0.035, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.71, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.71,
  },
  "Vermont": {
    taxes: [
      { name: "State sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "Local option tax", rate: 0.01, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.01, appliesToVoice: 0, appliesToIldVoice: 0.01, appliesToSms: 0 },
      { name: "VT USF", rate: 0.023, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.023, appliesToIldVoice: 0.023, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.62, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.62,
  },
  "Virginia": {
    taxes: [
      { name: "State sales tax", rate: 0.053, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.053, appliesToVoice: 0, appliesToIldVoice: 0.053, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.01, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.01, appliesToVoice: 0, appliesToIldVoice: 0.01, appliesToSms: 0 },
      { name: "VA telecom tax", rate: 0.05, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.05, appliesToIldVoice: 0.05, appliesToSms: 0 },
      { name: "State USF", rate: 0.004, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.004, appliesToVoice: 0, appliesToIldVoice: 0.004, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.75, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.75,
  },
  "Washington": {
    taxes: [
      { name: "State sales tax", rate: 0.065, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.065, appliesToVoice: 0, appliesToIldVoice: 0.065, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.038, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.038, appliesToVoice: 0, appliesToIldVoice: 0.038, appliesToSms: 0 },
      { name: "State utility tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.06, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "State USF", rate: 0.0069, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0069, appliesToVoice: 0, appliesToIldVoice: 0.0069, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.95, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.95,
  },
  "West Virginia": {
    taxes: [
      { name: "State sales tax", rate: 0.06, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.06, appliesToVoice: 0, appliesToIldVoice: 0.06, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.01, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.01, appliesToVoice: 0, appliesToIldVoice: 0.01, appliesToSms: 0 },
      { name: "State USF", rate: 0.041, outrightFee: 0, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0.041, appliesToIldVoice: 0.041, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 1.00, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 1.00,
  },
  "Wisconsin": {
    taxes: [
      { name: "State sales tax", rate: 0.05, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.05, appliesToVoice: 0, appliesToIldVoice: 0.05, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.005, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.005, appliesToVoice: 0, appliesToIldVoice: 0.005, appliesToSms: 0 },
      { name: "State USF", rate: 0.0019, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.0019, appliesToVoice: 0, appliesToIldVoice: 0.0019, appliesToSms: 0 },
      { name: "911 surcharge", rate: 0, outrightFee: 0.75, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.75,
  },
  "Wyoming": {
    taxes: [
      { name: "State sales tax", rate: 0.04, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.04, appliesToVoice: 0, appliesToIldVoice: 0.04, appliesToSms: 0 },
      { name: "Local sales tax", rate: 0.015, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.02, appliesToVoice: 0, appliesToIldVoice: 0.02, appliesToSms: 0 },
      { name: "TRS", rate: 0.1, outrightFee: 0.25, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
      { name: "USF", rate: 0.011951, outrightFee: 0, appliesToData: 0, appliesToAccess: 0.01195, appliesToVoice: 0, appliesToIldVoice: 0.01195, appliesToSms: 0 },
      { name: "911 tax", rate: 0.75, outrightFee: 0.75, appliesToData: 0, appliesToAccess: 0, appliesToVoice: 0, appliesToIldVoice: 0, appliesToSms: 0 },
    ],
    totalTransactionTax: 0.916951,
  },
};

export const US_STATES = Object.keys(stateTaxData);

export function calculateTaxEstimation(input: TaxEstimationInput): TaxEstimationResult {
  const { arpu, dataArpuPercent, accessArpuPercent, voiceArpuPercent, ildVoiceArpuPercent, smsArpuPercent } = input;

  const dataArpu = arpu * (dataArpuPercent / 100);
  const accessArpu = arpu * (accessArpuPercent / 100);
  const voiceArpu = arpu * (voiceArpuPercent / 100);
  const ildVoiceArpu = arpu * (ildVoiceArpuPercent / 100);
  const smsArpu = arpu * (smsArpuPercent / 100);

  const isZeroTaxAllocation = (voiceArpuPercent === 0 || !voiceArpuPercent) && 
                              (ildVoiceArpuPercent === 0 || !ildVoiceArpuPercent);

  if (isZeroTaxAllocation) {
    return {
      state: input.state,
      totalArpu: input.arpu,
      arpuBreakdown: {
        dataArpu: Math.round(dataArpu * 100) / 100,
        accessArpu: Math.round(accessArpu * 100) / 100,
        voiceArpu: Math.round(voiceArpu * 100) / 100,
        ildVoiceArpu: Math.round(ildVoiceArpu * 100) / 100,
        smsArpu: Math.round(smsArpu * 100) / 100,
      },
      taxBreakdown: {
        flatFees: 0,
        accessTaxes: 0,
        voiceTaxes: 0,
        ildVoiceTaxes: 0,
        dataTaxes: 0,
        smsTaxes: 0,
      },
      totalCommunicationTax: 0,
      effectiveTaxRate: 0,
      taxDetails: [
        { name: "911 (Flat Fee)", amount: 0, type: "flat" },
        { name: "988 (Flat Fee)", amount: 0, type: "flat" },
        { name: "State Telecom Tax", amount: 0, type: "percentage" }
      ],
    };
  }

  const stateData = stateTaxData[input.state];

  let flatFees = 0;
  let accessTaxes = 0;
  let voiceTaxes = 0;
  let ildVoiceTaxes = 0;
  let dataTaxes = 0;
  let smsTaxes = 0;

  const taxDetails: Array<{ name: string; amount: number; type: "flat" | "percentage" }> = [];

  if (stateData) {
    for (const tax of stateData.taxes) {
      if (tax.outrightFee > 0) {
        flatFees += tax.outrightFee;
        taxDetails.push({ name: tax.name, amount: tax.outrightFee, type: "flat" });
      }

      if (tax.appliesToData > 0) {
        const taxAmount = dataArpu * tax.appliesToData;
        dataTaxes += taxAmount;
        if (taxAmount > 0) {
          taxDetails.push({ name: `${tax.name} (Data)`, amount: taxAmount, type: "percentage" });
        }
      }

      if (tax.appliesToAccess > 0) {
        const taxAmount = accessArpu * tax.appliesToAccess;
        accessTaxes += taxAmount;
        if (taxAmount > 0) {
          taxDetails.push({ name: `${tax.name} (Access)`, amount: taxAmount, type: "percentage" });
        }
      }

      if (tax.appliesToVoice > 0) {
        const taxAmount = voiceArpu * tax.appliesToVoice;
        voiceTaxes += taxAmount;
        if (taxAmount > 0) {
          taxDetails.push({ name: `${tax.name} (Voice)`, amount: taxAmount, type: "percentage" });
        }
      }

      if (tax.appliesToIldVoice > 0) {
        const taxAmount = ildVoiceArpu * tax.appliesToIldVoice;
        ildVoiceTaxes += taxAmount;
        if (taxAmount > 0) {
          taxDetails.push({ name: `${tax.name} (ILD Voice)`, amount: taxAmount, type: "percentage" });
        }
      }

      if (tax.appliesToSms > 0) {
        const taxAmount = smsArpu * tax.appliesToSms;
        smsTaxes += taxAmount;
        if (taxAmount > 0) {
          taxDetails.push({ name: `${tax.name} (SMS)`, amount: taxAmount, type: "percentage" });
        }
      }
    }
  }

  const totalCommunicationTax = flatFees + accessTaxes + voiceTaxes + ildVoiceTaxes + dataTaxes + smsTaxes;
  const effectiveTaxRate = arpu > 0 ? (totalCommunicationTax / arpu) * 100 : 0;

  return {
    state: input.state,
    totalArpu: arpu,
    arpuBreakdown: {
      dataArpu: Math.round(dataArpu * 100) / 100,
      accessArpu: Math.round(accessArpu * 100) / 100,
      voiceArpu: Math.round(voiceArpu * 100) / 100,
      ildVoiceArpu: Math.round(ildVoiceArpu * 100) / 100,
      smsArpu: Math.round(smsArpu * 100) / 100,
    },
    taxBreakdown: {
      flatFees: Math.round(flatFees * 100) / 100,
      accessTaxes: Math.round(accessTaxes * 100) / 100,
      voiceTaxes: Math.round(voiceTaxes * 100) / 100,
      ildVoiceTaxes: Math.round(ildVoiceTaxes * 100) / 100,
      dataTaxes: Math.round(dataTaxes * 100) / 100,
      smsTaxes: Math.round(smsTaxes * 100) / 100,
    },
    totalCommunicationTax: Math.round(totalCommunicationTax * 100) / 100,
    effectiveTaxRate: Math.round(effectiveTaxRate * 100) / 100,
    taxDetails,
  };
}
