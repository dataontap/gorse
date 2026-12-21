import type { BusinessPlanInputs } from "./business-plan-engine";

export const DEFAULT_STAGES = [
  { name: "Pre-Launch", startMonthOffset: 0 },
  { name: "Soft Launch", startMonthOffset: 3 },
  { name: "Growth", startMonthOffset: 9 },
  { name: "Scale", startMonthOffset: 24 },
];

const BASE_INPUTS: BusinessPlanInputs = {
  country: "USA",
  launchMonth: "2025-07",
  yearsOfOperation: 5,
  stages: DEFAULT_STAGES,

  populationBOP: 340_000_000,
  targetMarketPct: 15,
  populationGrowthPct: 0.5,
  devicesCompatibilityPct: 85,
  serviceCompatibilityPct: 90,

  newMemberAdditionsBase: 500,
  newMemberGrowthPct: 5,
  wirelessConversionPct: 30,
  existingMembersActivatingWirelessPct: 1,
  wirelessChurnPct: 3,
  vasChurnPct: 2,

  mix30Basic: 30,
  mix30Full: 40,
  mix365Basic: 15,
  mix365Full: 15,
  wirelessAddOnPct: 20,
  wirelessAddOnFee: 5,

  basic30Price: 15,
  full30Price: 25,
  basic365Price: 12,
  full365Price: 20,

  avgDataUsageMB: 8192,
  dataPricePerGB: 8,
  dataWholesaleCostPerGB: 5,

  basic30Cost: 5,
  full30Cost: 8,
  basic365Cost: 4,
  full365Cost: 7,

  hardwarePurchaseRatePct: 3,
  hardwareAvgRevenue: 150,
  hardwareMarginPct: 15,
  thirdPartySubRatePct: 5,
  thirdPartySubAvgRevenue: 8,
  thirdPartySubMarginPct: 20,
  repairPurchaseRatePct: 2,
  repairAvgRevenue: 60,
  repairMarginPct: 30,
  tradeInRatePct: 1.5,
  tradeInAvgRevenue: 80,
  tradeInMarginPct: 10,
  p2pUpgradeRatePct: 1,
  p2pUpgradeAvgRevenue: 200,
  p2pUpgradeMarginPct: 5,

  platformCostPerMember: 0.5,
  softwareSupportCostPerSubscriber: 1.5,
  supportOtherCostPerSubscriber: 0.5,
  hostNetworkCostPerSub: 2,
  paymentProcessingFeePct: 2.5,
  acquisitionCostPerSubscriber: 25,
  acquisitionCostPerMember: 5,

  employeeOpexByStage: [15000, 30000, 60000, 120000],
  saasMonthly: 2000,
  cloudMonthly: 3000,
  nlpAiMonthly: 500,
  emailMonthly: 200,
  otherSubsMonthly: 500,
  prMarketingMonthly: 5000,
  accountingMonthly: 2000,
  externalLegalMonthly: 3000,
  officeRentMonthly: 4000,
  otherOfficeMonthly: 1000,
  oneTimeEmployeeSetupCost: 5000,

  capexByStage: [
    { frontend: 50000, backend: 80000, sim: 30000, other: 20000 },
    { frontend: 30000, backend: 50000, sim: 20000, other: 10000 },
    { frontend: 20000, backend: 30000, sim: 10000, other: 10000 },
    { frontend: 10000, backend: 20000, sim: 5000, other: 5000 },
  ],
  minimumCapexLaunch: 100000,

  debtAtBOP: 0,
  equityFounders: 500000,

  taxRate: 21,
  discountRate: 12,
  perpetualGrowthRate: 2.5,
  evEbitdaMultiple: 8,

  scenarios: { base: true, optimistic: true, pessimistic: true },
  scenarioMultipliers: {
    optimisticMemberGrowth: 1.2,
    optimisticChurnDelta: -0.2,
    pessimisticMemberGrowth: 0.8,
    pessimisticChurnDelta: 0.2,
  },
};

const CANADA_OVERRIDES: Partial<BusinessPlanInputs> = {
  country: "Canada",
  populationBOP: 40_000_000,
  targetMarketPct: 12,
  devicesCompatibilityPct: 82,
  basic30Price: 20,
  full30Price: 30,
  basic365Price: 16,
  full365Price: 26,
  dataWholesaleCostPerGB: 6,
  dataPricePerGB: 10,
  basic30Cost: 6,
  full30Cost: 10,
  basic365Cost: 5,
  full365Cost: 8,
  newMemberAdditionsBase: 200,
  employeeOpexByStage: [12000, 25000, 50000, 100000],
  equityFounders: 400000,
};

const MEXICO_OVERRIDES: Partial<BusinessPlanInputs> = {
  country: "Mexico",
  populationBOP: 130_000_000,
  targetMarketPct: 8,
  devicesCompatibilityPct: 65,
  serviceCompatibilityPct: 75,
  basic30Price: 8,
  full30Price: 14,
  basic365Price: 6,
  full365Price: 12,
  dataWholesaleCostPerGB: 2,
  dataPricePerGB: 4,
  basic30Cost: 2.5,
  full30Cost: 4,
  basic365Cost: 2,
  full365Cost: 3.5,
  newMemberAdditionsBase: 800,
  wirelessChurnPct: 4,
  avgDataUsageMB: 5120,
  employeeOpexByStage: [8000, 18000, 35000, 70000],
  acquisitionCostPerSubscriber: 15,
  acquisitionCostPerMember: 3,
  equityFounders: 300000,
};

const GLOBAL_OVERRIDES: Partial<BusinessPlanInputs> = {
  country: "Global",
  populationBOP: 1_000_000_000,
  targetMarketPct: 5,
  devicesCompatibilityPct: 60,
  serviceCompatibilityPct: 70,
  basic30Price: 12,
  full30Price: 20,
  basic365Price: 10,
  full365Price: 16,
  dataWholesaleCostPerGB: 3.5,
  dataPricePerGB: 6,
  newMemberAdditionsBase: 1000,
  equityFounders: 1000000,
  minimumCapexLaunch: 250000,
};

export function getCountryDefaults(country: string): BusinessPlanInputs {
  switch (country) {
    case "Canada":
      return { ...BASE_INPUTS, ...CANADA_OVERRIDES };
    case "Mexico":
      return { ...BASE_INPUTS, ...MEXICO_OVERRIDES };
    case "Global":
      return { ...BASE_INPUTS, ...GLOBAL_OVERRIDES };
    default:
      return { ...BASE_INPUTS };
  }
}

export function getEmptyInputs(): BusinessPlanInputs {
  return { ...BASE_INPUTS };
}
