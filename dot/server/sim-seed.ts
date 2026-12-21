import { db } from "@shared/db";
import { simProfiles, imsiInventory } from "@shared/schema";
import { eq } from "drizzle-orm";

// Default SIM Profiles configuration
const DEFAULT_SIM_PROFILES = [
  {
    name: "OXIO-US",
    displayName: "Dot United States",
    profileCode: "OXIO-US",
    description: "US mobile network profile for Dot subscribers",
    mcc: "310",
    mnc: "410",
    providerName: "Dot",
    key1: `OXIO-US-KEY1-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`,
    key2: `OXIO-US-KEY2-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`,
    profileType: "consumer",
    voiceEnabled: true,
    smsEnabled: true,
    coverageCountries: ["USA"],
    isActive: true,
  },
  {
    name: "OXIO-MX",
    displayName: "Dot Mexico",
    profileCode: "OXIO-MX",
    description: "Mexico mobile network profile for Dot subscribers",
    mcc: "334",
    mnc: "020",
    providerName: "Dot",
    key1: `OXIO-MX-KEY1-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`,
    key2: `OXIO-MX-KEY2-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`,
    profileType: "consumer",
    voiceEnabled: true,
    smsEnabled: true,
    coverageCountries: ["MEX"],
    isActive: true,
  },
  {
    name: "Global-1",
    displayName: "Global Vodafone Netherlands",
    profileCode: "GLOBAL-1",
    description: "Global roaming profile via Vodafone Netherlands",
    mcc: "204",
    mnc: "04",
    providerName: "Vodafone Netherlands",
    key1: `GLOBAL1-KEY1-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`,
    key2: `GLOBAL1-KEY2-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`,
    profileType: "consumer",
    voiceEnabled: true,
    smsEnabled: true,
    roamingEnabled: true,
    coverageCountries: ["NLD", "EUR"],
    isActive: true,
  },
  {
    name: "Global-2",
    displayName: "Global Telna",
    profileCode: "GLOBAL-2",
    description: "Global M2M/IoT profile via Telna",
    mcc: "310",
    mnc: "950",
    providerName: "Telna",
    key1: `GLOBAL2-KEY1-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`,
    key2: `GLOBAL2-KEY2-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`,
    profileType: "m2m",
    voiceEnabled: false,
    smsEnabled: true,
    roamingEnabled: true,
    coverageCountries: ["USA", "GLOBAL"],
    isActive: true,
  },
];

export async function seedSimProfiles(): Promise<void> {
  console.log("[SIM Seed] Starting SIM profiles seeding...");

  for (const profile of DEFAULT_SIM_PROFILES) {
    try {
      const [existing] = await db
        .select()
        .from(simProfiles)
        .where(eq(simProfiles.profileCode, profile.profileCode));

      if (!existing) {
        await db.insert(simProfiles).values({
          name: profile.name,
          displayName: profile.displayName,
          profileCode: profile.profileCode,
          description: profile.description,
          mcc: profile.mcc,
          mnc: profile.mnc,
          providerName: profile.providerName,
          key1: profile.key1,
          key2: profile.key2,
          profileType: profile.profileType,
          voiceEnabled: profile.voiceEnabled,
          smsEnabled: profile.smsEnabled,
          roamingEnabled: profile.roamingEnabled || false,
          coverageCountries: profile.coverageCountries,
          isActive: profile.isActive,
        });
        console.log(`[SIM Seed] Created profile: ${profile.name}`);
      } else {
        console.log(`[SIM Seed] Profile already exists: ${profile.name}`);
      }
    } catch (error) {
      console.error(`[SIM Seed] Error creating profile ${profile.name}:`, error);
    }
  }

  console.log("[SIM Seed] SIM profiles seeding completed.");
}

// Generate random IMSI numbers
function generateImsi(mcc: string, mnc: string, index: number): string {
  const subscriberId = String(index).padStart(10 - mnc.length, "0");
  return `${mcc}${mnc}${subscriberId}`;
}

export async function seedImsiInventory(
  batchSize: number = 10000,
  totalPerProfile: number = 250000
): Promise<void> {
  console.log(`[IMSI Seed] Starting IMSI inventory seeding (${totalPerProfile} per profile)...`);

  const profiles = await db.select().from(simProfiles).where(eq(simProfiles.isActive, true));

  if (profiles.length === 0) {
    console.log("[IMSI Seed] No active profiles found. Please seed profiles first.");
    return;
  }

  for (const profile of profiles) {
    if (!profile.mcc || !profile.mnc) {
      console.log(`[IMSI Seed] Skipping ${profile.name} - missing MCC/MNC`);
      continue;
    }

    console.log(`[IMSI Seed] Generating IMSIs for ${profile.name} (${profile.mcc}/${profile.mnc})...`);

    // Check existing count
    const existingCount = await db
      .select({ count: db.$count(imsiInventory) })
      .from(imsiInventory)
      .where(eq(imsiInventory.profileId, profile.id));

    const currentCount = existingCount[0]?.count || 0;
    if (currentCount >= totalPerProfile) {
      console.log(`[IMSI Seed] ${profile.name} already has ${currentCount} IMSIs, skipping...`);
      continue;
    }

    const remaining = totalPerProfile - Number(currentCount);
    const batches = Math.ceil(remaining / batchSize);

    for (let batch = 0; batch < batches; batch++) {
      const startIndex = Number(currentCount) + batch * batchSize;
      const endIndex = Math.min(startIndex + batchSize, totalPerProfile);
      const batchData = [];

      for (let i = startIndex; i < endIndex; i++) {
        const imsi = generateImsi(profile.mcc, profile.mnc, i);
        batchData.push({
          imsi,
          profileId: profile.id,
          mcc: profile.mcc,
          mnc: profile.mnc,
          status: "available",
        });
      }

      try {
        await db.insert(imsiInventory).values(batchData).onConflictDoNothing();
        console.log(
          `[IMSI Seed] ${profile.name}: Inserted batch ${batch + 1}/${batches} (${batchData.length} IMSIs)`
        );
      } catch (error) {
        console.error(`[IMSI Seed] Error inserting batch for ${profile.name}:`, error);
      }
    }
  }

  console.log("[IMSI Seed] IMSI inventory seeding completed.");
}

// Quick seed function - creates profiles and small batch of IMSIs for testing
export async function quickSeed(): Promise<void> {
  await seedSimProfiles();
  await seedImsiInventory(1000, 1000); // 1000 IMSIs per profile for quick testing
}

// Full seed function - creates 1M IMSIs (250K per profile)
export async function fullSeed(): Promise<void> {
  await seedSimProfiles();
  await seedImsiInventory(10000, 250000);
}
