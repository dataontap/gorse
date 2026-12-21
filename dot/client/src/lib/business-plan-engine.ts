export interface StageDefinition {
  name: string;
  startMonthOffset: number;
}

export interface BusinessPlanInputs {
  // Setup
  country: string;
  launchMonth: string;
  yearsOfOperation: number;
  stages: StageDefinition[];

  // Market
  populationBOP: number;
  targetMarketPct: number;
  populationGrowthPct: number;
  devicesCompatibilityPct: number;
  serviceCompatibilityPct: number;

  // Subscribers
  newMemberAdditionsBase: number;
  newMemberGrowthPct: number;
  wirelessConversionPct: number;
  existingMembersActivatingWirelessPct: number;
  wirelessChurnPct: number;
  vasChurnPct: number;

  // Subscription mix (must sum to 100)
  mix30Basic: number;
  mix30Full: number;
  mix365Basic: number;
  mix365Full: number;
  wirelessAddOnPct: number;
  wirelessAddOnFee: number;

  // Pricing
  basic30Price: number;
  full30Price: number;
  basic365Price: number;
  full365Price: number;

  // Data
  avgDataUsageMB: number;
  dataPricePerGB: number;
  dataWholesaleCostPerGB: number;

  // Membership COGS
  basic30Cost: number;
  full30Cost: number;
  basic365Cost: number;
  full365Cost: number;

  // VAS
  hardwarePurchaseRatePct: number;
  hardwareAvgRevenue: number;
  hardwareMarginPct: number;
  thirdPartySubRatePct: number;
  thirdPartySubAvgRevenue: number;
  thirdPartySubMarginPct: number;
  repairPurchaseRatePct: number;
  repairAvgRevenue: number;
  repairMarginPct: number;
  tradeInRatePct: number;
  tradeInAvgRevenue: number;
  tradeInMarginPct: number;
  p2pUpgradeRatePct: number;
  p2pUpgradeAvgRevenue: number;
  p2pUpgradeMarginPct: number;

  // Costs
  platformCostPerMember: number;
  softwareSupportCostPerSubscriber: number;
  supportOtherCostPerSubscriber: number;
  hostNetworkCostPerSub: number;
  paymentProcessingFeePct: number;
  acquisitionCostPerSubscriber: number;
  acquisitionCostPerMember: number;

  // OPEX by stage (monthly)
  employeeOpexByStage: number[];
  saasMonthly: number;
  cloudMonthly: number;
  nlpAiMonthly: number;
  emailMonthly: number;
  otherSubsMonthly: number;
  prMarketingMonthly: number;
  accountingMonthly: number;
  externalLegalMonthly: number;
  officeRentMonthly: number;
  otherOfficeMonthly: number;
  oneTimeEmployeeSetupCost: number;

  // CAPEX by stage
  capexByStage: {
    frontend: number;
    backend: number;
    sim: number;
    other: number;
  }[];
  minimumCapexLaunch: number;

  // Funding
  debtAtBOP: number;
  equityFounders: number;

  // Valuation
  taxRate: number;
  discountRate: number;
  perpetualGrowthRate: number;
  evEbitdaMultiple: number;

  // Scenario multipliers
  scenarios: {
    base: boolean;
    optimistic: boolean;
    pessimistic: boolean;
  };
  scenarioMultipliers: {
    optimisticMemberGrowth: number;
    optimisticChurnDelta: number;
    pessimisticMemberGrowth: number;
    pessimisticChurnDelta: number;
  };
}

export interface MonthlyRow {
  month: number;
  year: number;
  stage: number;
  date: string;

  // Market
  populationBOP: number;
  addressableMarket: number;
  totalMembers: number;
  newMembers: number;
  wirelessSubscribers: number;
  grossNewWirelessSubs: number;
  wirelessChurners: number;
  vasMembers: number;

  // Subscription breakdown
  basic30Members: number;
  full30Members: number;
  basic365Members: number;
  full365Members: number;
  addOnMembers: number;

  // Revenue
  membershipRevenue: number;
  dataRevenue: number;
  vasRevenue: number;
  totalRevenue: number;

  // COGS
  membershipCOGS: number;
  dataCOGS: number;
  vasCOGS: number;
  totalCOGS: number;

  // Gross Profit
  membershipGrossProfit: number;
  dataGrossProfit: number;
  vasGrossProfit: number;
  totalGrossProfit: number;
  totalGrossMarginPct: number;

