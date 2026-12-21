// Network Slice / APN / QoS catalog seed (Task #184).
// Seeds three canonical 3GPP slices (eMBB, URLLC, mMTC) with paired
// QoS profiles and default APN bindings. Idempotent on slug.
//
// Catalog only — no core-network push (no Matrixx/MTEL push).
import { sessionPool } from "@shared/db";

interface SeedQos {
  name: string;
  description: string;
  fiveQi: number;
  arp: number;
  gbrUlKbps?: number | null;
  gbrDlKbps?: number | null;
  mbrUlKbps?: number | null;
  mbrDlKbps?: number | null;
  latencyMs?: number | null;
  packetErrorRate?: string | null;
}

interface SeedApn {
  apnName: string;
  displayName: string;
  description: string;
  pdpType: "IPv4" | "IPv6" | "IPv4v6" | "NonIP" | "Ethernet";
  isPrivate: boolean;
}

interface SeedSlice {
  slug: string;
  name: string;
  description: string;
  sst: number;
  sd?: string | null;
  category: "eMBB" | "URLLC" | "mMTC" | "V2X" | "custom";
  slaLatencyMs?: number;
  slaJitterMs?: number;
  slaPacketLossPct?: string;
  slaUptimePct?: string;
  qos: SeedQos;
  apnSlug: string;
}

const SEED_APNS: SeedApn[] = [
  {
    apnName: "internet",
    displayName: "Public Internet",
    description: "General-purpose public internet APN (IPv4v6).",
    pdpType: "IPv4v6",
    isPrivate: false,
  },
  {
    apnName: "urllc.private",
    displayName: "URLLC Private APN",
    description: "Low-latency private APN for mission-critical traffic.",
    pdpType: "IPv4v6",
    isPrivate: true,
  },
  {
    apnName: "iot.mmtc",
    displayName: "mMTC IoT APN",
    description: "Massive-IoT APN tuned for low-power, infrequent traffic.",
    pdpType: "IPv4",
    isPrivate: true,
  },
];

const SEED_SLICES: SeedSlice[] = [
  {
    slug: "embb-default",
    name: "eMBB — Default Broadband",
    description:
      "Enhanced Mobile Broadband for general-purpose consumer & enterprise traffic.",
    sst: 1,
    sd: null,
    category: "eMBB",
    slaLatencyMs: 50,
    slaJitterMs: 20,
    slaPacketLossPct: "0.500",
    slaUptimePct: "99.500",
    qos: {
      name: "eMBB Standard",
      description: "5QI 9 best-effort broadband.",
      fiveQi: 9,
      arp: 8,
      mbrUlKbps: 50_000,
      mbrDlKbps: 200_000,
      latencyMs: 50,
      packetErrorRate: "10^-6",
    },
    apnSlug: "internet",
  },
  {
    slug: "urllc-mission-critical",
    name: "URLLC — Mission Critical",
    description:
      "Ultra-Reliable Low-Latency Communications for real-time control traffic.",
    sst: 2,
    sd: "000001",
    category: "URLLC",
    slaLatencyMs: 5,
    slaJitterMs: 2,
    slaPacketLossPct: "0.001",
    slaUptimePct: "99.999",
    qos: {
      name: "URLLC Critical",
      description: "5QI 82 delay-critical GBR.",
      fiveQi: 82,
      arp: 1,
      gbrUlKbps: 5_000,
      gbrDlKbps: 5_000,
      mbrUlKbps: 10_000,
      mbrDlKbps: 10_000,
      latencyMs: 5,
      packetErrorRate: "10^-9",
    },
    apnSlug: "urllc.private",
  },
  {
    slug: "mmtc-iot",
    name: "mMTC — Massive IoT",
    description:
      "Massive Machine-Type Communications for high-density, low-bandwidth IoT.",
    sst: 3,
    sd: null,
    category: "mMTC",
    slaLatencyMs: 1000,
    slaJitterMs: 200,
    slaPacketLossPct: "1.000",
    slaUptimePct: "99.000",
    qos: {
      name: "mMTC Low Power",
      description: "5QI 9 with throttled MBR for IoT bursts.",
      fiveQi: 9,
      arp: 12,
      mbrUlKbps: 256,
      mbrDlKbps: 256,
      latencyMs: 1000,
      packetErrorRate: "10^-4",
    },
    apnSlug: "iot.mmtc",
  },
];

export async function seedNetworkSliceCatalog(): Promise<void> {
  const client = await sessionPool.connect();
  try {
    // 1) Seed shared APNs (brand_id = NULL → catalog-wide, available to every brand).
    const apnIdByName = new Map<string, string>();
    for (const apn of SEED_APNS) {
      const existing = await client.query(
        `SELECT id FROM apn_catalog WHERE brand_id IS NULL AND apn_name = $1 LIMIT 1`,
        [apn.apnName],
      );
      if (existing.rows.length > 0) {
        apnIdByName.set(apn.apnName, existing.rows[0].id);
        continue;
      }
      const ins = await client.query(
        `INSERT INTO apn_catalog (apn_name, display_name, description, pdp_type, is_private, status)
         VALUES ($1, $2, $3, $4, $5, 'active') RETURNING id`,
        [apn.apnName, apn.displayName, apn.description, apn.pdpType, apn.isPrivate],
      );
      apnIdByName.set(apn.apnName, ins.rows[0].id);
      console.log(`[network-slice-seed] Created APN ${apn.apnName}`);
    }

    // 2) Seed slices + paired QoS + default binding (per slice). Each is idempotent on slug.
    for (const sliceDef of SEED_SLICES) {
      const existingSlice = await client.query(
        `SELECT id FROM network_slices WHERE brand_id IS NULL AND slug = $1 LIMIT 1`,
        [sliceDef.slug],
      );
      if (existingSlice.rows.length > 0) continue;

      // Create paired QoS profile first.
      const qosIns = await client.query(
        `INSERT INTO qos_profiles
           (name, description, five_qi, arp, gbr_ul_kbps, gbr_dl_kbps,
            mbr_ul_kbps, mbr_dl_kbps, latency_ms, packet_error_rate, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active') RETURNING id`,
        [
          sliceDef.qos.name,
          sliceDef.qos.description,
          sliceDef.qos.fiveQi,
          sliceDef.qos.arp,
          sliceDef.qos.gbrUlKbps ?? null,
          sliceDef.qos.gbrDlKbps ?? null,
          sliceDef.qos.mbrUlKbps ?? null,
          sliceDef.qos.mbrDlKbps ?? null,
          sliceDef.qos.latencyMs ?? null,
          sliceDef.qos.packetErrorRate ?? null,
        ],
      );
      const qosId = qosIns.rows[0].id;

      const sliceIns = await client.query(
        `INSERT INTO network_slices
           (slug, name, description, sst, sd, category, default_qos_profile_id,
            sla_latency_ms, sla_jitter_ms, sla_packet_loss_pct, sla_uptime_pct, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'active') RETURNING id`,
        [
          sliceDef.slug,
          sliceDef.name,
          sliceDef.description,
          sliceDef.sst,
          sliceDef.sd ?? null,
          sliceDef.category,
          qosId,
          sliceDef.slaLatencyMs ?? null,
          sliceDef.slaJitterMs ?? null,
          sliceDef.slaPacketLossPct ?? null,
          sliceDef.slaUptimePct ?? null,
        ],
      );
      const sliceId = sliceIns.rows[0].id;

      const apnId = apnIdByName.get(sliceDef.apnSlug);
      if (apnId) {
        await client.query(
          `INSERT INTO slice_apn_bindings (slice_id, apn_id, qos_profile_id, is_default_apn)
           VALUES ($1, $2, $3, TRUE)
           ON CONFLICT (slice_id, apn_id) DO NOTHING`,
          [sliceId, apnId, qosId],
        );
      }

      console.log(`[network-slice-seed] Created slice ${sliceDef.slug} (SST=${sliceDef.sst})`);
    }
  } catch (err) {
    console.error("[network-slice-seed] Failed:", err);
  } finally {
    client.release();
  }
}