  // ARPU
  wirelessARPU: number;
  dataARPU: number;

  // Data
  avgDataUsageMB: number;
  totalDataUsageMB: number;

  // OPEX
  platformCost: number;
  acquisitionCost: number;
  paymentProcessingCost: number;
  employeeOpex: number;
  otherOpex: number;
  totalOpex: number;

  // EBITDA
  ebitda: number;
  ebitdaMarginPct: number;

  // CAPEX
  capex: number;

  // FCF
  fcf: number;
  cumulativeFCF: number;
}

export interface AnnualSummary {
  year: number;
  totalRevenue: number;
  revenueGrowthPct: number;
  membershipRevenue: number;
  dataRevenue: number;
  vasRevenue: number;
  totalCOGS: number;
  totalGrossProfit: number;
  totalGrossMarginPct: number;
  totalOpex: number;
  ebitda: number;
  ebitdaMarginPct: number;
  capex: number;
  fcf: number;
  cumulativeFCF: number;
  wirelessSubsEoY: number;
  totalMembersEoY: number;
  membershipRevSharePct: number;
  dataRevSharePct: number;
  vasRevSharePct: number;
}

export interface ValuationSummary {
  terminalEBITDA: number;
  evEbitdaValue: number;
  dcfTerminalValue: number;
  totalEV: number;
  debtFree: number;
  equityValue: number;
  paybackMonth: number | null;
  maxCashBurn: number;
  totalCapexInvested: number;
  breakEvenMonth: number | null;
}

export interface ScenarioResults {
  label: string;
  monthly: MonthlyRow[];
  annual: AnnualSummary[];
  valuation: ValuationSummary;
}

export interface BusinessPlanResults {
  base: ScenarioResults | null;
  optimistic: ScenarioResults | null;
  pessimistic: ScenarioResults | null;
}

function getStageForMonth(month: number, stages: StageDefinition[]): number {
  let stage = 0;
  for (let i = 0; i < stages.length; i++) {
    if (month >= stages[i].startMonthOffset + 1) {
      stage = i;
    }
  }
  return stage;
}

function getEmployeeOpex(stage: number, employeeOpexByStage: number[]): number {
  if (stage < employeeOpexByStage.length) {
    return employeeOpexByStage[stage];
  }
  return employeeOpexByStage[employeeOpexByStage.length - 1] || 0;
}

function getStageCapex(stage: number, capexByStage: BusinessPlanInputs["capexByStage"]): number {
  if (stage < capexByStage.length) {
    const s = capexByStage[stage];
    return (s.frontend || 0) + (s.backend || 0) + (s.sim || 0) + (s.other || 0);
  }
  return 0;
}

function computeScenario(
  inputs: BusinessPlanInputs,
  memberGrowthMultiplier: number,
  churnDelta: number,
  label: string
): ScenarioResults {
  const totalMonths = inputs.yearsOfOperation * 12;
  const monthly: MonthlyRow[] = [];

  let totalMembers = 0;
  let wirelessSubscribers = 0;
  let vasMembers = 0;
  let cumulativeFCF = inputs.debtAtBOP + inputs.equityFounders;
  let prevTotalRevenue = 0;

  const [launchYear, launchMonthNum] = inputs.launchMonth.split("-").map(Number);

  const mixTotal = (inputs.mix30Basic + inputs.mix30Full + inputs.mix365Basic + inputs.mix365Full) || 100;
  const mix30B = inputs.mix30Basic / mixTotal;
  const mix30F = inputs.mix30Full / mixTotal;
  const mix365B = inputs.mix365Basic / mixTotal;
  const mix365F = inputs.mix365Full / mixTotal;

  const wirelessChurn = Math.max(0, inputs.wirelessChurnPct / 100 + churnDelta / 100);
  const vasChurn = Math.max(0, inputs.vasChurnPct / 100 + churnDelta / 100);

  const stagesCapexPaid = new Set<number>();

  for (let m = 1; m <= totalMonths; m++) {
    const stage = getStageForMonth(m, inputs.stages);
    const dateMonthIndex = (launchMonthNum - 1 + (m - 1)) % 12;
    const dateYearOffset = Math.floor((launchMonthNum - 1 + (m - 1)) / 12);
    const dateYear = launchYear + dateYearOffset;
    const dateMonth = dateMonthIndex + 1;
    const date = `${dateYear}-${String(dateMonth).padStart(2, "0")}`;
    const year = Math.ceil(m / 12);

    // Population growth
    const popGrowth = Math.pow(1 + inputs.populationGrowthPct / 100 / 12, m - 1);
    const populationBOP = inputs.populationBOP * popGrowth;
    const addressableMarket = populationBOP * (inputs.targetMarketPct / 100) *
      (inputs.devicesCompatibilityPct / 100) * (inputs.serviceCompatibilityPct / 100);

    // New member additions with growth
    const baseNewMembers = inputs.newMemberAdditionsBase *
      Math.pow(1 + (inputs.newMemberGrowthPct / 100) * memberGrowthMultiplier, m - 1);
    const newMembers = Math.round(baseNewMembers * memberGrowthMultiplier);

    // Member churn (VAS members churn)
    const vasChurners = Math.round(vasMembers * vasChurn);
    vasMembers = Math.max(0, vasMembers - vasChurners + newMembers);
    totalMembers = Math.max(0, totalMembers + newMembers - vasChurners);

    // Wireless subscriptions
    const newWirelessFromNew = Math.round(newMembers * (inputs.wirelessConversionPct / 100));
    const newWirelessFromExisting = Math.round(totalMembers * (inputs.existingMembersActivatingWirelessPct / 100));
    const grossNewWirelessSubs = newWirelessFromNew + newWirelessFromExisting;
    const wirelessChurners = Math.round(wirelessSubscribers * wirelessChurn);
    wirelessSubscribers = Math.max(0, wirelessSubscribers + grossNewWirelessSubs - wirelessChurners);

    // Subscription mix
    const basic30Members = Math.round(wirelessSubscribers * mix30B);
    const full30Members = Math.round(wirelessSubscribers * mix30F);
    const basic365Members = Math.round(wirelessSubscribers * mix365B);
    const full365Members = Math.round(wirelessSubscribers * mix365F);
    const addOnMembers = Math.round(wirelessSubscribers * (inputs.wirelessAddOnPct / 100));

    // Membership Revenue
    const membershipRevenue =
      basic30Members * inputs.basic30Price +
      full30Members * inputs.full30Price +
      basic365Members * inputs.basic365Price +
      full365Members * inputs.full365Price +
      addOnMembers * inputs.wirelessAddOnFee;

    // Membership COGS
    const membershipCOGS =
      basic30Members * inputs.basic30Cost +
      full30Members * inputs.full30Cost +
      basic365Members * inputs.basic365Cost +
      full365Members * inputs.full365Cost +
      addOnMembers * (inputs.hostNetworkCostPerSub || 0);

    // Data
    const avgDataMB = inputs.avgDataUsageMB;
    const totalDataMB = avgDataMB * wirelessSubscribers;
    const totalDataGB = totalDataMB / 1024;
    const dataRevenue = totalDataGB * inputs.dataPricePerGB;
    const dataCOGS = totalDataGB * inputs.dataWholesaleCostPerGB;

    // VAS / Marketplace
    const hardwareRev = vasMembers * (inputs.hardwarePurchaseRatePct / 100) * inputs.hardwareAvgRevenue;
    const hardwareCost = hardwareRev * (1 - inputs.hardwareMarginPct / 100);
    const thirdPartyRev = vasMembers * (inputs.thirdPartySubRatePct / 100) * inputs.thirdPartySubAvgRevenue;
    const thirdPartyCost = thirdPartyRev * (1 - inputs.thirdPartySubMarginPct / 100);
    const repairRev = vasMembers * (inputs.repairPurchaseRatePct / 100) * inputs.repairAvgRevenue;
    const repairCost = repairRev * (1 - inputs.repairMarginPct / 100);
    const tradeInRev = vasMembers * (inputs.tradeInRatePct / 100) * inputs.tradeInAvgRevenue;
    const tradeInCost = tradeInRev * (1 - inputs.tradeInMarginPct / 100);
    const p2pRev = vasMembers * (inputs.p2pUpgradeRatePct / 100) * inputs.p2pUpgradeAvgRevenue;
    const p2pCost = p2pRev * (1 - inputs.p2pUpgradeMarginPct / 100);
    const vasRevenue = hardwareRev + thirdPartyRev + repairRev + tradeInRev + p2pRev;
    const vasCOGS = hardwareCost + thirdPartyCost + repairCost + tradeInCost + p2pCost;

    const totalRevenue = membershipRevenue + dataRevenue + vasRevenue;
    const totalCOGS = membershipCOGS + dataCOGS + vasCOGS;
    const totalGrossProfit = totalRevenue - totalCOGS;
    const totalGrossMarginPct = totalRevenue > 0 ? (totalGrossProfit / totalRevenue) * 100 : 0;

    const membershipGrossProfit = membershipRevenue - membershipCOGS;
    const dataGrossProfit = dataRevenue - dataCOGS;
    const vasGrossProfit = vasRevenue - vasCOGS;

    // ARPU
    const wirelessARPU = wirelessSubscribers > 0 ? membershipRevenue / wirelessSubscribers : 0;
    const dataARPU = wirelessSubscribers > 0 ? dataRevenue / wirelessSubscribers : 0;

    // OPEX
    const platformCost = totalMembers * inputs.platformCostPerMember +
      wirelessSubscribers * (inputs.softwareSupportCostPerSubscriber + inputs.supportOtherCostPerSubscriber);
    const acquisitionCost = grossNewWirelessSubs * inputs.acquisitionCostPerSubscriber +
      newMembers * inputs.acquisitionCostPerMember;
    const paymentProcessingCost = totalRevenue * (inputs.paymentProcessingFeePct / 100);
    const employeeOpex = getEmployeeOpex(stage, inputs.employeeOpexByStage);
    const otherOpex = inputs.saasMonthly + inputs.cloudMonthly + inputs.nlpAiMonthly +
      inputs.emailMonthly + inputs.otherSubsMonthly + inputs.prMarketingMonthly +
      inputs.accountingMonthly + inputs.externalLegalMonthly + inputs.officeRentMonthly +
      inputs.otherOfficeMonthly + (m === 1 ? inputs.oneTimeEmployeeSetupCost : 0);
    const totalOpex = platformCost + acquisitionCost + paymentProcessingCost + employeeOpex + otherOpex;

    // EBITDA
    const ebitda = totalGrossProfit - totalOpex;
    const ebitdaMarginPct = totalRevenue > 0 ? (ebitda / totalRevenue) * 100 : 0;

    // CAPEX — one-time per stage
    let capex = 0;
    if (!stagesCapexPaid.has(stage)) {
      capex = getStageCapex(stage, inputs.capexByStage);
      if (m === 1) capex += inputs.minimumCapexLaunch;
      stagesCapexPaid.add(stage);
    }

    // FCF
    const fcf = ebitda - capex;
    cumulativeFCF += fcf;

    monthly.push({
      month: m,
      year,
      stage,
      date,
      populationBOP,
      addressableMarket,
      totalMembers,
      newMembers,
      wirelessSubscribers,
      grossNewWirelessSubs,
      wirelessChurners,
      vasMembers,
      basic30Members,
      full30Members,
      basic365Members,
      full365Members,
      addOnMembers,
      membershipRevenue,
      dataRevenue,
      vasRevenue,
      totalRevenue,
      membershipCOGS,
      dataCOGS,
      vasCOGS,
      totalCOGS,
      membershipGrossProfit,
      dataGrossProfit,
      vasGrossProfit,
      totalGrossProfit,
      totalGrossMarginPct,
      wirelessARPU,
      dataARPU,
      avgDataUsageMB: avgDataMB,
      totalDataUsageMB: totalDataMB,
      platformCost,
      acquisitionCost,
      paymentProcessingCost,
      employeeOpex,
      otherOpex,
      totalOpex,
      ebitda,
      ebitdaMarginPct,
      capex,
      fcf,
      cumulativeFCF,
    });

    prevTotalRevenue = totalRevenue;
  }

  // Annual summaries
  const annual: AnnualSummary[] = [];
  for (let y = 1; y <= inputs.yearsOfOperation; y++) {
    const rows = monthly.filter((r) => r.year === y);
    if (rows.length === 0) continue;

    const totalRev = rows.reduce((s, r) => s + r.totalRevenue, 0);
    const prevAnnual = annual[y - 2];
    const revenueGrowthPct = prevAnnual && prevAnnual.totalRevenue > 0
      ? ((totalRev - prevAnnual.totalRevenue) / prevAnnual.totalRevenue) * 100
      : 0;

    const totalGP = rows.reduce((s, r) => s + r.totalGrossProfit, 0);
    const totalCOGSSum = rows.reduce((s, r) => s + r.totalCOGS, 0);
    const ebitdaSum = rows.reduce((s, r) => s + r.ebitda, 0);
    const capexSum = rows.reduce((s, r) => s + r.capex, 0);
    const fcfSum = rows.reduce((s, r) => s + r.fcf, 0);
    const lastRow = rows[rows.length - 1];

    annual.push({
      year: y,
      totalRevenue: totalRev,
      revenueGrowthPct,
      membershipRevenue: rows.reduce((s, r) => s + r.membershipRevenue, 0),
      dataRevenue: rows.reduce((s, r) => s + r.dataRevenue, 0),
      vasRevenue: rows.reduce((s, r) => s + r.vasRevenue, 0),
      totalCOGS: totalCOGSSum,
      totalGrossProfit: totalGP,
      totalGrossMarginPct: totalRev > 0 ? (totalGP / totalRev) * 100 : 0,
      totalOpex: rows.reduce((s, r) => s + r.totalOpex, 0),
      ebitda: ebitdaSum,
      ebitdaMarginPct: totalRev > 0 ? (ebitdaSum / totalRev) * 100 : 0,
      capex: capexSum,
      fcf: fcfSum,
      cumulativeFCF: lastRow.cumulativeFCF,
      wirelessSubsEoY: lastRow.wirelessSubscribers,
      totalMembersEoY: lastRow.totalMembers,
      membershipRevSharePct: totalRev > 0 ? (rows.reduce((s, r) => s + r.membershipRevenue, 0) / totalRev) * 100 : 0,
      dataRevSharePct: totalRev > 0 ? (rows.reduce((s, r) => s + r.dataRevenue, 0) / totalRev) * 100 : 0,
      vasRevSharePct: totalRev > 0 ? (rows.reduce((s, r) => s + r.vasRevenue, 0) / totalRev) * 100 : 0,
    });
  }

  // Valuation
  const lastAnnual = annual[annual.length - 1];
  const terminalEBITDA = lastAnnual?.ebitda || 0;
  const evEbitdaValue = terminalEBITDA * inputs.evEbitdaMultiple;
  const discountFactor = Math.pow(1 + inputs.discountRate / 100, inputs.yearsOfOperation);
  const dcfTerminalValue = terminalEBITDA * (1 + inputs.perpetualGrowthRate / 100) /
    Math.max(0.001, (inputs.discountRate / 100) - (inputs.perpetualGrowthRate / 100)) / discountFactor;
  const totalCapexInvested = monthly.reduce((s, r) => s + r.capex, 0);
  const maxCashBurn = Math.min(...monthly.map((r) => r.cumulativeFCF));

  let paybackMonth: number | null = null;
  let breakEvenMonth: number | null = null;
  for (const row of monthly) {
    if (paybackMonth === null && row.cumulativeFCF >= 0) paybackMonth = row.month;
    if (breakEvenMonth === null && row.ebitda >= 0) breakEvenMonth = row.month;
  }

  const totalEV = Math.max(evEbitdaValue, dcfTerminalValue);
  const equityValue = totalEV - inputs.debtAtBOP;

  return {
    label,
    monthly,
    annual,
    valuation: {
      terminalEBITDA,
      evEbitdaValue,
      dcfTerminalValue,
      totalEV,
      debtFree: inputs.debtAtBOP,
      equityValue,
      paybackMonth,
      maxCashBurn,
      totalCapexInvested,
      breakEvenMonth,
    },
  };
}

export function runBusinessPlanEngine(inputs: BusinessPlanInputs): BusinessPlanResults {
  const m = inputs.scenarioMultipliers;

  return {
    base: inputs.scenarios.base
      ? computeScenario(inputs, 1.0, 0, "Base Case")
      : null,
    optimistic: inputs.scenarios.optimistic
      ? computeScenario(inputs, m.optimisticMemberGrowth, m.optimisticChurnDelta, "Optimistic")
      : null,
    pessimistic: inputs.scenarios.pessimistic
      ? computeScenario(inputs, m.pessimisticMemberGrowth, m.pessimisticChurnDelta, "Pessimistic")
      : null,
  };
}
