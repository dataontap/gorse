import { sql } from "drizzle-orm";
import { pgTable, text, varchar, boolean, integer, bigint, bigserial, uuid, decimal, jsonb, serial, timestamp, json, customType, primaryKey, unique, uniqueIndex, index, check, foreignKey, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod";
import { planCommunicationsSchema, type PlanCommunications } from "./communications-policy";
import type {
  CaptivePortalActionFlags,
  CaptivePortalPolicy,
  CaptivePortalSectionFlags,
  CaptivePortalWebhookPreferences,
} from "./captive-portal";

export * from "./schema/chat";
export * from "./schema/bi";
export * from "./schema/commons";
export * from "./captive-portal";

export const groups = pgTable("groups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  status: text("status").notNull().default("active"), // "active" | "inactive"
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  email: text("email").notNull().unique(),
  name: text("name"),
  firstName: text("first_name"),
  lastName: text("last_name"),
  profileImage: text("profile_image"),
  role: text("role").notNull().default("user"), // "user" | "tester" | "admin" | "owner" | "agent" | "partner" | "curp" | "brandadmin"
  // Argon2 password hash for email+password login. Null for users who only
  // ever authenticate via Google OAuth / SSO. Never returned to the client —
  // stripped in the storage read helpers (getUser / getUserByEmail /
  // getAllUsers) so it cannot leak through any API response.
  passwordHash: text("password_hash"),
  // When true, a team member created with a shared initial password (or whose
  // password was reset by an admin) is flagged to change it on first login.
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  // Account on/off switch. When false the user can sign in with Google but
  // the OAuth callback will reject them with `account_disabled`. Defaults
  // to true so existing users continue to authenticate normally.
  enabled: boolean("enabled").notNull().default(true),
  groupId: varchar("group_id").references(() => groups.id, { onDelete: "set null" }),
  // Wholesale partner scope. Required for users with role = "partner" — every
  // /api/admin/* endpoint that a partner can hit is filtered to this org id
  // (brands, contracts, payment methods, network configs, business plans).
  // Set to null when the user is not a partner. ON DELETE SET NULL so an org
  // removal does not cascade-delete users; the partner simply loses scope
  // and is downgraded to a regular user by the next role check.
  organizationId: varchar("organization_id"),
  lastIp: text("last_ip"),
  lastCountry: text("last_country"),
  lastCity: text("last_city"),
  lastIsp: text("last_isp"),
  lastSeenAt: timestamp("last_seen_at"),
  // OXIO end-user provisioning fields
  oxioEndUserId: text("oxio_end_user_id"),
  oxioSyncStatus: text("oxio_sync_status").notNull().default("pending"), // 'pending' | 'linked' | 'failed'
  oxioLastSyncAt: timestamp("oxio_last_sync_at"),
  oxioLastError: text("oxio_last_error"),
  // Base URL of the OXIO environment (staging vs. production) the endUserId was
  // last synced against. Used to detect stale endUserIds when the deployment
  // switches environments — a mismatch means the stored ID likely won't be
  // recognised by the current credentials.
  oxioLastSyncEnv: text("oxio_last_sync_env"),
  // Cross-instance claim/backoff stamp for view-triggered OXIO background
  // line refreshes ("do not attempt again before this time").
  oxioRefreshNotBefore: timestamp("oxio_refresh_not_before"),
  // Archived staging-era OXIO end-user ID. When the deployment switched to the
  // production OXIO environment (api.brandvno.com), staging IDs were moved
  // here (never deleted) so they remain queryable history while the active
  // `oxioEndUserId` column only ever holds production IDs.
  oxioStagingEndUserId: text("oxio_staging_end_user_id"),
  oxioStagingArchivedAt: timestamp("oxio_staging_archived_at"),
  // Active OXIO eSIM line (one user = one EMBEDDED line). Denormalized onto the
  // user record so the user's own profile is the source of truth for line info.
  oxioLineId: text("oxio_line_id"),
  oxioPhoneNumber: text("oxio_phone_number"),
  oxioIccid: text("oxio_iccid"),
  oxioActivationUrl: text("oxio_activation_url"),
  oxioActivationCode: text("oxio_activation_code"),
  oxioQrCodeUrl: text("oxio_qr_code_url"),
  oxioLineStatus: text("oxio_line_status"),
  oxioLineCountry: varchar("oxio_line_country", { length: 4 }),
  oxioLineUpdatedAt: timestamp("oxio_line_updated_at"),
  // Task #91: timestamp of when the user requested an eSIM. Drives the
  // borrowed-reference-line demo fallback (details only render after request).
  esimRequestedAt: timestamp("esim_requested_at"),
  // Task #413: CURP (Mexican national ID) supplied when activating a line whose
  // home country is Mexico. Validated by format only (see shared/curp.ts) and
  // linked to the user's curp_records/curp_lines so the self-service lookup and
  // admin CURP management can find it. Null for non-Mexico users.
  curp: text("curp"),
  // Task #671: opaque personal referral code (see server/referral.ts). Minted
  // lazily on first use of the referral panel; drives the public /r/:code page
  // so raw user / OXIO IDs never appear in the referral URL.
  referralCode: text("referral_code").unique(),
  // Task #548: subscriber-set programmable connectivity preferences
  // (roaming on/off override + per-country preferred network). Shape:
  // { roamingEnabled?: boolean, steeringPreferences?: Record<country, carrier>, updatedAt?: string }
  connectivityPrefs: jsonb("connectivity_prefs").$type<{
    roamingEnabled?: boolean;
    steeringPreferences?: Record<string, string>;
    updatedAt?: string;
  }>(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// ---------------------------------------------------------------------------
// CURP self-service lookup (Task #413)
//
// Mexican telecom regulation ties wireless lines to a person's CURP, and one
// person may have up to 10 lines registered to their CURP. These three tables
// model that relationship inside our own DB (validated by format only — no
// real RENAUT/registry integration):
//   - curp_records: one row per CURP we know about (the person).
//   - curp_lines:   the lines registered to a CURP (simple line info only).
//   - curp_deactivation_requests: a request/approval workflow — no real OXIO
//     line is terminated.
// ---------------------------------------------------------------------------
export const curpRecords = pgTable("curp_records", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  curp: text("curp").notNull().unique(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  fullName: text("full_name"),
  // Optional link to the platform user who supplied/owns this CURP.
  userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const curpLines = pgTable("curp_lines", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  curpRecordId: varchar("curp_record_id")
    .notNull()
    .references(() => curpRecords.id, { onDelete: "cascade" }),
  phoneNumber: text("phone_number"),
  iccid: text("iccid"),
  lineStatus: text("line_status").notNull().default("active"), // active | suspended | deactivation_requested | deactivated
  planName: text("plan_name"),
  country: text("country").notNull().default("Mexico"),
  // Optional link back to the subscriber user / subscription this line maps to.
  // subscriptionId lets one CURP hold multiple distinct lines (one per
  // subscription) and gives a stable dedupe key on activation.
  subscriptionId: integer("subscription_id"),
  userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const curpDeactivationRequests = pgTable("curp_deactivation_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  curpLineId: varchar("curp_line_id")
    .notNull()
    .references(() => curpLines.id, { onDelete: "cascade" }),
  curpRecordId: varchar("curp_record_id")
    .notNull()
    .references(() => curpRecords.id, { onDelete: "cascade" }),
  requestedByUserId: varchar("requested_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  reason: text("reason"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  reviewedByUserId: varchar("reviewed_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  reviewNote: text("review_note"),
  reviewedAt: timestamp("reviewed_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCurpRecordSchema = createInsertSchema(curpRecords).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export const insertCurpLineSchema = createInsertSchema(curpLines).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export const insertCurpDeactivationRequestSchema = createInsertSchema(
  curpDeactivationRequests,
).omit({ id: true, createdAt: true, reviewedAt: true });

export type CurpRecord = typeof curpRecords.$inferSelect;
export type InsertCurpRecord = z.infer<typeof insertCurpRecordSchema>;
export type CurpLine = typeof curpLines.$inferSelect;
export type InsertCurpLine = z.infer<typeof insertCurpLineSchema>;
export type CurpDeactivationRequest = typeof curpDeactivationRequests.$inferSelect;
export type InsertCurpDeactivationRequest = z.infer<
  typeof insertCurpDeactivationRequestSchema
>;

// Task #600: last-good Code & Deployments payloads (one row per endpoint
// cache key) so a cold server renders the Developer Portal tab instantly.
// generated_at is ISO text because neon-http reads timestamps as null.
export const gitActivitySnapshots = pgTable("git_activity_snapshots", {
  cacheKey: text("cache_key").primaryKey(),
  payload: text("payload").notNull(),
  generatedAt: text("generated_at").notNull(),
});
export type GitActivitySnapshot = typeof gitActivitySnapshots.$inferSelect;

export const wallets = pgTable("wallets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  address: varchar("address", { length: 42 }).notNull().unique(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }),
  isSynced: boolean("is_synced").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertWalletSchema = createInsertSchema(wallets).omit({
  id: true,
  createdAt: true,
});

export type InsertWallet = z.infer<typeof insertWalletSchema>;
export type SelectWallet = typeof wallets.$inferSelect;

export const plans = pgTable("plans", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sessionUid: varchar("session_uid").default(sql`gen_random_uuid()`), // Session-persistent UID maintained until checkout
  // Task #230: discriminator separating wireless plans from home internet
  // (broadband) plans. Defaults to "wireless" so legacy rows are unchanged.
  serviceType: text("service_type").notNull().default("wireless"),
  // Task #231: Broadband-specific catalog fields. Null for wireless plans.
  // downloadMbps/uploadMbps describe the plan's advertised speed; the
  // availability provider uses these as the cap reported to users.
  // contractTermMonths is the default term offered when subscribing
  // (subscriber may still pick month-to-month at checkout).
  downloadMbps: integer("download_mbps"),
  uploadMbps: integer("upload_mbps"),
  contractTermMonths: integer("contract_term_months"),
  name: text("name").notNull(),
  description: text("description"),
  eligibility: text("eligibility").notNull(), // "Individual" | "Pooled" | "Shared"
  maxPooledLines: integer("max_pooled_lines"), // Maximum lines for Pooled eligibility
  maxSharedLines: integer("max_shared_lines"), // Maximum lines for Shared eligibility
  externalSku: text("external_sku"),
  country: text("country").notNull().array(),
  fccUniquePlanId: text("fcc_unique_plan_id"),
  mexRegulatorId: text("mex_regulator_id"),

  // Plan Details
  planClass: text("plan_class").notNull(), // "Base" | "Booster"
  recurrence: text("recurrence").notNull(), // "OneTime" | "Subscription"
  duration: text("duration").notNull(), // "CalendarMonth" | "30Days" | "7Days" | "Custom"
  customDuration: integer("custom_duration"), // in seconds if Custom
  enableRoaming: boolean("enable_roaming").default(false),
  gracePeriodType: text("grace_period_type").default("1Day"), // "1Day" | "2Days" | "1Week" | "2Weeks" | "Custom"
  customGracePeriod: integer("custom_grace_period"), // in seconds if Custom

  // Lifecycle Configuration (deprecated - use webhooks table)
  webhookUrl: text("webhook_url"),
  graceActions: jsonb("grace_actions"), // array of actions
  expiryActions: jsonb("expiry_actions"), // array of actions
  lifecycleConfigId: varchar("lifecycle_config_id"),

  // Data Configuration
  generalDataAmount: integer("general_data_amount"), // in GB, null for unlimited
  generalDataUnit: text("general_data_unit").default("GB"),
  enableHotspot: boolean("enable_hotspot").default(false),
  enableDataSharing: boolean("enable_data_sharing").default(false),

  // Low Speed Data / FUP
  fupThreshold: integer("fup_threshold"), // in GB
  fupSpeed: text("fup_speed"), // e.g., "256Kbps", "1Mbps"
  overageCharges: decimal("overage_charges", { precision: 10, scale: 4 }), // per GB

  // Data Entitlements
  dataBlocks: jsonb("data_blocks"), // array of {label: string, amount: string, unit: string, speed: string, qciPriority: number, enableHotspot: boolean, hotspotPolicy: string}

  // Dedicated Data (Traffic Labels)
  trafficLabels: jsonb("traffic_labels"), // array of {label: string, amount: number}

  // Voice Configuration
  voiceType: text("voice_type"), // "NoVoice" | "Custom" | "Unlimited"
  voiceMinutes: integer("voice_minutes"), // null for unlimited
  voiceOverageRate: decimal("voice_overage_rate", { precision: 10, scale: 4 }),
  voiceFupThreshold: integer("voice_fup_threshold"),
  voiceFupAction: text("voice_fup_action"), // e.g., "Throttle"
  markVoiceUnlimited: boolean("mark_voice_unlimited").default(false),

  // Voicemail Configuration
  enableVoicemail: boolean("enable_voicemail").default(false),
  voicemailStorageDuration: integer("voicemail_storage_duration"), // in days
  voicemailMaxDuration: integer("voicemail_max_duration"), // in seconds
  voicemailTranscription: boolean("voicemail_transcription").default(false),
  voicemailNotification: boolean("voicemail_notification").default(false),
  voicemailApplyInRoaming: boolean("voicemail_apply_in_roaming").default(false),

  // Advanced Voice Services - Advanced Call Routing
  enableAdvancedCallRouting: boolean("enable_advanced_call_routing").default(false),
  advancedCallRoutingEndpoint: text("advanced_call_routing_endpoint"),

  // Advanced Voice Services - Hunt Group Configuration
  enableHuntGroup: boolean("enable_hunt_group").default(false),
  huntGroupDestinations: jsonb("hunt_group_destinations"), // array of {order: number, destination: string, type: "phone"|"sip", ringTimeout: number}
  huntGroupFallbackToAgent: boolean("hunt_group_fallback_to_agent").default(true),
  
  // Advanced Voice Services - AI Voice Agent Configuration
  enableAiVoiceAgent: boolean("enable_ai_voice_agent").default(false),
  aiVoiceAgentTrigger: text("ai_voice_agent_trigger").default("unanswered"), // "unanswered" | "all_calls" | "manual"
  aiVoiceAgentGreeting: text("ai_voice_agent_greeting"), // Text prompt for greeting
  aiVoiceAgentLanguage: text("ai_voice_agent_language").default("en-US"), // Language code
  aiVoiceAgentTone: text("ai_voice_agent_tone").default("professional"), // "professional" | "friendly" | "casual" | "formal"
  aiVoiceAgentInstructions: text("ai_voice_agent_instructions"), // System instructions for AI agent behavior
  aiVoiceAgentVoice: text("ai_voice_agent_voice").default("alloy"), // Selected preset voice for the AI agent (voice cloning selection)

  // Voice Clone Configuration
  enableVoiceClone: boolean("enable_voice_clone").default(false),
  voiceCloneId: text("voice_clone_id"), // External voice clone ID (e.g., ElevenLabs)
  voiceCloneName: text("voice_clone_name"), // Name of cloned voice
  voiceCloneStatus: text("voice_clone_status").default("pending"), // "pending" | "processing" | "ready" | "failed"

  // SMS Configuration
  smsType: text("sms_type"), // "NoSMS" | "Custom" | "Unlimited"
  smsCount: integer("sms_count"), // null for unlimited
  smsOverageRate: decimal("sms_overage_rate", { precision: 10, scale: 4 }),
  markSmsUnlimited: boolean("mark_sms_unlimited").default(false),

  // Advanced Message Routing (SMS)
  enableAdvancedMessageRouting: boolean("enable_advanced_message_routing").default(false),
  advancedMessageRoutingEndpoint: text("advanced_message_routing_endpoint"),
  communicationsRouting: jsonb("communications_routing").$type<PlanCommunications>(),

  // Recurring Configuration
  supportedRecurrence: text("supported_recurrence").array(), // "one-time" | "recurring"
  preventResubscribe: boolean("prevent_resubscribe").default(false),
  fixedTermCycles: integer("fixed_term_cycles"), // 1-36
  fixedTermDuration: text("fixed_term_duration"), // "6_months" | "1_year" | "2_years" | "3_years"

  // IDD Configuration
  enableIdd: boolean("enable_idd").default(false),
  iddZones: jsonb("idd_zones"), // array of zone configurations
  iddCustomZone: jsonb("idd_custom_zone"), // custom zone configuration with countries
  iddRate: decimal("idd_rate", { precision: 10, scale: 4 }),
  iddMinutes: integer("idd_minutes"), // included IDD minutes
  iddOveragePolicy: text("idd_overage_policy"), // "charge" | "deny"
  iddOverageRate: decimal("idd_overage_rate", { precision: 10, scale: 4 }),
  iddDenyIvrAudioUrl: text("idd_deny_ivr_audio_url"),
  iddDenySmsMessage: text("idd_deny_sms_message").default("Sorry this call cannot be completed. Contact your service provider."),
  iddDenyNotifyIvr: boolean("idd_deny_notify_ivr").default(false),
  iddDenyNotifySms: boolean("idd_deny_notify_sms").default(false),
  
  // IDD Advanced Options
  iddAfterCallSummary: boolean("idd_after_call_summary").default(false),
  iddAfterCallDelivery: text("idd_after_call_delivery"), // "webhook" | "sms" | "email" | "both"
  iddAfterCallWebhookUrl: text("idd_after_call_webhook_url"),
  iddAfterCallEmail: text("idd_after_call_email"),
  iddIntegratePricingMcp: boolean("idd_integrate_pricing_mcp").default(false),
  iddIntegrateProductCatalog: boolean("idd_integrate_product_catalog").default(false),
  iddProductCatalogProvider: text("idd_product_catalog_provider"), // "stripe" | "other"
  iddHighRateNotification: boolean("idd_high_rate_notification").default(false),
  iddHighRateThreshold: decimal("idd_high_rate_threshold", { precision: 10, scale: 4 }).default("1.00"),
  iddHighRateNotifyMethod: text("idd_high_rate_notify_method"), // "sms" | "webhook"
  iddHighRateWebhookUrl: text("idd_high_rate_webhook_url"),

  // Roaming Configuration
  roamingType: text("roaming_type"), // "RoamLikeHome" | "PAYG" | "None"
  roamingCoverage: text("roaming_coverage"), // "allCountries" | "specificCountries" — drives the coverage map mode
  roamingCountries: jsonb("roaming_countries"), // array of allowed countries for Roam Like Home
  roamingNetworks: jsonb("roaming_networks"), // array of partner networks
  roamingHotspot: boolean("roaming_hotspot").default(false),
  roamingFup: integer("roaming_fup"), // in GB
  sendWelcomeSms: boolean("send_welcome_sms").default(false),
  welcomeSmsMessage: text("welcome_sms_message"),
  sendPricingSms: boolean("send_pricing_sms").default(false),
  pricingSmsMessage: text("pricing_sms_message"),

  // Roam Like Home Configuration
  rlhEnabled: boolean("rlh_enabled").default(false),
  dailyDataLimit: decimal("daily_data_limit", { precision: 10, scale: 2 }), // in GB
  rlhWebhookUrl: text("rlh_webhook_url"),
  rlhTrackTalkUsage: boolean("rlh_track_talk_usage").default(false),
  rlhTrackTextUsage: boolean("rlh_track_text_usage").default(false),
  rlhTrackDataUsage: boolean("rlh_track_data_usage").default(false),
  rlhUsageTimeframe: text("rlh_usage_timeframe"), // "24h" | "7d" | "30d"
  rlhPricePerTimeframe: decimal("rlh_price_per_timeframe", { precision: 10, scale: 2 }),

  // PAYG Roaming Configuration (copy from home network)
  paygCopyTalk: boolean("payg_copy_talk").default(false),
  paygCopyText: boolean("payg_copy_text").default(false),
  paygCopyData: boolean("payg_copy_data").default(false),
  paygTalkRate: decimal("payg_talk_rate", { precision: 10, scale: 4 }),
  paygTextRate: decimal("payg_text_rate", { precision: 10, scale: 4 }),
  paygDataRate: decimal("payg_data_rate", { precision: 10, scale: 4 }),

  // Network Services
  qciPriority: integer("qci_priority").default(9), // 8 = premium, 9 = default
  networkSlice: text("network_slice"), // Legacy free-text label (kept for backward compat)
  networkSliceId: varchar("network_slice_id"), // FK -> network_slices.id (preferred when set; FK declared via migration to avoid circular schema ref)
  apnConfig: text("apn_config"),

  // Pricing
  price: decimal("price", { precision: 10, scale: 2 }).notNull(),
  currency: text("currency").default("USD"),
  taxIncluded: boolean("tax_included").default(false),

  // Tax Allocation (legacy - for splitting which % of price is attributed to each service)
  dataTaxPercent: integer("data_tax_percent").default(40),
  accessTaxPercent: integer("access_tax_percent").default(30),
  voiceTaxPercent: integer("voice_tax_percent").default(15),
  smsTaxPercent: integer("sms_tax_percent").default(10),
  iddTaxPercent: integer("idd_tax_percent").default(5),
  telecomTaxesIncluded: boolean("telecom_taxes_included").default(false),

  // ARPU Split for Tax Estimation (% of ARPU attributed to each service type)
  dataArpuPercent: integer("data_arpu_percent").default(40),
  accessArpuPercent: integer("access_arpu_percent").default(30),
  voiceArpuPercent: integer("voice_arpu_percent").default(15),
  ildVoiceArpuPercent: integer("ild_voice_arpu_percent").default(5),
  smsArpuPercent: integer("sms_arpu_percent").default(10),
  
  // Tax Estimation State (for US state-specific tax calculations)
  taxEstimationState: text("tax_estimation_state"),

  // Distribution Channels
  channels: jsonb("channels"), // array of enabled channels
  billOn: text("bill_on"), // "PlanActivation" | "Usage" etc
  billTo: text("bill_to"), // "Customer" | "Partner" etc

  // KYC Configuration
  kycRequired: boolean("kyc_required").default(false),
  kycRealNameRequired: boolean("kyc_real_name_required").default(false),
  kycVerifiedIdRequired: boolean("kyc_verified_id_required").default(false), // CURP number for Mexico
  kycVerifiedAddressRequired: boolean("kyc_verified_address_required").default(false),
  kycVerifyBiometrics: boolean("kyc_verify_biometrics").default(false),
  kycEsimAuthenticate: boolean("kyc_esim_authenticate").default(false),
  kycRegisterNfcCard: boolean("kyc_register_nfc_card").default(false),

  // Deployment
  deploymentType: text("deployment_type"), // "NewUsers" | "AllUsers" | "Scheduled"
  scheduledDate: text("scheduled_date"), // ISO date string
  enableWifiCalling: boolean("enable_wifi_calling").default(false),
  require911Address: boolean("require_911_address").default(false),
  restrictServiceInRoamCountries: boolean("restrict_service_in_roam_countries").default(false),
  sendWelcomeSmsOnFirstAttach: boolean("send_welcome_sms_on_first_attach").default(false),
  welcomeSmsOnFirstAttachMessage: text("welcome_sms_on_first_attach_message").default("Welcome to your mobile service! Your plan is now active."),
  deviceManagementSmsText: text("device_management_sms_text").default("Your service using this device will be disconnected due to policy. Please contact customer service."),
  deviceManagementWebhookUrl: text("device_management_webhook_url"),

  // Satellite Connectivity
  enableSatellite: boolean("enable_satellite").default(false),
  satellitePremiumRequired: boolean("satellite_premium_required").default(true),
  satellitePremiumPrice: decimal("satellite_premium_price", { precision: 10, scale: 2 }),
  satelliteDataAllowance: integer("satellite_data_allowance"), // GB

  // Shortcode Setup
  enableShortcodes: boolean("enable_shortcodes").default(false),
  shortcode611: text("shortcode_611").default("1111111111"),
  shortcode611Endpoint: text("shortcode_611_endpoint").default("msisdn"), // "msisdn" | "url"
  shortcode611Enabled: boolean("shortcode_611_enabled").default(true),
  shortcode411: text("shortcode_411").default(""),
  shortcode411Endpoint: text("shortcode_411_endpoint").default("msisdn"),
  shortcode411Enabled: boolean("shortcode_411_enabled").default(false),
  shortcode311: text("shortcode_311").default(""),
  shortcode311Endpoint: text("shortcode_311_endpoint").default("msisdn"),
  shortcode311Enabled: boolean("shortcode_311_enabled").default(false),
  shortcode988: text("shortcode_988").default(""),
  shortcode988Endpoint: text("shortcode_988_endpoint").default("msisdn"),
  shortcode988Enabled: boolean("shortcode_988_enabled").default(false),

  // Network Steering Configuration (per-country)
  networkSteeringConfig: jsonb("network_steering_config"), // keyed by country name

  // Status
  status: text("status").default("draft"), // "draft" | "pending" | "active" | "inactive" — "pending" = subscriber-customized version awaiting staff activation

  // Plan Versioning & Product Catalog
  planIdentifier: varchar("plan_identifier"), // User-facing Plan ID (e.g., "PLAN-001", "PLAN-001-v2")
  groupId: varchar("group_id"), // Group ID for shared/pooled plans (e.g., "GRP-ABC123")
  parentPlanId: varchar("parent_plan_id"), // Reference to parent plan for forks/versions
  version: integer("version").default(1), // Version number, increments on fork/modification
  versionNotes: text("version_notes"), // Notes about what changed in this version

  // SIM Profile Assignment - links to sim_profiles table for provisioning
  simProfileId: varchar("sim_profile_id"), // References sim_profiles.id for provisioning configuration

  // OCS (Online Charging System) Configuration
  ocsEnabled: boolean("ocs_enabled").default(false),
  ocsSharedWalletEnabled: boolean("ocs_shared_wallet_enabled").default(false),
  ocsSharedWalletId: text("ocs_shared_wallet_id"),
  ocsBalanceThreshold: decimal("ocs_balance_threshold", { precision: 10, scale: 2 }),
  ocsBalanceWebhookUrl: text("ocs_balance_webhook_url"),
  ocsTopUpWebhookUrl: text("ocs_top_up_webhook_url"),
  ocsDeductionWebhookUrl: text("ocs_deduction_webhook_url"),
  ocsRatingGroup: text("ocs_rating_group"),
  ocsQuotaManagement: text("ocs_quota_management"), // "grant" | "threshold" | "deny"
  ocsReservationUnits: integer("ocs_reservation_units"), // Units to reserve per session

  // HSS (Home Subscriber Server) Configuration
  hssEnabled: boolean("hss_enabled").default(false),
  hssApnProfileId: text("hss_apn_profile_id"),
  hssApnName: text("hss_apn_name"),
  hssQosProfileId: text("hss_qos_profile_id"),
  hssQciValue: integer("hss_qci_value").default(9),
  hssArpPriority: integer("hss_arp_priority").default(8),
  hssArpPreemptionCapability: boolean("hss_arp_preemption_capability").default(false),
  hssArpPreemptionVulnerability: boolean("hss_arp_preemption_vulnerability").default(true),
  hssAmbrUplink: integer("hss_ambr_uplink"), // Mbps
  hssAmbrDownlink: integer("hss_ambr_downlink"), // Mbps
  hssNetworkAccess3g: boolean("hss_network_access_3g").default(true),
  hssNetworkAccess4g: boolean("hss_network_access_4g").default(true),
  hssNetworkAccess5g: boolean("hss_network_access_5g").default(false),
  hssRoamingRestriction: text("hss_roaming_restriction"), // "none" | "national" | "regional"

  // User ownership
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }),
  isGlobal: boolean("is_global").default(false),

  // Service Profile tag (Task #131) — drives OXIO provisioning template.
  // When a plan changes between subscriptions but the service profile stays
  // the same, OXIO does NOT need to be reprovisioned. Required for every
  // plan; the service-profile-seed backfills existing rows on boot before
  // applying the NOT NULL constraint.
  //
  // The `.references()` clause MUST stay aligned with the boot-time DDL in
  // `server/service-profile-seed.ts` (ensureSchema). Both create the FK
  // with the Drizzle-convention constraint name
  // `plans_service_profile_id_service_profiles_id_fk` so `npm run db:push`
  // does not see schema drift and try to drop a constraint by an
  // unexpected name (the original Postgres-default name was
  // `plans_service_profile_id_fkey`, which the bootstrap auto-renames on
  // boot — see Task #151).
  //
  // ON DELETE RESTRICT: the column is NOT NULL, so SET NULL would make
  // service-profile deletes fail at runtime. RESTRICT instead blocks the
  // delete cleanly while a plan still references the profile, which
  // matches operator expectations (system profiles should be deactivated
  // via `is_active=false`, not deleted, while there are plans attached).
  serviceProfileId: varchar("service_profile_id")
    .notNull()
    .references((): AnyPgColumn => serviceProfiles.id, { onDelete: "restrict" }),

  // Owning Brand (Task #136). Optional for backwards-compat with legacy
  // plans that pre-date brand scoping. When set, the plan's
  // serviceProfileId must be one of the profiles permitted by the brand's
  // wholesale contracts (enforced server-side via
  // getProfileIdsAllowedByBrandContracts) and the wizard's Service Profile
  // picker is narrowed to that brand's allowed list.
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// CFO Estimates table for storing AI analysis
export const cfoEstimates = pgTable("cfo_estimates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  planId: varchar("plan_id").references(() => plans.id, { onDelete: "cascade" }),
  estimatedVoiceARPU: decimal("estimated_voice_arpu", { precision: 10, scale: 2 }),
  estimatedTextARPU: decimal("estimated_text_arpu", { precision: 10, scale: 2 }),
  estimatedDataARPU: decimal("estimated_data_arpu", { precision: 10, scale: 2 }),
  totalARPU: decimal("total_arpu", { precision: 10, scale: 2 }),
  homeNetworkPortion: text("home_network_portion"),
  roamingNetworkPortion: text("roaming_network_portion"),
  analysis: text("analysis"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Webhooks table for event-specific webhook configurations
export const webhooks = pgTable("webhooks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  planId: varchar("plan_id").references(() => plans.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(), // "data_usage", "voice_usage", "sms_usage", "plan_activation", "plan_expiry", "grace_period", "data_threshold", "voice_threshold", "sms_threshold"
  eventSubtype: text("event_subtype"), // For data events: "general", "hotspot", specific traffic label names
  url: text("url").notNull(),
  description: text("description"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Supported Roaming Countries Management
export const supportedRoamingCountries = pgTable("supported_roaming_countries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  countryName: text("country_name").notNull().unique(),
  countryCode: text("country_code"), // Optional ISO code
  isActive: boolean("is_active").default(true),
  description: text("description"), // Optional notes about the country
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Audit log for roaming countries management
export const roamingCountriesLog = pgTable("roaming_countries_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  action: text("action").notNull(), // "ADD", "REMOVE", "UPDATE", "BULK_IMPORT", "ACTIVATE", "DEACTIVATE"
  countryName: text("country_name").notNull(),
  countryId: varchar("country_id").references(() => supportedRoamingCountries.id, { onDelete: "set null" }),
  adminUser: text("admin_user").default("system"), // Could be enhanced with actual user management
  changes: jsonb("changes"), // What specifically changed (for updates)
  notes: text("notes"), // Optional admin notes
  timestamp: timestamp("timestamp").defaultNow(),
});

// Tax Estimations table for storing and learning from tax calculations
export const taxEstimations = pgTable("tax_estimations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  planId: varchar("plan_id").references(() => plans.id, { onDelete: "cascade" }),
  state: text("state").notNull(),
  arpu: decimal("arpu", { precision: 10, scale: 2 }).notNull(),
  
  // ARPU Split percentages
  dataArpuPercent: integer("data_arpu_percent").notNull(),
  accessArpuPercent: integer("access_arpu_percent").notNull(),
  voiceArpuPercent: integer("voice_arpu_percent").notNull(),
  ildVoiceArpuPercent: integer("ild_voice_arpu_percent").notNull(),
  smsArpuPercent: integer("sms_arpu_percent").notNull(),
  
  // ARPU Breakdown (calculated values)
  dataArpu: decimal("data_arpu", { precision: 10, scale: 2 }),
  accessArpu: decimal("access_arpu", { precision: 10, scale: 2 }),
  voiceArpu: decimal("voice_arpu", { precision: 10, scale: 2 }),
  ildVoiceArpu: decimal("ild_voice_arpu", { precision: 10, scale: 2 }),
  smsArpu: decimal("sms_arpu", { precision: 10, scale: 2 }),
  
  // Tax Breakdown
  flatFees: decimal("flat_fees", { precision: 10, scale: 2 }),
  accessTaxes: decimal("access_taxes", { precision: 10, scale: 2 }),
  voiceTaxes: decimal("voice_taxes", { precision: 10, scale: 2 }),
  ildVoiceTaxes: decimal("ild_voice_taxes", { precision: 10, scale: 2 }),
  dataTaxes: decimal("data_taxes", { precision: 10, scale: 2 }),
  smsTaxes: decimal("sms_taxes", { precision: 10, scale: 2 }),
  
  // Totals
  totalCommunicationTax: decimal("total_communication_tax", { precision: 10, scale: 2 }),
  effectiveTaxRate: decimal("effective_tax_rate", { precision: 10, scale: 4 }),
  
  // Detailed tax breakdown (JSON for individual taxes applied)
  taxDetails: jsonb("tax_details"),
  
  // Metadata for learning/analytics
  searchContext: text("search_context"), // Context or query that led to this estimation
  userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  
  createdAt: timestamp("created_at").defaultNow(),
});

export const tokenConfigs = pgTable("token_configs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  contractAddress: varchar("contract_address", { length: 42 }).notNull(),
  tokenName: text("token_name").notNull(),
  tokenSymbol: text("token_symbol").notNull(),
  totalSupply: text("total_supply").notNull(),
  remaining: text("remaining").notNull(),
  foundersMinted: text("founders_minted").notNull(),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertTokenConfigSchema = createInsertSchema(tokenConfigs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertTokenConfig = z.infer<typeof insertTokenConfigSchema>;
export type SelectTokenConfig = typeof tokenConfigs.$inferSelect;

export const phoneNumbers = pgTable("phone_numbers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  number: varchar("number", { length: 15 }).notNull().unique(),
  npa: varchar("npa", { length: 3 }).notNull(),
  stateCode: varchar("state_code", { length: 2 }).notNull(),
  status: text("status").notNull().default("NeverUsed"), // "NeverUsed" | "Active" | "Suspended" | "InRecycling"
  lastUsedAt: timestamp("last_used_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertPhoneNumberSchema = createInsertSchema(phoneNumbers).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertPhoneNumber = z.infer<typeof insertPhoneNumberSchema>;
export type SelectPhoneNumber = typeof phoneNumbers.$inferSelect;

// AI Configuration table
export const aiConfigurations = pgTable("ai_configurations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  provider: text("provider").notNull(), // "openai", "gemini", "aws-bedrock", etc.
  modelId: text("model_id").notNull(),
  awsSecretArn: text("aws_secret_arn"), // ARN for AWS Secrets Manager
  awsRegion: text("aws_region").default("us-east-1"),
  parameters: jsonb("parameters").default({}), // temperature, maxTokens, etc.
  isActive: boolean("is_active").default(true),
  agentType: text("agent_type").default("generic"), // "generic" or "ai_agent"
  mcpEndpoint: text("mcp_endpoint"),
  mcpAuthType: text("mcp_auth_type").default("none"), // "none", "api_key", "bearer", "oauth2"
  mcpAuthConfig: jsonb("mcp_auth_config").default({}), // credentials config based on auth type
  mcpStreamFormat: text("mcp_stream_format").default("json"), // "json", "sse", "ndjson", "protobuf"
  mcpPollingInterval: integer("mcp_polling_interval").default(30), // seconds
  mcpConnectionStatus: text("mcp_connection_status").default("disconnected"), // "connected", "disconnected", "error"
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertAiConfigurationSchema = createInsertSchema(aiConfigurations).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertAiConfiguration = z.infer<typeof insertAiConfigurationSchema>;
export type SelectAiConfiguration = typeof aiConfigurations.$inferSelect;

export const carrierPriorityEnum = z.enum(["primary", "secondary", "tertiary"]);
export type CarrierPriority = z.infer<typeof carrierPriorityEnum>;

// Maps a carrier network name (e.g. "AT&T") to its preference slot within a
// country. Optional and backward-compatible: existing plans with no ordering
// simply omit this field.
export const carrierPrioritiesSchema = z.record(z.string(), carrierPriorityEnum).optional();
export type CarrierPriorities = z.infer<typeof carrierPrioritiesSchema>;

export const networkSteeringCountryConfigSchema = z.object({
  enabled: z.boolean().default(false),
  steeringMode: z.enum(["automated", "userSteering", "costBased", "experienceBased"]).default("automated"),
  notificationType: z.enum(["sms", "push"]).default("sms"),
  notificationMessage: z.string().default("We have detected better quality network available. Would you like to switch?"),
  maxPricePerMb: z.string().optional(),
  maxPricePerMinute: z.string().optional(),
  maxPricePerSms: z.string().optional(),
  minDownloadSpeed: z.string().optional(),
  maxLatency: z.string().optional(),
  minSignalStrength: z.string().optional(),
  // Per-country carrier preference ordering. Keyed by carrier name → priority.
  carrierPriorities: carrierPrioritiesSchema,
}).superRefine((cfg, ctx) => {
  // Backward-compatible: legacy plans that enabled steering before this feature
  // existed have no `carrierPriorities` and must keep validating. We only
  // enforce ordering integrity once an ordering has actually been assigned.
  const values = Object.values(cfg.carrierPriorities || {});
  if (values.length === 0) return;
  // Each priority slot may only be used once per country.
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate ${value} carrier priority is not allowed`,
        path: ["carrierPriorities"],
      });
      return;
    }
    seen.add(value);
  }
  // Once any ordering is assigned, a Primary carrier is required (no
  // secondary/tertiary without a primary). New/edited enabled configs are
  // additionally blocked in the wizard UI (validateBeforeNext) so a Primary
  // must be chosen before proceeding.
  if (!values.includes("primary")) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "A Primary carrier must be selected",
      path: ["carrierPriorities"],
    });
  }
});

export type NetworkSteeringCountryConfig = z.infer<typeof networkSteeringCountryConfigSchema>;

export const networkSteeringConfigSchema = z.record(z.string(), networkSteeringCountryConfigSchema).optional();

export const insertPlanSchema = createInsertSchema(plans).extend({
  communicationsRouting: planCommunicationsSchema.nullable().optional(),
  country: z.array(z.string()).min(1, "At least one home country is required"),
  price: z.string().min(1, "Price is required"),
  serviceProfileId: z.string().min(1, "Service Profile is required for every plan"),
  generalDataAmount: z.string().optional(),
  voiceMinutes: z.string().optional(),
  smsCount: z.string().optional(),
  overageCharges: z.string().optional(),
  voiceOverageRate: z.string().optional(),
  smsOverageRate: z.string().optional(),
  iddRate: z.string().optional(),
  iddOverageRate: z.string().optional(),
  paygTalkRate: z.string().optional(),
  paygTextRate: z.string().optional(),
  paygDataRate: z.string().optional(),
  dailyDataLimit: z.string().optional().refine((val) => {
    if (!val || val === "") return true;
    const num = parseFloat(val);
    return !isNaN(num) && num >= 1 && num <= 1000;
  }, "Limit must be between 1 and 1000 GB"),
  rlhPricePerTimeframe: z.string().optional(),
  satellitePremiumPrice: z.string().optional(),
  networkSteeringConfig: networkSteeringConfigSchema,
}).omit({
  id: true,
  userId: true,
  isGlobal: true,
  createdAt: true,
  updatedAt: true,
});

export const insertWebhookSchema = createInsertSchema(webhooks).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

// Dedicated webhook validation schema with stricter constraints
export const webhookValidationSchema = z.object({
  planId: z.string().min(1, "Plan ID is required"),
  eventType: z.enum([
    "data_usage",
    "voice_usage",
    "sms_usage",
    "plan_activation",
    "plan_expiry",
    "grace_period",
    "data_threshold",
    "voice_threshold",
    "sms_threshold"
  ], {
    errorMap: () => ({ message: "Invalid event type. Must be one of: data_usage, voice_usage, sms_usage, plan_activation, plan_expiry, grace_period, data_threshold, voice_threshold, sms_threshold" })
  }),
  eventSubtype: z.string().optional(),
  url: z.string().url("Invalid URL format").refine(
    (url) => url.startsWith('https://'),
    "Webhook URL must use HTTPS for security"
  ),
  description: z.string().optional(),
  isActive: z.boolean().default(true)
});

export type InsertWebhook = z.infer<typeof insertWebhookSchema>;
export type ValidatedWebhook = z.infer<typeof webhookValidationSchema>;
export type SelectWebhook = typeof webhooks.$inferSelect;

// Supported Roaming Countries schemas
export const insertSupportedRoamingCountrySchema = createInsertSchema(supportedRoamingCountries).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const supportedRoamingCountryValidationSchema = z.object({
  countryName: z.string().min(1, "Country name is required"),
  countryCode: z.string().optional(),
  isActive: z.boolean().default(true),
  description: z.string().optional()
});

export type InsertSupportedRoamingCountry = z.infer<typeof insertSupportedRoamingCountrySchema>;
export type ValidatedSupportedRoamingCountry = z.infer<typeof supportedRoamingCountryValidationSchema>;
export type SupportedRoamingCountry = typeof supportedRoamingCountries.$inferSelect;

// Roaming Countries Log schemas
export const insertRoamingCountriesLogSchema = createInsertSchema(roamingCountriesLog).omit({
  id: true,
  timestamp: true,
});

export const roamingCountriesLogValidationSchema = z.object({
  action: z.enum(["ADD", "REMOVE", "UPDATE", "BULK_IMPORT", "ACTIVATE", "DEACTIVATE"]),
  countryName: z.string().min(1, "Country name is required"),
  countryId: z.string().optional(),
  adminUser: z.string().default("system"),
  changes: z.any().optional(),
  notes: z.string().optional()
});

export type InsertRoamingCountriesLog = z.infer<typeof insertRoamingCountriesLogSchema>;
export type ValidatedRoamingCountriesLog = z.infer<typeof roamingCountriesLogValidationSchema>;
export type RoamingCountriesLog = typeof roamingCountriesLog.$inferSelect;

// Tax Estimations schemas
export const insertTaxEstimationSchema = createInsertSchema(taxEstimations).omit({
  id: true,
  createdAt: true,
});

export const taxEstimationValidationSchema = z.object({
  planId: z.string().optional(),
  state: z.string().min(1, "State is required"),
  arpu: z.number().min(0, "ARPU must be a positive number"),
  dataArpuPercent: z.number().min(0).max(100).default(40),
  accessArpuPercent: z.number().min(0).max(100).default(30),
  voiceArpuPercent: z.number().min(0).max(100).default(15),
  ildVoiceArpuPercent: z.number().min(0).max(100).default(5),
  smsArpuPercent: z.number().min(0).max(100).default(10),
  searchContext: z.string().optional(),
  userId: z.string().optional(),
  duration: z.enum(["CalendarMonth", "30Days", "7Days", "1Day", "90Days", "365Days", "Custom"]).optional().default("CalendarMonth"),
});

export function getDurationMonthlyMultiplier(duration: string): number {
  const multipliers: Record<string, number> = {
    "CalendarMonth": 1,
    "30Days": 1,
    "7Days": 4.33,
    "1Day": 30,
    "90Days": 0.33,
    "365Days": 0.0833,
    "Custom": 1,
  };
  return multipliers[duration] || 1;
}

export type InsertTaxEstimation = z.infer<typeof insertTaxEstimationSchema>;
export type ValidatedTaxEstimation = z.infer<typeof taxEstimationValidationSchema>;
export type TaxEstimation = typeof taxEstimations.$inferSelect;

export const insertCfoEstimateSchema = createInsertSchema(cfoEstimates).omit({
  id: true,
  createdAt: true,
});

export type InsertCfoEstimate = z.infer<typeof insertCfoEstimateSchema>;
export type CfoEstimate = typeof cfoEstimates.$inferSelect;

export const updatePlanSchema = insertPlanSchema.partial();

// Webhook configuration schema
export const webhookConfigSchema = z.object({
  url: z.string().url(),
  events: z.array(z.string()),
  retryCount: z.number().min(0).max(5).default(3),
  timeout: z.number().min(1000).max(30000).default(5000),
});

// Traffic label schema
export const trafficLabelSchema = z.object({
  label: z.string(),
  amount: z.number().min(0),
  unit: z.enum(["GB", "MB"]).default("GB"),
});

// IDD Zone schema
export const iddZoneSchema = z.object({
  zoneName: z.string(),
  countries: z.array(z.string()),
  includedMinutes: z.number().min(0),
  overageRate: z.number().min(0),
});

// Restricted International Calling Destinations table
export const restrictedDestinations = pgTable("restricted_destinations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(), // Friendly name (e.g., "North Korea", "Cuba")
  restrictionType: text("restriction_type").notNull(), // "country_code" | "npa" | "full_number"
  value: text("value").notNull(), // Country code (e.g., "+850"), NPA (e.g., "900"), or full number
  countryCode: text("country_code"), // ISO country code for reference
  reason: text("reason"), // Reason for restriction (e.g., "OFAC Sanctions")
  scope: text("scope").notNull().default("calling"), // "calling" | "roaming" - independent restriction surfaces
  isActive: boolean("is_active").default(true),
  createdBy: varchar("created_by").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertRestrictedDestinationSchema = createInsertSchema(restrictedDestinations).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const restrictedDestinationValidationSchema = z.object({
  name: z.string().min(1, "Name is required"),
  restrictionType: z.enum(["country_code", "npa", "full_number"]),
  value: z.string().min(1, "Value is required"),
  countryCode: z.string().optional(),
  reason: z.string().optional(),
  scope: z.enum(["calling", "roaming"]).default("calling"),
  isActive: z.boolean().default(true),
  createdBy: z.string().optional(),
});

export type InsertRestrictedDestination = z.infer<typeof insertRestrictedDestinationSchema>;
export type ValidatedRestrictedDestination = z.infer<typeof restrictedDestinationValidationSchema>;
export type RestrictedDestination = typeof restrictedDestinations.$inferSelect;

export type InsertPlan = z.infer<typeof insertPlanSchema>;
export type UpdatePlan = z.infer<typeof updatePlanSchema>;
export type Plan = typeof plans.$inferSelect;
export type WebhookConfig = z.infer<typeof webhookConfigSchema>;
export type TrafficLabel = z.infer<typeof trafficLabelSchema>;
export type IddZone = z.infer<typeof iddZoneSchema>;

// Template schema with parent-child relationships
export const templates = pgTable("templates", {
  id: serial("id").primaryKey(),
  templateUid: varchar("template_uid").default(sql`gen_random_uuid()`), // Unique identifier for template in UUID format
  name: text("name").notNull(),
  description: text("description"),
  planData: json("plan_data").notNull(),
  parentTemplateId: integer("parent_template_id").references((): any => templates.id, { onDelete: "cascade" }), // Parent template for nested relationships
  associatedIds: jsonb("associated_ids"), // Nested associated IDs array
  isGlobal: boolean("is_global").default(false),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const selectTemplateSchema = createSelectSchema(templates);
export const insertTemplateSchema = createInsertSchema(templates).omit({
  id: true,
  userId: true,
  createdAt: true,
  updatedAt: true,
});
export type Template = z.infer<typeof selectTemplateSchema>;
export type InsertTemplate = z.infer<typeof insertTemplateSchema>;

// Matrixx Service Configuration table for backend configurations
export const matrixxServiceConfigs = pgTable("matrixx_service_configs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  templateId: integer("template_id").references(() => templates.id, { onDelete: "cascade" }).notNull(),
  configName: text("config_name").notNull(),
  configData: jsonb("config_data").notNull(), // Matrixx backend configuration JSON
  status: text("status").notNull().default("setup"), // "setup" | "testing" | "deployed" | "failed"
  setupNotes: text("setup_notes"),
  testResults: jsonb("test_results"), // Store test validation results
  
  // 3-Step Workflow Configuration
  step1Config: jsonb("step1_config"), // User/Group Setup configuration JSON
  step1Status: text("step1_status").default("pending"), // "pending" | "in-progress" | "completed" | "failed"
  step1Response: jsonb("step1_response"), // Matrixx API response from Step 1
  
  step2Config: jsonb("step2_config"), // Line/Subscription Creation configuration JSON
  step2Status: text("step2_status").default("pending"), // "pending" | "in-progress" | "completed" | "failed"
  step2Response: jsonb("step2_response"), // Matrixx API response from Step 2
  
  step3Config: jsonb("step3_config"), // Plan Purchase configuration JSON
  step3Status: text("step3_status").default("pending"), // "pending" | "in-progress" | "completed" | "failed"
  step3Response: jsonb("step3_response"), // Matrixx API response from Step 3
  
  deployedAt: timestamp("deployed_at"),
  deployedBy: varchar("deployed_by").references(() => users.id),
  createdBy: varchar("created_by").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertMatrixxServiceConfigSchema = createInsertSchema(matrixxServiceConfigs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const matrixxServiceConfigValidationSchema = z.object({
  templateId: z.number().int().positive(),
  configName: z.string().min(1, "Configuration name is required"),
  configData: z.any().default({}), // JSON configuration with default
  status: z.enum(["setup", "testing", "deployed", "failed"]).default("setup"),
  setupNotes: z.string().optional(),
  testResults: z.any().optional(),
  createdBy: z.string().optional(),
});

export type InsertMatrixxServiceConfig = z.infer<typeof insertMatrixxServiceConfigSchema>;
export type ValidatedMatrixxServiceConfig = z.infer<typeof matrixxServiceConfigValidationSchema>;
export type MatrixxServiceConfig = typeof matrixxServiceConfigs.$inferSelect;

// Demo Users table for tracking demo users per template
export const demoUsers = pgTable("demo_users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  templateId: integer("template_id").references(() => templates.id, { onDelete: "cascade" }).notNull(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }),
  demoUserName: text("demo_user_name").notNull(),
  demoUserEmail: text("demo_user_email"),
  phoneNumber: text("phone_number"),
  status: text("status").default("active"), // "active" | "inactive" | "suspended"
  usageData: jsonb("usage_data"), // Track usage metrics for demo user
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDemoUserSchema = createInsertSchema(demoUsers).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const demoUserValidationSchema = z.object({
  templateId: z.number().int().positive(),
  userId: z.string().optional(),
  demoUserName: z.string().min(1, "Demo user name is required"),
  demoUserEmail: z.string().email().optional(),
  phoneNumber: z.string().optional(),
  status: z.enum(["active", "inactive", "suspended"]).default("active"),
  usageData: z.any().optional(),
  notes: z.string().optional(),
});

export type InsertDemoUser = z.infer<typeof insertDemoUserSchema>;
export type ValidatedDemoUser = z.infer<typeof demoUserValidationSchema>;
export type DemoUser = typeof demoUsers.$inferSelect;

// User schemas
export const userLogs = pgTable("user_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }),
  action: text("action").notNull(),
  timestamp: timestamp("timestamp").defaultNow(),
  ipAddress: text("ip_address"),
  location: text("location"),
  userAgent: text("user_agent"),
  status: text("status").default("success"),
  isp: text("isp"),
  connectionType: text("connection_type"),
  deviceInfo: text("device_info"),
});

export const insertUserLogSchema = createInsertSchema(userLogs).omit({
  id: true,
  timestamp: true,
});

export type InsertUserLog = z.infer<typeof insertUserLogSchema>;
export type SelectUserLog = typeof userLogs.$inferSelect;

export const insertUserSchema = createInsertSchema(users).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;

export const insertGroupSchema = createInsertSchema(groups).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertGroup = z.infer<typeof insertGroupSchema>;
export type Group = typeof groups.$inferSelect;

// Organizations table for WNOC
export const organizations = pgTable("organizations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationUid: varchar("organization_uid").default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  status: text("status").default("active"), // "active" | "inactive" | "suspended"
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOrganizationSchema = createInsertSchema(organizations).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertOrganization = z.infer<typeof insertOrganizationSchema>;
export type Organization = typeof organizations.$inferSelect;

// Brands table for WNOC
export const brands = pgTable("brands", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandUid: varchar("brand_uid").default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  status: text("status").default("active"), // "active" | "inactive" | "suspended"
  logoUrl: text("logo_url"),
  primaryColor: text("primary_color"),
  secondaryColor: text("secondary_color"),
  fontFamily: text("font_family"),
  networkDisplayName: varchar("network_display_name", { length: 15 }),
  esimAllowance: integer("esim_allowance").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBrandSchema = createInsertSchema(brands).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  logoUrl: z.string().max(700000).nullable().optional(),
  primaryColor: z.string().max(30).nullable().optional(),
  secondaryColor: z.string().max(30).nullable().optional(),
  fontFamily: z.string().max(50).nullable().optional(),
  networkDisplayName: z.string().max(15).nullable().optional(),
  esimAllowance: z.number().int().min(0).max(100).nullable().optional(),
});

export type InsertBrand = z.infer<typeof insertBrandSchema>;
export type Brand = typeof brands.$inferSelect;

// Administrator-controlled authorization; personal subscriptions never grant it.
export const brandAdminAssignments = pgTable("brand_admin_assignments", {
  userId: varchar("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  revision: varchar("revision").notNull().default(sql`gen_random_uuid()::text`),
  assignedBy: varchar("assigned_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const captivePortalSettings = pgTable("captive_portal_settings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
  environment: text("environment").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  intent: text("intent").notNull().default("stop_data"),
  portalUrl: text("portal_url"),
  allowedHosts: jsonb("allowed_hosts").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  subscriberSections: jsonb("subscriber_sections")
    .$type<CaptivePortalSectionFlags>()
    .notNull()
    .default(sql`'{"consumption":false,"plan":false,"actions":false,"history":false}'::jsonb`),
  actions: jsonb("actions")
    .$type<CaptivePortalActionFlags>()
    .notNull()
    .default(sql`'{"top_up":false,"change_subscription":false}'::jsonb`),
  refreshIntervalSeconds: integer("refresh_interval_seconds").notNull().default(300),
  staleAfterSeconds: integer("stale_after_seconds").notNull().default(900),
  webhookPreferences: jsonb("webhook_preferences")
    .$type<CaptivePortalWebhookPreferences>()
    .notNull()
    .default(sql`'{"enabled":false,"eventTypes":[]}'::jsonb`),
  version: integer("version").notNull().default(1),
  updatedByUserId: varchar("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => [
  unique("captive_portal_settings_brand_environment_uniq").on(table.brandId, table.environment),
  index("captive_portal_settings_brand_idx").on(table.brandId),
  check("captive_portal_settings_environment_chk", sql`${table.environment} IN ('staging','production')`),
  check("captive_portal_settings_intent_chk", sql`${table.intent} IN ('redirect','stop_data')`),
  check("captive_portal_settings_refresh_interval_chk", sql`${table.refreshIntervalSeconds} BETWEEN 30 AND 3600`),
  check("captive_portal_settings_stale_after_chk", sql`${table.staleAfterSeconds} BETWEEN 60 AND 86400`),
  check("captive_portal_settings_version_chk", sql`${table.version} > 0`),
]);
export const wholesaleContracts = pgTable("wholesale_contracts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }),
  supplierId: varchar("supplier_id").references(() => imsiProviders.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  contractType: text("contract_type").notNull().default("standard"),
  // status workflow: draft -> active -> expired (also: terminated)
  status: text("status").default("draft"),
  effectiveDate: text("effective_date"),
  expirationDate: text("expiration_date"),
  serviceTemplateId: integer("service_template_id"),
  costConfig: jsonb("cost_config").notNull().default(sql`'{}'::jsonb`),
  // Rate card: integers in cents to avoid float drift. Currency is ISO 4217.
  costPerGbCents: integer("cost_per_gb_cents"),
  monthlyAccessFeeCents: integer("monthly_access_fee_cents"),
  overageRateCents: integer("overage_rate_cents"),
  currency: text("currency").default("USD"),
  // Signature tracking
  signedAt: timestamp("signed_at"),
  signedByName: text("signed_by_name"),
  signedByTitle: text("signed_by_title"),
  // Document attachment (PDF). documentUrl is a server path served via /uploads.
  documentUrl: text("document_url"),
  documentFilename: text("document_filename"),
  documentUploadedAt: timestamp("document_uploaded_at"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertWholesaleContractSchema = createInsertSchema(wholesaleContracts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  documentUrl: true,
  documentFilename: true,
  documentUploadedAt: true,
});

export type InsertWholesaleContract = z.infer<typeof insertWholesaleContractSchema>;
export type WholesaleContract = typeof wholesaleContracts.$inferSelect;

// ======================================
// Brand Payment Methods (how a brand pays OXIO for wholesale usage)
//
// Distinct from `paymentMethods` (which is for end-user retail cards).
// Each brand can have multiple methods; one can be marked default.
//   methodType = "stripe"          -> use Stripe customer + payment method
//   methodType = "offline_invoice" -> finance-team handles via wire/ACH + NET terms
// ======================================
export const brandPaymentMethods = pgTable("brand_payment_methods", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }).notNull(),
  methodType: text("method_type").notNull(), // "stripe" | "offline_invoice"
  isDefault: boolean("is_default").default(false),
  status: text("status").notNull().default("active"), // "active" | "inactive"
  label: text("label"), // human-readable nickname e.g. "Primary AmEx" or "Wire NET 30"
  // Stripe fields (populated when methodType = "stripe")
  stripeCustomerId: text("stripe_customer_id"),
  stripePaymentMethodId: text("stripe_payment_method_id"),
  cardBrand: text("card_brand"),
  cardLast4: text("card_last4"),
  cardExpMonth: integer("card_exp_month"),
  cardExpYear: integer("card_exp_year"),
  // Offline-invoice fields (populated when methodType = "offline_invoice")
  bankName: text("bank_name"),
  accountLast4: text("account_last4"),
  routingLast4: text("routing_last4"),
  wireInstructions: text("wire_instructions"),
  netTermsDays: integer("net_terms_days"), // e.g. 30, 45, 60
  billingEmail: text("billing_email"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBrandPaymentMethodSchema = createInsertSchema(brandPaymentMethods, {
  methodType: z.enum(["stripe", "offline_invoice"]),
  status: z.enum(["active", "inactive"]).optional(),
  cardExpMonth: z.number().int().min(1).max(12).optional().nullable(),
  cardExpYear: z.number().int().min(2024).max(2099).optional().nullable(),
  netTermsDays: z.number().int().min(0).max(365).optional().nullable(),
  billingEmail: z.string().email().optional().nullable(),
}).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertBrandPaymentMethod = z.infer<typeof insertBrandPaymentMethodSchema>;
export type BrandPaymentMethod = typeof brandPaymentMethods.$inferSelect;

// API Call Logs table for WNOC - tracks all API calls with geolocation
export const apiCallLogs = pgTable("api_call_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "set null" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  method: text("method").notNull(), // GET, POST, PATCH, DELETE, etc.
  path: text("path").notNull(), // API endpoint path
  statusCode: integer("status_code").notNull(), // HTTP status code
  duration: integer("duration").notNull(), // Response time in ms
  isSuccess: boolean("is_success").notNull(), // true for 2xx, false otherwise
  errorType: text("error_type"), // Type of error if failed
  errorMessage: text("error_message"), // Error message if failed
  requestBody: jsonb("request_body"), // Request payload (sanitized)
  responseBody: jsonb("response_body"), // Response payload (sanitized)
  ipAddress: text("ip_address"), // Client IP address
  country: text("country"), // Geolocation country
  countryCode: text("country_code"), // ISO country code
  city: text("city"), // Geolocation city
  region: text("region"), // Geolocation region/state
  latitude: decimal("latitude", { precision: 10, scale: 6 }), // Geo latitude
  longitude: decimal("longitude", { precision: 10, scale: 6 }), // Geo longitude
  userAgent: text("user_agent"), // Browser/client user agent
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertApiCallLogSchema = createInsertSchema(apiCallLogs).omit({
  id: true,
  createdAt: true,
});

export type InsertApiCallLog = z.infer<typeof insertApiCallLogSchema>;
export type ApiCallLog = typeof apiCallLogs.$inferSelect;

// User Activity Logs table for WNOC - tracks user actions
export const userActivityLogs = pgTable("user_activity_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "set null" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  action: text("action").notNull(), // "login", "create_plan", "update_plan", "delete_plan", "create_template", etc.
  actionCategory: text("action_category").notNull(), // "auth", "plan", "template", "config", "admin"
  description: text("description"), // Human-readable description
  entityType: text("entity_type"), // "plan", "template", "config", etc.
  entityId: varchar("entity_id"), // ID of the entity acted upon
  metadata: jsonb("metadata"), // Additional context data
  ipAddress: text("ip_address"), // Client IP address
  userAgent: text("user_agent"), // Browser/client user agent
  country: text("country"),
  city: text("city"),
  isp: text("isp"),
  connectionType: text("connection_type"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertUserActivityLogSchema = createInsertSchema(userActivityLogs).omit({
  id: true,
  createdAt: true,
});

export type InsertUserActivityLog = z.infer<typeof insertUserActivityLogSchema>;
export type UserActivityLog = typeof userActivityLogs.$inferSelect;

// Network Sessions table for tracking connectivity metrics
export const networkSessions = pgTable("network_sessions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  dataSourceId: varchar("data_source_id").references(() => dataSources.id, { onDelete: "set null" }), // Track which data source ingested this session
  sessionId: text("session_id").notNull(),
  networkType: text("network_type").notNull(), // "WiFi" | "4G" | "5G" | "3G" | "LTE" | "Unknown"
  networkOperator: text("network_operator"), // ISP/Carrier name (e.g., "AT&T", "Verizon", "Bell Canada")
  startTime: timestamp("start_time").notNull(),
  endTime: timestamp("end_time"),
  duration: integer("duration"), // Duration in seconds
  dataUsed: decimal("data_used", { precision: 15, scale: 6 }), // Data used in MB
  averageSpeed: decimal("average_speed", { precision: 10, scale: 2 }), // Average speed in Mbps
  peakSpeed: decimal("peak_speed", { precision: 10, scale: 2 }), // Peak speed in Mbps
  averageLatency: decimal("average_latency", { precision: 10, scale: 2 }), // Average latency in ms
  packetLoss: decimal("packet_loss", { precision: 5, scale: 2 }), // Packet loss percentage
  signalStrength: integer("signal_strength"), // Signal strength in dBm
  isAvailable: boolean("is_available").default(true), // Session availability
  disconnectionCount: integer("disconnection_count").default(0), // Number of disconnections
  location: text("location"), // Cell tower or location identifier
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertNetworkSessionSchema = createInsertSchema(networkSessions).omit({
  id: true,
  createdAt: true,
});

export type InsertNetworkSession = z.infer<typeof insertNetworkSessionSchema>;
export type NetworkSession = typeof networkSessions.$inferSelect;

// Organization Stats table for tracking KPIs and churn
export const organizationStats = pgTable("organization_stats", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull(),
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  
  // User/Subscription metrics
  totalActiveUsers: integer("total_active_users").default(0),
  newUsers: integer("new_users").default(0),
  churnedUsers: integer("churned_users").default(0),
  churnRate: decimal("churn_rate", { precision: 5, scale: 2 }), // Percentage
  
  // Network quality metrics
  averageNetworkSpeed: decimal("average_network_speed", { precision: 10, scale: 2 }), // Mbps
  averageLatency: decimal("average_latency", { precision: 10, scale: 2 }), // ms
  networkAvailability: decimal("network_availability", { precision: 5, scale: 2 }), // Percentage
  
  // 4G/5G usage tracking
  time4G: integer("time_4g").default(0), // Time in seconds on 4G
  time5G: integer("time_5g").default(0), // Time in seconds on 5G
  data4G: decimal("data_4g", { precision: 15, scale: 6 }).default("0"), // Data used on 4G in MB
  data5G: decimal("data_5g", { precision: 15, scale: 6 }).default("0"), // Data used on 5G in MB
  
  // Service quality
  totalSessions: integer("total_sessions").default(0),
  successfulSessions: integer("successful_sessions").default(0),
  failedSessions: integer("failed_sessions").default(0),
  averageSessionDuration: integer("average_session_duration").default(0), // seconds
  
  // Additional KPIs
  totalDataUsage: decimal("total_data_usage", { precision: 15, scale: 6 }).default("0"), // MB
  totalVoiceMinutes: integer("total_voice_minutes").default(0),
  totalSmsCount: integer("total_sms_count").default(0),
  esimActivated: integer("esim_activated").default(0),
  esimDeactivated: integer("esim_deactivated").default(0),
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOrganizationStatsSchema = createInsertSchema(organizationStats).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertOrganizationStats = z.infer<typeof insertOrganizationStatsSchema>;
export type OrganizationStats = typeof organizationStats.$inferSelect;

// Data Sources table for configuring external data sources
export const dataSources = pgTable("data_sources", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  sourceType: text("source_type").notNull(), // "http_post" | "http_stream" | "mcp_framework" | "webhook" | "api_poll" | "mqtt" | "kafka"
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
  
  // Note: API credentials (HMAC-based) are managed via environment secrets (WNOC_API_KEY, WNOC_API_SECRET)
  // This ensures proper security practices and prevents credential exposure in database
  
  // Connection configuration
  endpoint: text("endpoint"), // URL or connection string
  authType: text("auth_type"), // "none" | "api_key" | "oauth" | "basic" | "bearer"
  authConfig: jsonb("auth_config"), // Auth credentials/config (encrypted)
  
  // Data configuration
  dataFormat: text("data_format").default("json"), // "json" | "xml" | "csv" | "protobuf"
  dataMapping: jsonb("data_mapping"), // Field mapping configuration
  
  // Polling configuration (for API poll type)
  pollingInterval: integer("polling_interval"), // in seconds
  lastPolledAt: timestamp("last_polled_at"),
  
  // Status and monitoring
  status: text("status").default("active"), // "active" | "inactive" | "error"
  isEnabled: boolean("is_enabled").default(true),
  lastSyncAt: timestamp("last_sync_at"),
  lastError: text("last_error"),
  errorCount: integer("error_count").default(0),
  successCount: integer("success_count").default(0),
  
  // Metadata
  tags: jsonb("tags"), // array of tags for categorization
  metadata: jsonb("metadata"), // additional custom metadata

  // Additive universal-observability registry metadata. Secrets stay in
  // secure connection management and are never represented by these fields.
  provider: text("provider"),
  sourcePurpose: text("source_purpose"),
  environmentScope: text("environment_scope"),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  ownerUserId: varchar("owner_user_id").references(() => users.id, { onDelete: "set null" }),
  collectionMethod: text("collection_method"),
  // Identifies a shared upstream feed so duplicate collectors are never
  // presented as independent evidence.
  upstreamFeedId: text("upstream_feed_id"),
  upstreamSignalId: text("upstream_signal_id"),
  restrictedSource: boolean("restricted_source").notNull().default(false),
  observabilityManaged: boolean("observability_managed").notNull().default(false),
  signalFamilies: jsonb("signal_families").$type<string[]>().default(sql`'[]'::jsonb`),
  connectionStatus: text("connection_status").default("unverified"),
  contractStatus: text("contract_status").default("blocked"),
  freshnessSeconds: integer("freshness_seconds"),
  freshnessSlaSeconds: integer("freshness_sla_seconds"),
  completeness: decimal("completeness", { precision: 5, scale: 4 }),
  lagSeconds: integer("lag_seconds"),
  lastSuccessfulCollectionAt: timestamp("last_successful_collection_at"),
  sanitizedError: text("sanitized_error"),
  
  createdBy: varchar("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDataSourceSchema = createInsertSchema(dataSources).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const dataSourceValidationSchema = z.object({
  name: z.string().min(1, "Data source name is required"),
  description: z.string().optional(),
  sourceType: z.enum(["http_post", "http_stream", "mcp_framework", "webhook", "api_poll", "mqtt", "kafka"]),
  organizationId: z.string().optional(),
  endpoint: z.string().optional(),
  authType: z.enum(["none", "api_key", "oauth", "basic", "bearer"]).optional(),
  authConfig: z.any().optional(),
  dataFormat: z.enum(["json", "xml", "csv", "protobuf"]).default("json"),
  dataMapping: z.any().optional(),
  pollingInterval: z.number().int().positive().optional(),
  status: z.enum(["active", "inactive", "error"]).default("active"),
  isEnabled: z.boolean().default(true),
  tags: z.array(z.string()).optional(),
  metadata: z.any().optional(),
  createdBy: z.string().optional(),
});

export type InsertDataSource = z.infer<typeof insertDataSourceSchema>;
export type ValidatedDataSource = z.infer<typeof dataSourceValidationSchema>;
export type DataSource = typeof dataSources.$inferSelect;

export const observabilityObservations = pgTable("observability_observations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sourceId: varchar("source_id").notNull().references(() => dataSources.id, { onDelete: "restrict" }),
  sourceVersion: text("source_version").notNull(),
  externalEventId: text("external_event_id").notNull(),
  protectedSubjectReference: text("protected_subject_reference"),
  upstreamFeedId: text("upstream_feed_id"),
  metricId: text("metric_id").notNull(),
  value: decimal("value", { precision: 20, scale: 6 }).notNull(),
  unit: text("unit").notNull(),
  denominator: integer("denominator"),
  observedAt: timestamp("observed_at").notNull(),
  ingestedAt: timestamp("ingested_at").notNull().defaultNow(),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "restrict" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "restrict" }),
  environment: text("environment"),
  dimensions: jsonb("dimensions").notNull().default(sql`'{}'::jsonb`),
  attributionConfidence: text("attribution_confidence").notNull().default("unknown"),
  classification: text("classification").notNull().default("measured"),
  completeness: decimal("completeness", { precision: 5, scale: 4 }).notNull().default("1"),
  provenance: text("provenance").notNull(),
}, (table) => ({
  sourceEvent: uniqueIndex("observability_observations_source_event_uniq").on(table.sourceId, table.sourceVersion, table.externalEventId),
  upstreamEvent: uniqueIndex("observability_observations_upstream_event_uniq").on(table.upstreamFeedId, table.externalEventId).where(sql`${table.upstreamFeedId} IS NOT NULL`),
  scopeWindow: index("observability_observations_scope_window_idx").on(table.organizationId, table.brandId, table.metricId, table.observedAt),
}));
export const dataSourceLogs = pgTable("data_source_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  dataSourceId: varchar("data_source_id").references(() => dataSources.id, { onDelete: "cascade" }).notNull(),
  status: text("status").notNull(), // "success" | "error" | "partial"
  recordsProcessed: integer("records_processed").default(0),
  recordsFailed: integer("records_failed").default(0),
  errorMessage: text("error_message"),
  executionTime: integer("execution_time"), // in milliseconds
  payload: jsonb("payload"), // Sample of ingested data
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertDataSourceLogSchema = createInsertSchema(dataSourceLogs).omit({
  id: true,
  createdAt: true,
});

export type InsertDataSourceLog = z.infer<typeof insertDataSourceLogSchema>;
export type DataSourceLog = typeof dataSourceLogs.$inferSelect;

// Plan schema with additional validation for hotspot and video resolution limits
export const planValidationSchema = z.object({
  sessionUid: z.string().optional(),
  name: z.string().min(1, "Plan name is required"),
  description: z.string().optional(),
  eligibility: z.enum(["Individual", "Pooled", "Shared"]),
  maxPooledLines: z.number().int().positive().optional(),
  maxSharedLines: z.number().int().positive().optional(),
  externalSku: z.string().optional(),
  country: z.string().min(1, "Country is required"),
  fccUniquePlanId: z.string().optional(),
  planClass: z.enum(["Base", "Booster"]),
  recurrence: z.enum(["OneTime", "Subscription"]),
  duration: z.enum(["CalendarMonth", "30Days", "7Days", "Custom"]),
  customDuration: z.number().int().positive().optional(),
  enableRoaming: z.boolean().default(false),
  gracePeriodType: z.enum(["1Day", "2Days", "1Week", "2Weeks", "Custom"]).default("1Day"),
  customGracePeriod: z.number().int().positive().optional(),
  webhookUrl: z.string().url().optional(),
  graceActions: z.any().optional(),
  expiryActions: z.any().optional(),
  generalDataAmount: z.number().int().positive().optional(),
  generalDataUnit: z.enum(["GB", "MB"]).default("GB"),
  enableHotspot: z.boolean().default(false),
  enableDataSharing: z.boolean().default(false),
  fupThreshold: z.number().int().positive().optional(),
  fupSpeed: z.string().optional(),
  overageCharges: z.number().min(0).optional(),
  dataBlocks: z.array(z.object({
    label: z.string(),
    amount: z.string(),
    unit: z.enum(["GB", "MB"]),
    speed: z.string(),
    qciPriority: z.number().int().min(0).max(12).default(9),
    enableHotspot: z.boolean(),
    hotspotPolicy: z.string()
  })).optional(),
  trafficLabels: z.array(z.object({
    label: z.string(),
    amount: z.number().min(0)
  })).optional(),
  voiceType: z.enum(["NoVoice", "Custom", "Unlimited"]).optional(),
  voiceMinutes: z.number().int().positive().optional(),
  voiceOverageRate: z.number().min(0).optional(),
  voiceFupThreshold: z.number().int().positive().optional(),
  voiceFupAction: z.string().optional(),
  markVoiceUnlimited: z.boolean().default(false),
  enableVoicemail: z.boolean().default(false),
  voicemailStorageDuration: z.number().int().positive().optional(),
  voicemailMaxDuration: z.number().int().positive().optional(),
  voicemailTranscription: z.boolean().default(false),
  voicemailNotification: z.boolean().default(false),
  voicemailApplyInRoaming: z.boolean().default(false),
  smsType: z.enum(["NoSMS", "Custom", "Unlimited"]).optional(),
  smsCount: z.number().int().positive().optional(),
  smsOverageRate: z.number().min(0).optional(),
  markSmsUnlimited: z.boolean().default(false),
  enableIdd: z.boolean().default(false),
  iddZones: z.array(iddZoneSchema).optional(),
  iddRate: z.number().min(0).optional(),
  iddMinutes: z.number().int().positive().optional(),
  iddOveragePolicy: z.enum(["charge", "deny"]).optional(),
  iddOverageRate: z.number().min(0).optional(),
  roamingType: z.enum(["RoamLikeHome", "PAYG", "None"]).optional(),
  roamingCountries: z.array(z.string()).optional(),
  roamingNetworks: z.array(z.string()).optional(),
  roamingHotspot: z.boolean().default(false),
  roamingFup: z.number().int().positive().optional(),
  sendWelcomeSms: z.boolean().default(false),
  welcomeSmsMessage: z.string().optional(),
  sendPricingSms: z.boolean().default(false),
  pricingSmsMessage: z.string().optional(),
  rlhEnabled: z.boolean().default(false),
  dailyDataLimit: z.number().min(0).optional(),
  rlhWebhookUrl: z.string().url().optional(),
  rlhTrackTalkUsage: z.boolean().default(false),
  rlhTrackTextUsage: z.boolean().default(false),
  rlhTrackDataUsage: z.boolean().default(false),
  rlhUsageTimeframe: z.enum(["24h", "7d", "30d"]).optional(),
  rlhPricePerTimeframe: z.number().min(0).optional(),
  paygCopyTalk: z.boolean().default(false),
  paygCopyText: z.boolean().default(false),
  paygCopyData: z.boolean().default(false),
  paygTalkRate: z.number().min(0).optional(),
  paygTextRate: z.number().min(0).optional(),
  paygDataRate: z.number().min(0).optional(),
  qciPriority: z.number().int().min(0).max(12).default(9),
  networkSlice: z.string().optional().nullable(),
  networkSliceId: z.string().uuid().optional().nullable(),
  apnConfig: z.string().optional(),
  price: z.number().min(0),
  currency: z.string().default("USD"),
  taxIncluded: z.boolean().default(false),
  dataTaxPercent: z.number().int().min(0).max(100).default(100),
  voiceTaxPercent: z.number().int().min(0).max(100).default(0),
  smsTaxPercent: z.number().int().min(0).max(100).default(0),
  telecomTaxesIncluded: z.boolean().default(true),
  channels: z.array(z.string()).optional(),
  billOn: z.string().optional(),
  billTo: z.string().optional(),
  deploymentType: z.enum(["NewUsers", "AllUsers", "Scheduled"]).optional(),
  scheduledDate: z.string().optional(),
  applyDeviceManagement: z.boolean().optional().default(false),
  enableSatellite: z.boolean().default(false),
  satellitePremiumRequired: z.boolean().default(true),
  satellitePremiumPrice: z.number().min(0).optional(),
  satelliteDataAllowance: z.number().int().positive().optional(),
  status: z.enum(["draft", "active", "inactive"]).default("draft"),
  userId: z.string().optional(),
  isGlobal: z.boolean().default(false),
  hotspotRoamingLimit: z.number().optional(),
  limitHotspotDevices: z.boolean().optional(),
  maxHotspotDevices: z.number().optional(),
  limitVideoResolution: z.boolean().optional(),
  appliesToHome: z.boolean().optional(),
  appliesToRoam: z.boolean().optional(),
});

// CMS Knowledge Base System

// CMS Articles table - main content repository
export const cmsArticles = pgTable("cms_articles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  title: text("title").notNull(),
  summary: text("summary"),
  content: text("content").notNull(), // Main article content (markdown or HTML)
  
  // Audience targeting
  audienceRole: text("audience_role").notNull(), // "engineer" | "retail" | "support" | "all"
  
  // Categorization
  category: text("category").notNull(), // e.g., "Technical", "Product", "Troubleshooting", "Policy"
  tags: text("tags").array(), // Searchable tags
  market: text("market").notNull().default("all"), // "USA" | "MEX" | "all"
  channel: text("channel").notNull().default("help_center"), // "help_center" | "support_page" | "both"
  
  // Workflow state
  status: text("status").notNull().default("draft"), // "draft" | "in_review" | "approved" | "published" | "archived"
  currentVersion: integer("current_version").default(1),
  
  // Publishing
  publishedAt: timestamp("published_at"),
  publishedBy: varchar("published_by").references(() => users.id, { onDelete: "set null" }),
  
  // Google Cloud references
  gcpDocId: text("gcp_doc_id"), // Firestore document ID
  gcpStoragePath: text("gcp_storage_path"), // Cloud Storage path for assets

  // Walkthrough provenance (Task #767): set when the article was generated
  // from a walkthrough capture run. Enables regeneration (new version of the
  // same article) and "walkthrough" filtering.
  origin: text("origin"), // null | "walkthrough"
  sourceScenarioId: varchar("source_scenario_id"),
  sourceRunId: varchar("source_run_id"),

  // Ownership
  createdBy: varchar("created_by").references(() => users.id, { onDelete: "set null" }).notNull(),
  updatedBy: varchar("updated_by").references(() => users.id, { onDelete: "set null" }),
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// CMS Article Versions table - version history tracking
export const cmsArticleVersions = pgTable("cms_article_versions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  articleId: varchar("article_id").references(() => cmsArticles.id, { onDelete: "cascade" }).notNull(),
  versionNumber: integer("version_number").notNull(),
  
  // Version content snapshot
  title: text("title").notNull(),
  summary: text("summary"),
  content: text("content").notNull(),
  audienceRole: text("audience_role").notNull(),
  category: text("category").notNull(),
  tags: text("tags").array(),
  
  // Change tracking
  changeSummary: text("change_summary"), // What changed in this version
  
  // Google Cloud references
  gcpDocSnapshotPath: text("gcp_doc_snapshot_path"), // Firestore snapshot path
  notebookLmAssetId: varchar("notebook_lm_asset_id"), // Reference to generated audio/video
  
  // Version metadata
  createdBy: varchar("created_by").references(() => users.id, { onDelete: "set null" }).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

// CMS Assets table - documents, images, media files
export const cmsAssets = pgTable("cms_assets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  articleId: varchar("article_id").references(() => cmsArticles.id, { onDelete: "cascade" }), // Optional: can be standalone
  
  // Asset details
  name: text("name").notNull(),
  description: text("description"),
  type: text("type").notNull(), // "document" | "image" | "video" | "audio" | "av_overview"
  mimeType: text("mime_type").notNull(),
  fileSize: integer("file_size"), // Size in bytes
  
  // Storage
  gcpStorageUri: text("gcp_storage_uri").notNull(), // Cloud Storage URI (gs://bucket/path)
  gcpSignedUrl: text("gcp_signed_url"), // Temporary signed URL
  signedUrlExpiry: timestamp("signed_url_expiry"), // When signed URL expires
  
  // Security
  checksum: text("checksum"), // File hash for integrity verification
  
  // Workflow state
  status: text("status").notNull().default("pending"), // "pending" | "approved" | "rejected"
  
  // Approval tracking
  uploadedBy: varchar("uploaded_by").references(() => users.id, { onDelete: "set null" }).notNull(),
  approvedBy: varchar("approved_by").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at"),
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// CMS Workflows table - approval workflow tracking
export const cmsWorkflows = pgTable("cms_workflows", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  articleId: varchar("article_id").references(() => cmsArticles.id, { onDelete: "cascade" }).notNull(),
  
  // Workflow state
  state: text("state").notNull().default("draft"), // "draft" | "in_review" | "approved" | "rejected" | "published" | "archived"
  
  // Assignment
  assignedTo: varchar("assigned_to").references(() => users.id, { onDelete: "set null" }), // Reviewer
  
  // Tracking
  submittedAt: timestamp("submitted_at"), // When submitted for review
  reviewedAt: timestamp("reviewed_at"), // When review completed
  dueDate: timestamp("due_date"), // Review deadline
  
  // Notes and feedback
  submissionNotes: text("submission_notes"), // Notes from author
  reviewNotes: text("review_notes"), // Feedback from reviewer
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// CMS Audit Log table - comprehensive audit trail
export const cmsAuditLog = pgTable("cms_audit_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  
  // Entity tracking
  entityType: text("entity_type").notNull(), // "article" | "asset" | "workflow" | "version"
  entityId: varchar("entity_id").notNull(), // ID of the entity
  
  // Action tracking
  action: text("action").notNull(), // "create" | "update" | "delete" | "submit" | "approve" | "reject" | "publish" | "archive"
  
  // Actor
  actorId: varchar("actor_id").references(() => users.id, { onDelete: "set null" }).notNull(),
  actorName: text("actor_name"), // Cached for display
  actorRole: text("actor_role"), // Role at time of action
  
  // Change details
  changesBefore: jsonb("changes_before"), // State before action
  changesAfter: jsonb("changes_after"), // State after action
  metadata: jsonb("metadata"), // Additional context
  
  // Request details
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  
  createdAt: timestamp("created_at").defaultNow(),
});

// CMS Schemas for validation
export const insertCmsArticleSchema = createInsertSchema(cmsArticles).omit({
  id: true,
  currentVersion: true,
  publishedAt: true,
  publishedBy: true,
  gcpDocId: true,
  gcpStoragePath: true,
  createdBy: true,
  updatedBy: true,
  createdAt: true,
  updatedAt: true,
});

export const cmsArticleValidationSchema = z.object({
  title: z.string().min(1, "Title is required").max(200),
  summary: z.string().max(500).optional(),
  content: z.string().min(1, "Content is required"),
  audienceRole: z.enum(["engineer", "retail", "support", "all"]),
  category: z.string().min(1, "Category is required"),
  tags: z.array(z.string()).optional().default([]),
  market: z.string().optional().default("all"),
  channel: z.enum(["help_center", "support_page", "both"]).default("help_center"),
  status: z.enum(["draft", "in_review", "approved", "published", "archived"]).default("draft"),
});

export const insertCmsArticleVersionSchema = createInsertSchema(cmsArticleVersions).omit({
  id: true,
  createdAt: true,
});

export const insertCmsAssetSchema = createInsertSchema(cmsAssets).omit({
  id: true,
  gcpSignedUrl: true,
  signedUrlExpiry: true,
  approvedBy: true,
  approvedAt: true,
  createdAt: true,
  updatedAt: true,
});

export const cmsAssetValidationSchema = z.object({
  articleId: z.string().optional(),
  name: z.string().min(1, "Asset name is required"),
  description: z.string().optional(),
  type: z.enum(["document", "image", "video", "audio", "av_overview"]),
  mimeType: z.string().min(1),
  fileSize: z.number().int().positive().optional(),
  gcpStorageUri: z.string().min(1),
  checksum: z.string().optional(),
  status: z.enum(["pending", "approved", "rejected"]).default("pending"),
});

export const insertCmsWorkflowSchema = createInsertSchema(cmsWorkflows).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const cmsWorkflowValidationSchema = z.object({
  articleId: z.string().min(1),
  state: z.enum(["draft", "in_review", "approved", "rejected", "published", "archived"]).default("draft"),
  assignedTo: z.string().optional(),
  submittedAt: z.string().datetime().optional(),
  reviewedAt: z.string().datetime().optional(),
  dueDate: z.string().datetime().optional(),
  submissionNotes: z.string().optional(),
  reviewNotes: z.string().optional(),
});

export const insertCmsAuditLogSchema = createInsertSchema(cmsAuditLog).omit({
  id: true,
  createdAt: true,
});

export const cmsAuditLogValidationSchema = z.object({
  entityType: z.enum(["article", "asset", "workflow", "version"]),
  entityId: z.string().min(1),
  action: z.enum(["create", "update", "delete", "submit", "approve", "reject", "publish", "archive"]),
  actorId: z.string().min(1),
  actorName: z.string().optional(),
  actorRole: z.string().optional(),
  changesBefore: z.any().optional(),
  changesAfter: z.any().optional(),
  metadata: z.any().optional(),
  ipAddress: z.string().optional(),
  userAgent: z.string().optional(),
});

// CMS Types
export type CmsArticle = typeof cmsArticles.$inferSelect;
export type InsertCmsArticle = z.infer<typeof insertCmsArticleSchema>;
export type ValidatedCmsArticle = z.infer<typeof cmsArticleValidationSchema>;

export type CmsArticleVersion = typeof cmsArticleVersions.$inferSelect;
export type InsertCmsArticleVersion = z.infer<typeof insertCmsArticleVersionSchema>;

export type CmsAsset = typeof cmsAssets.$inferSelect;
export type InsertCmsAsset = z.infer<typeof insertCmsAssetSchema>;
export type ValidatedCmsAsset = z.infer<typeof cmsAssetValidationSchema>;

export type CmsWorkflow = typeof cmsWorkflows.$inferSelect;
export type InsertCmsWorkflow = z.infer<typeof insertCmsWorkflowSchema>;
export type ValidatedCmsWorkflow = z.infer<typeof cmsWorkflowValidationSchema>;

export type CmsAuditLog = typeof cmsAuditLog.$inferSelect;
export type InsertCmsAuditLog = z.infer<typeof insertCmsAuditLogSchema>;
export type ValidatedCmsAuditLog = z.infer<typeof cmsAuditLogValidationSchema>;

// ============================================
// SSO / Enterprise Identity Management Tables
// ============================================

// IdP Templates - Pre-configured templates for major identity providers
export const idpTemplates = pgTable("idp_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  providerName: text("provider_name").notNull().unique(), // "azure_ad", "google_workspace", "okta", etc.
  displayName: text("display_name").notNull(), // "Microsoft Azure AD / Entra ID"
  logoUrl: text("logo_url"), // Provider logo
  protocols: jsonb("protocols").notNull().default(['SAML2']), // ["SAML2", "OIDC"]
  scimSupported: boolean("scim_supported").default(false),
  
  // Pre-configured metadata patterns
  metadataUrlPattern: text("metadata_url_pattern"), // e.g., "https://login.microsoftonline.com/{tenant}/federationmetadata/saml2/metadata"
  
  // Default attribute mappings
  defaultAttributeMappings: jsonb("default_attribute_mappings"), // Pre-configured claim mappings
  
  // Setup instructions (markdown)
  setupInstructions: text("setup_instructions"),
  
  // Provider-specific configuration hints
  configHints: jsonb("config_hints"), // { "entityIdFormat": "...", "nameIdFormat": "..." }
  
  isActive: boolean("is_active").default(true),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Enterprise SSO Tenants - Core SSO configuration per organization
export const enterpriseTenants = pgTable("enterprise_tenants", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  
  // Tenant identification
  tenantName: text("tenant_name").notNull(),
  domainName: text("domain_name").notNull().unique(), // Corporate domain (e.g., "acme.com")
  metadataUrlSlug: text("metadata_url_slug").unique(), // Unique slug for SP metadata URL
  
  // Protocol configuration
  protocol: text("protocol").notNull().default("SAML2"), // "SAML2" | "OIDC"
  idpTemplateId: varchar("idp_template_id").references(() => idpTemplates.id, { onDelete: "set null" }),
  
  // SAML-specific configuration
  idpEntityId: text("idp_entity_id"), // Identity Provider Entity ID
  idpMetadataXml: text("idp_metadata_xml"), // Imported IdP metadata XML
  idpSsoUrl: text("idp_sso_url"), // IdP SSO URL (extracted or manual)
  idpSloUrl: text("idp_slo_url"), // IdP SLO URL
  spEntityId: text("sp_entity_id"), // Service Provider Entity ID (auto-generated)
  
  // OIDC-specific configuration
  oidcClientId: text("oidc_client_id"),
  oidcClientSecretEncrypted: text("oidc_client_secret_encrypted"),
  oidcIssuerUrl: text("oidc_issuer_url"),
  oidcAuthorizationUrl: text("oidc_authorization_url"),
  oidcTokenUrl: text("oidc_token_url"),
  oidcUserInfoUrl: text("oidc_userinfo_url"),
  oidcJwksUri: text("oidc_jwks_uri"),
  
  // Session configuration
  sessionTimeoutHrs: integer("session_timeout_hrs").default(8),
  idleTimeoutMins: integer("idle_timeout_mins").default(30),
  sloEnabled: boolean("slo_enabled").default(true),
  
  // SCIM configuration
  scimEnabled: boolean("scim_enabled").default(false),
  scimTokenHash: text("scim_token_hash"), // Hashed SCIM API token
  scimTokenLastRotated: timestamp("scim_token_last_rotated"),
  scimEndpointUrl: text("scim_endpoint_url"), // Auto-generated SCIM endpoint
  
  // Security settings
  ipAllowlist: jsonb("ip_allowlist"), // Array of allowed IP ranges
  requireSignedAssertions: boolean("require_signed_assertions").default(true),
  requireEncryptedAssertions: boolean("require_encrypted_assertions").default(false),
  signatureAlgorithm: text("signature_algorithm").default("RSA-SHA256"),
  
  // Role mapping
  defaultRole: text("default_role").default("user"), // Default role for new SSO users
  adminGroupClaim: text("admin_group_claim"), // Claim value that grants admin role
  
  // Status and lifecycle
  status: text("status").default("pending"), // "pending" | "configuring" | "testing" | "active" | "suspended"
  verificationToken: text("verification_token"), // Domain verification token
  domainVerified: boolean("domain_verified").default(false),
  lastSsoLoginAt: timestamp("last_sso_login_at"),
  
  // Audit
  createdBy: varchar("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Tenant Certificates - X.509 certificate management for SAML
export const tenantCertificates = pgTable("tenant_certificates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").references(() => enterpriseTenants.id, { onDelete: "cascade" }).notNull(),
  
  // Certificate details
  certificateType: text("certificate_type").notNull(), // "signing" | "encryption" | "idp_signing"
  certificatePurpose: text("certificate_purpose").default("sp"), // "sp" (service provider) | "idp" (identity provider)
  
  // Certificate data
  thumbprint: text("thumbprint").notNull(), // SHA-256 fingerprint
  serialNumber: text("serial_number"),
  subject: text("subject"), // Certificate subject DN
  issuer: text("issuer"), // Certificate issuer DN
  pemData: text("pem_data").notNull(), // PEM-encoded certificate (public key only for IdP certs)
  privateKeyEncrypted: text("private_key_encrypted"), // Encrypted private key (for SP certs only)
  
  // Validity
  validFrom: timestamp("valid_from").notNull(),
  validTo: timestamp("valid_to").notNull(),
  
  // Key details
  keySize: integer("key_size"), // RSA key size (2048, 4096)
  signatureAlgorithm: text("signature_algorithm"), // "SHA256withRSA", etc.
  
  // Status
  isActive: boolean("is_active").default(true),
  isPrimary: boolean("is_primary").default(false), // Primary cert for signing
  
  // Audit
  uploadedBy: varchar("uploaded_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// SSO Attribute Mappings - IdP to internal field mappings
export const ssoAttributeMappings = pgTable("sso_attribute_mappings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").references(() => enterpriseTenants.id, { onDelete: "cascade" }).notNull(),
  
  // Mapping definition
  externalAttribute: text("external_attribute").notNull(), // IdP claim/attribute name
  internalField: text("internal_field").notNull(), // OXIO user field (email, name, role, etc.)
  
  // Transform options
  transformStrategy: text("transform_strategy").default("direct"), // "direct" | "lowercase" | "uppercase" | "regex" | "lookup" | "split"
  transformConfig: jsonb("transform_config"), // Strategy-specific config (regex pattern, lookup table, etc.)
  
  // Handling
  fallbackValue: text("fallback_value"), // Default value if attribute missing
  isRequired: boolean("is_required").default(false), // Fail SSO if missing
  
  // Ordering
  sortOrder: integer("sort_order").default(0),
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// SSO Audit Events - Comprehensive compliance logging
export const ssoAuditEvents = pgTable("sso_audit_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").references(() => enterpriseTenants.id, { onDelete: "set null" }),
  
  // Event classification
  eventType: text("event_type").notNull(), // "login_attempt" | "login_success" | "login_failure" | "logout" | "slo" | "scim_provision" | "scim_deprovision" | "scim_update" | "config_change" | "certificate_upload" | "certificate_expire" | "token_rotation"
  eventCategory: text("event_category").notNull(), // "authentication" | "provisioning" | "configuration" | "security"
  
  // Actor information
  actorUserId: varchar("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  actorEmail: text("actor_email"),
  externalSubjectId: text("external_subject_id"), // IdP subject identifier (NameID)
  externalSessionId: text("external_session_id"), // IdP session ID
  
  // Request context
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  requestId: text("request_id"), // Correlation ID
  
  // Event details
  status: text("status").notNull(), // "success" | "failure" | "warning"
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  
  // Additional context
  metadata: jsonb("metadata"), // Additional event-specific data
  samlRequestId: text("saml_request_id"), // SAML Request ID for correlation
  
  // Timestamps
  occurredAt: timestamp("occurred_at").defaultNow().notNull(),
  processedAt: timestamp("processed_at"),
});

// SSO User Sessions - Track SSO sessions for SLO support
export const ssoUserSessions = pgTable("sso_user_sessions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").references(() => enterpriseTenants.id, { onDelete: "cascade" }).notNull(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  
  // Session identifiers
  sessionIndex: text("session_index"), // SAML SessionIndex for SLO
  nameId: text("name_id"), // SAML NameID
  nameIdFormat: text("name_id_format"),
  
  // Session state
  isActive: boolean("is_active").default(true),
  lastActivityAt: timestamp("last_activity_at").defaultNow(),
  
  // Context
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  
  createdAt: timestamp("created_at").defaultNow(),
  expiresAt: timestamp("expires_at"),
});

// ============================================
// SSO Schema Exports
// ============================================

// IdP Templates
export const insertIdpTemplateSchema = createInsertSchema(idpTemplates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const idpTemplateValidationSchema = z.object({
  providerName: z.string().min(1, "Provider name is required").regex(/^[a-z0-9_]+$/, "Provider name must be lowercase alphanumeric with underscores"),
  displayName: z.string().min(1, "Display name is required"),
  logoUrl: z.string().url().optional().nullable(),
  protocols: z.array(z.enum(["SAML2", "OIDC"])).min(1, "At least one protocol required"),
  scimSupported: z.boolean().default(false),
  metadataUrlPattern: z.string().optional().nullable(),
  defaultAttributeMappings: z.any().optional(),
  setupInstructions: z.string().optional().nullable(),
  configHints: z.any().optional(),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});

export type IdpTemplate = typeof idpTemplates.$inferSelect;
export type InsertIdpTemplate = z.infer<typeof insertIdpTemplateSchema>;
export type ValidatedIdpTemplate = z.infer<typeof idpTemplateValidationSchema>;

// Enterprise Tenants
export const insertEnterpriseTenantSchema = createInsertSchema(enterpriseTenants).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

const optionalUrl = z.preprocess(
  (val) => (val === "" || val === undefined ? null : val),
  z.string().url().nullable()
).optional();

const optionalString = z.preprocess(
  (val) => (val === "" || val === undefined ? null : val),
  z.string().nullable()
).optional();

export const enterpriseTenantValidationSchema = z.object({
  tenantName: z.string().min(1, "Tenant name is required").max(100),
  domainName: z.string().min(1, "Domain is required").regex(/^[a-zA-Z0-9][a-zA-Z0-9-_.]*\.[a-zA-Z]{2,}$/, "Invalid domain format"),
  metadataUrlSlug: z.string().optional().nullable(),
  protocol: z.enum(["SAML2", "OIDC"]),
  idpTemplateId: optionalString,
  organizationId: optionalString,
  brandId: optionalString,
  
  // SAML config
  idpEntityId: optionalString,
  idpMetadataXml: optionalString,
  idpSsoUrl: optionalUrl,
  idpSloUrl: optionalUrl,
  
  // OIDC config
  oidcClientId: optionalString,
  oidcIssuerUrl: optionalUrl,
  
  // Session config
  sessionTimeoutHrs: z.number().int().min(1).max(24).default(8),
  idleTimeoutMins: z.number().int().min(5).max(120).default(30),
  sloEnabled: z.boolean().default(true),
  
  // SCIM config
  scimEnabled: z.boolean().default(false),
  
  // Security
  ipAllowlist: z.array(z.string()).optional(),
  requireSignedAssertions: z.boolean().default(true),
  requireEncryptedAssertions: z.boolean().default(false),
  
  // Role mapping
  defaultRole: z.enum(["user", "tester", "admin", "partner"]).default("user"),
  adminGroupClaim: optionalString,
  
  status: z.enum(["pending", "configuring", "testing", "active", "suspended"]).default("pending"),
});

export type EnterpriseTenant = typeof enterpriseTenants.$inferSelect;
export type InsertEnterpriseTenant = z.infer<typeof insertEnterpriseTenantSchema>;
export type ValidatedEnterpriseTenant = z.infer<typeof enterpriseTenantValidationSchema>;

// Tenant Certificates
export const insertTenantCertificateSchema = createInsertSchema(tenantCertificates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const tenantCertificateValidationSchema = z.object({
  tenantId: z.string().min(1, "Tenant ID is required"),
  certificateType: z.enum(["signing", "encryption", "idp_signing"]),
  certificatePurpose: z.enum(["sp", "idp"]).default("sp"),
  thumbprint: z.string().min(1, "Thumbprint is required"),
  serialNumber: z.string().optional().nullable(),
  subject: z.string().optional().nullable(),
  issuer: z.string().optional().nullable(),
  pemData: z.string().min(1, "Certificate PEM data is required"),
  privateKeyEncrypted: z.string().optional().nullable(),
  validFrom: z.string().datetime(),
  validTo: z.string().datetime(),
  keySize: z.number().int().min(2048).optional(),
  signatureAlgorithm: z.string().optional().nullable(),
  isActive: z.boolean().default(true),
  isPrimary: z.boolean().default(false),
});

export type TenantCertificate = typeof tenantCertificates.$inferSelect;
export type InsertTenantCertificate = z.infer<typeof insertTenantCertificateSchema>;
export type ValidatedTenantCertificate = z.infer<typeof tenantCertificateValidationSchema>;

// SSO Attribute Mappings
export const insertSsoAttributeMappingSchema = createInsertSchema(ssoAttributeMappings).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const ssoAttributeMappingValidationSchema = z.object({
  tenantId: z.string().min(1, "Tenant ID is required"),
  externalAttribute: z.string().min(1, "External attribute is required"),
  internalField: z.enum(["email", "name", "firstName", "lastName", "role", "profileImage", "department", "title", "phone"]),
  transformStrategy: z.enum(["direct", "lowercase", "uppercase", "regex", "lookup", "split"]).default("direct"),
  transformConfig: z.any().optional(),
  fallbackValue: z.string().optional().nullable(),
  isRequired: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
});

export type SsoAttributeMapping = typeof ssoAttributeMappings.$inferSelect;
export type InsertSsoAttributeMapping = z.infer<typeof insertSsoAttributeMappingSchema>;
export type ValidatedSsoAttributeMapping = z.infer<typeof ssoAttributeMappingValidationSchema>;

// SSO Audit Events
export const insertSsoAuditEventSchema = createInsertSchema(ssoAuditEvents).omit({
  id: true,
  occurredAt: true,
});

export const ssoAuditEventValidationSchema = z.object({
  tenantId: z.string().optional().nullable(),
  eventType: z.enum([
    "login_attempt", "login_success", "login_failure", "logout", "slo",
    "scim_provision", "scim_deprovision", "scim_update",
    "config_change", "certificate_upload", "certificate_expire", "token_rotation"
  ]),
  eventCategory: z.enum(["authentication", "provisioning", "configuration", "security"]),
  actorUserId: z.string().optional().nullable(),
  actorEmail: z.string().email().optional().nullable(),
  externalSubjectId: z.string().optional().nullable(),
  externalSessionId: z.string().optional().nullable(),
  ipAddress: z.string().optional().nullable(),
  userAgent: z.string().optional().nullable(),
  requestId: z.string().optional().nullable(),
  status: z.enum(["success", "failure", "warning"]),
  errorCode: z.string().optional().nullable(),
  errorMessage: z.string().optional().nullable(),
  metadata: z.any().optional(),
  samlRequestId: z.string().optional().nullable(),
});

export type SsoAuditEvent = typeof ssoAuditEvents.$inferSelect;
export type InsertSsoAuditEvent = z.infer<typeof insertSsoAuditEventSchema>;
export type ValidatedSsoAuditEvent = z.infer<typeof ssoAuditEventValidationSchema>;

// SSO User Sessions
export const insertSsoUserSessionSchema = createInsertSchema(ssoUserSessions).omit({
  id: true,
  createdAt: true,
});

export type SsoUserSession = typeof ssoUserSessions.$inferSelect;
export type InsertSsoUserSession = z.infer<typeof insertSsoUserSessionSchema>;

// ======================================
// State Tax Configurations
// ======================================

export const stateTaxConfigurations = pgTable("state_tax_configurations", {
  id: serial("id").primaryKey(),
  stateCode: varchar("state_code", { length: 2 }).notNull(), // e.g., "AL", "CA"
  stateName: text("state_name").notNull().unique(), // e.g., "Alabama", "California"
  taxes: jsonb("taxes").notNull().$type<Array<{
    name: string;
    rate: number;
    outrightFee: number;
    appliesToData: number;
    appliesToAccess: number;
    appliesToVoice: number;
    appliesToIldVoice: number;
    appliesToSms: number;
  }>>(),
  totalTransactionTax: decimal("total_transaction_tax", { precision: 10, scale: 4 }).notNull(),
  notes: text("notes"),
  isActive: boolean("is_active").default(true),
  lastUpdatedAt: timestamp("last_updated_at").defaultNow().notNull(),
  lastUpdatedByUserId: varchar("last_updated_by_user_id").references(() => users.id),
  lastUpdatedByUserName: text("last_updated_by_user_name"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertStateTaxConfigurationSchema = createInsertSchema(stateTaxConfigurations).omit({
  id: true,
  createdAt: true,
});

export const updateStateTaxConfigurationSchema = z.object({
  taxes: z.array(z.object({
    name: z.string().min(1),
    rate: z.number().min(0),
    outrightFee: z.number().min(0),
    appliesToData: z.number().min(0),
    appliesToAccess: z.number().min(0),
    appliesToVoice: z.number().min(0),
    appliesToIldVoice: z.number().min(0),
    appliesToSms: z.number().min(0),
  })),
  totalTransactionTax: z.number().min(0),
  notes: z.string().optional().nullable(),
  isActive: z.boolean().optional(),
});

export type StateTaxConfiguration = typeof stateTaxConfigurations.$inferSelect;
export type InsertStateTaxConfiguration = z.infer<typeof insertStateTaxConfigurationSchema>;
export type UpdateStateTaxConfiguration = z.infer<typeof updateStateTaxConfigurationSchema>;

// Coverage Hexagons table for H3-based network coverage mapping
export const coverageHexagons = pgTable("coverage_hexagons", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  // H3 hexagon index (resolution 15 for ~10ft). NOT unique any more — Task
  // #246 brand-scoping means the same hex may appear once globally and once
  // per brand. Uniqueness is enforced by manual select-then-upsert against
  // (h3_index, brand_id) in coverage-exclusions.ts.
  h3Index: varchar("h3_index", { length: 20 }).notNull(),
  countryCode: varchar("country_code", { length: 3 }).notNull(), // ISO 3166-1 alpha-2 or alpha-3
  coverageStatus: text("coverage_status").notNull().default("covered"), // "covered" | "partial" | "dead_zone" | "unverified"
  // Task #246 — structured exclusion category. Null on baseline-covered rows.
  exclusionCategory: text("exclusion_category"), // "brand_excluded" | "no_coverage" | "temporary_outage" | null
  brandId: varchar("brand_id"), // Optional brand scope for the exclusion (nullable = global / non-brand-scoped)
  outageStartsAt: timestamp("outage_starts_at"), // For temporary outages, paired with expiresAt + isPermanent
  signalStrength: integer("signal_strength"), // 0-100 representing signal quality
  networkType: text("network_type"), // "5G" | "LTE" | "3G" | "2G"
  dataSource: text("data_source").notNull().default("manual"), // "manual" | "crowdsourced" | "carrier" | "agent"
  verificationStatus: text("verification_status").default("unverified"), // "verified" | "unverified" | "disputed"
  lastVerifiedAt: timestamp("last_verified_at"),
  reportCount: integer("report_count").default(0), // Number of reports/data points
  isPermanent: boolean("is_permanent").default(true), // Whether this is a permanent dead zone
  expiresAt: timestamp("expires_at"), // For temporary dead zones, when they expire
  metadata: jsonb("metadata"), // Additional data like carrier info, speed tests, lat/lng
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Coverage Data Sources for tracking external data feeds
export const coverageDataSources = pgTable("coverage_data_sources", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  sourceType: text("source_type").notNull(), // "api" | "file_upload" | "crowdsourced" | "agent"
  endpoint: text("endpoint"), // API endpoint or file location
  authType: text("auth_type"), // "api_key" | "oauth" | "bearer" | "none"
  isActive: boolean("is_active").default(true),
  lastSyncAt: timestamp("last_sync_at"),
  syncFrequencyMinutes: integer("sync_frequency_minutes").default(60),
  countryScope: jsonb("country_scope"), // Array of country codes this source covers
  errorCount: integer("error_count").default(0),
  lastError: text("last_error"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Coverage Update Log for tracking changes
export const coverageUpdateLog = pgTable("coverage_update_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  dataSourceId: varchar("data_source_id").references(() => coverageDataSources.id, { onDelete: "set null" }),
  action: text("action").notNull(), // "bulk_import" | "single_update" | "exclusion_upload" | "agent_scan"
  hexagonsAffected: integer("hexagons_affected").default(0),
  importedBy: varchar("imported_by").references(() => users.id, { onDelete: "set null" }),
  fileName: text("file_name"), // For file uploads
  summary: jsonb("summary"), // Summary of changes
  createdAt: timestamp("created_at").defaultNow(),
});

// Schemas for coverage hexagons
export const insertCoverageHexagonSchema = createInsertSchema(coverageHexagons).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const coverageHexagonValidationSchema = z.object({
  h3Index: z.string().min(15, "H3 index must be at least 15 characters"),
  countryCode: z.string().min(2).max(3),
  coverageStatus: z.enum(["covered", "partial", "dead_zone", "unverified"]).default("covered"),
  signalStrength: z.number().min(0).max(100).optional(),
  networkType: z.enum(["5G", "LTE", "3G", "2G"]).optional(),
  dataSource: z.enum(["manual", "crowdsourced", "carrier", "agent"]).default("manual"),
  verificationStatus: z.enum(["verified", "unverified", "disputed"]).default("unverified"),
  isPermanent: z.boolean().default(true),
  expiresAt: z.string().datetime().optional().nullable(),
  metadata: z.any().optional(),
});

export type CoverageHexagon = typeof coverageHexagons.$inferSelect;
export type InsertCoverageHexagon = z.infer<typeof insertCoverageHexagonSchema>;

// Schemas for coverage data sources
export const insertCoverageDataSourceSchema = createInsertSchema(coverageDataSources).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type CoverageDataSource = typeof coverageDataSources.$inferSelect;
export type InsertCoverageDataSource = z.infer<typeof insertCoverageDataSourceSchema>;

// ===== Task #246 — Exclusion category enum & shared validators =====

export const EXCLUSION_CATEGORIES = [
  "brand_excluded",
  "no_coverage",
  "temporary_outage",
] as const;
export type ExclusionCategory = (typeof EXCLUSION_CATEGORIES)[number];

const exclusionCategoryEnum = z.enum(EXCLUSION_CATEGORIES);
const ranTypeEnum = z.enum(["lac", "cell_id"]);
const technologyEnum = z.enum(["2G", "3G", "LTE", "5G"]);
const ranSourceEnum = z.enum([
  "manual_single",
  "bulk_csv",
  "bulk_json",
  "api",
  "mcp",
]);

// Single-row schema (per-zone) — accepted by both JSON and CSV bulk paths.
export const exclusionZoneRowSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  radius: z.number().min(1).optional(),
  // Backward-compat: keep `status`, derive category if missing.
  status: z
    .enum(["dead_zone", "partial", "unverified", "covered"])
    .default("dead_zone"),
  category: exclusionCategoryEnum.optional(),
  reason: z.string().optional(),
  // Time context — only meaningful for temporary_outage.
  startsAt: z.string().datetime().optional().nullable(),
  endsAt: z.string().datetime().optional().nullable(),
  isPermanent: z.boolean().optional(),
});
export type ExclusionZoneRow = z.infer<typeof exclusionZoneRowSchema>;

// Schema for bulk exclusion zone upload (JSON)
export const bulkExclusionUploadSchema = z.object({
  zones: z.array(exclusionZoneRowSchema),
  countryCode: z.string().min(2).max(3),
  dataSource: z.string().default("manual"),
  // Top-level defaults applied to rows without an override.
  category: exclusionCategoryEnum.optional(),
  brandId: z.string().optional().nullable(),
});

export type BulkExclusionUpload = z.infer<typeof bulkExclusionUploadSchema>;

// Single-add API payload — the form variant of one row + country/brand.
export const singleExclusionInputSchema = exclusionZoneRowSchema.extend({
  countryCode: z.string().min(2).max(3),
  brandId: z.string().optional().nullable(),
  category: exclusionCategoryEnum.optional(),
  dataSource: z.string().default("manual"),
});
export type SingleExclusionInput = z.infer<typeof singleExclusionInputSchema>;

// ===== Task #246 — Cell Node B registry =====
export const cellNodeBs = pgTable("cell_node_bs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id"), // Nullable for shared registry rows
  name: text("name").notNull(),
  mcc: varchar("mcc", { length: 4 }).notNull(),
  mnc: varchar("mnc", { length: 4 }).notNull(),
  latitude: decimal("latitude", { precision: 10, scale: 7 }),
  longitude: decimal("longitude", { precision: 10, scale: 7 }),
  vendor: text("vendor"),
  model: text("model"),
  technologies: text("technologies").array(), // ["2G","3G","LTE","5G"]
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCellNodeBSchema = createInsertSchema(cellNodeBs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const cellNodeBValidationSchema = z.object({
  brandId: z.string().optional().nullable(),
  name: z.string().min(1),
  mcc: z.string().min(1).max(4),
  mnc: z.string().min(1).max(4),
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  vendor: z.string().optional().nullable(),
  model: z.string().optional().nullable(),
  technologies: z.array(technologyEnum).optional(),
  metadata: z.any().optional(),
});

export type CellNodeB = typeof cellNodeBs.$inferSelect;
export type InsertCellNodeB = z.infer<typeof insertCellNodeBSchema>;

// ===== Task #246 — RAN identifier exclusions (LAC / Cell ID) =====
export const ranExclusions = pgTable("ran_exclusions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").notNull(),
  type: text("type").notNull(), // "lac" | "cell_id"
  identifier: text("identifier").notNull(),
  mcc: varchar("mcc", { length: 4 }).notNull(),
  mnc: varchar("mnc", { length: 4 }).notNull(),
  nodeBId: varchar("node_b_id"),
  technologies: text("technologies").array(),
  exclusionCategory: text("exclusion_category").notNull(), // brand_excluded | no_coverage | temporary_outage
  outageStartsAt: timestamp("outage_starts_at"),
  expiresAt: timestamp("expires_at"),
  isPermanent: boolean("is_permanent").default(true),
  status: text("status").notNull().default("active"), // active | inactive
  reason: text("reason"),
  source: text("source").notNull().default("manual_single"), // manual_single | bulk_csv | bulk_json | api | mcp
  externalRef: text("external_ref"), // Brand-supplied id when sourced from MCP
  createdBy: varchar("created_by"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertRanExclusionSchema = createInsertSchema(ranExclusions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const ranExclusionRowSchema = z.object({
  type: ranTypeEnum,
  identifier: z.string().min(1),
  mcc: z.string().min(1).max(4),
  mnc: z.string().min(1).max(4),
  nodeBId: z.string().optional().nullable(),
  technologies: z.array(technologyEnum).optional(),
  exclusionCategory: exclusionCategoryEnum.default("brand_excluded"),
  outageStartsAt: z.string().datetime().optional().nullable(),
  expiresAt: z.string().datetime().optional().nullable(),
  isPermanent: z.boolean().optional(),
  status: z.enum(["active", "inactive"]).default("active"),
  reason: z.string().optional().nullable(),
  externalRef: z.string().optional().nullable(),
  // Optional location for plotting when no nodeBId is supplied.
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
});
export type RanExclusionRow = z.infer<typeof ranExclusionRowSchema>;

export const ranExclusionBulkInputSchema = z.object({
  brandId: z.string().min(1),
  rows: z.array(ranExclusionRowSchema),
  source: ranSourceEnum.default("bulk_json"),
});
export type RanExclusionBulkInput = z.infer<typeof ranExclusionBulkInputSchema>;

export type RanExclusion = typeof ranExclusions.$inferSelect;
export type InsertRanExclusion = z.infer<typeof insertRanExclusionSchema>;

// ===== Task #246 — Rejection events (telemetry-side counter table) =====
export const exclusionRejectionEvents = pgTable("exclusion_rejection_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  ranExclusionId: varchar("ran_exclusion_id"),
  coverageHexagonId: varchar("coverage_hexagon_id"),
  brandId: varchar("brand_id").notNull(),
  subscriberId: varchar("subscriber_id"),
  cellId: text("cell_id"),
  lac: text("lac"),
  reasonCode: text("reason_code"),
  occurredAt: timestamp("occurred_at").notNull().defaultNow(),
});

export const insertExclusionRejectionEventSchema = createInsertSchema(
  exclusionRejectionEvents,
).omit({ id: true });

export type ExclusionRejectionEvent =
  typeof exclusionRejectionEvents.$inferSelect;
export type InsertExclusionRejectionEvent = z.infer<
  typeof insertExclusionRejectionEventSchema
>;

// ===== Task #246 — Brand MCP integration config =====
export const brandExclusionMcpConfigs = pgTable("brand_exclusion_mcp_configs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").notNull().unique(),
  isEnabled: boolean("is_enabled").notNull().default(false),
  endpointUrl: text("endpoint_url"),
  apiKey: text("api_key"), // encrypted at rest
  apiSecret: text("api_secret"), // encrypted at rest
  syncIntervalSeconds: integer("sync_interval_seconds"),
  defaultMcc: varchar("default_mcc", { length: 4 }),
  defaultMnc: varchar("default_mnc", { length: 4 }),
  dryRun: boolean("dry_run").notNull().default(false),
  lastSyncAt: timestamp("last_sync_at"),
  lastError: text("last_error"),
  recordsUnderMcpControl: integer("records_under_mcp_control")
    .notNull()
    .default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBrandExclusionMcpConfigSchema = createInsertSchema(
  brandExclusionMcpConfigs,
).omit({ id: true, createdAt: true, updatedAt: true });

export const brandExclusionMcpConfigInputSchema = z.object({
  isEnabled: z.boolean().default(false),
  endpointUrl: z.string().url().optional().nullable(),
  apiKey: z.string().optional().nullable(), // null/undefined = leave existing
  apiSecret: z.string().optional().nullable(),
  syncIntervalSeconds: z.number().int().min(60).optional().nullable(),
  defaultMcc: z.string().max(4).optional().nullable(),
  defaultMnc: z.string().max(4).optional().nullable(),
  dryRun: z.boolean().default(false),
});
export type BrandExclusionMcpConfigInput = z.infer<
  typeof brandExclusionMcpConfigInputSchema
>;

export type BrandExclusionMcpConfig =
  typeof brandExclusionMcpConfigs.$inferSelect;
export type InsertBrandExclusionMcpConfig = z.infer<
  typeof insertBrandExclusionMcpConfigSchema
>;

// MCP push payloads (validated inside the MCP server tools)
export const mcpExclusionUpsertSchema = z.object({
  externalRef: z.string().min(1),
  type: ranTypeEnum,
  identifier: z.string().min(1),
  mcc: z.string().optional(),
  mnc: z.string().optional(),
  technologies: z.array(technologyEnum).optional(),
  category: exclusionCategoryEnum.default("brand_excluded"),
  reason: z.string().optional().nullable(),
  outageStartsAt: z.string().datetime().optional().nullable(),
  expiresAt: z.string().datetime().optional().nullable(),
  isPermanent: z.boolean().optional(),
  status: z.enum(["active", "inactive"]).default("active"),
  nodeB: cellNodeBValidationSchema.partial().optional(),
});
export type McpExclusionUpsert = z.infer<typeof mcpExclusionUpsertSchema>;

// ===== eSIM Inventory & SIM Profile Management =====

// IMSI Providers (OXIO for USA/Mexico, partners for roaming)
export const imsiProviders = pgTable("imsi_providers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(), // "OXIO", "Partner A", etc.
  providerCode: text("provider_code").notNull().unique(), // Short code like "OXIO", "PTNR_A"
  coverageRegions: jsonb("coverage_regions").notNull().default(sql`'[]'::jsonb`), // ["USA", "Mexico"] or ["Roaming"]
  isOxioOwned: boolean("is_oxio_owned").default(false), // True for OXIO, false for partners
  isActive: boolean("is_active").default(true),
  contactInfo: jsonb("contact_info"), // Partner contact details
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// SIM Profiles - profile types that can be paired with plans
export const simProfiles = pgTable("sim_profiles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(), // "OXIO-US", "OXIO-MX", "Global-1", "Global-2"
  displayName: text("display_name"), // User-friendly display name
  description: text("description"),
  profileCode: text("profile_code").notNull().unique(), // Short code for internal use
  providerId: varchar("provider_id").references(() => imsiProviders.id, { onDelete: "set null" }),
  
  // Profile Keys for secure provisioning
  key1: text("key1"), // Primary key/credential
  key2: text("key2"), // Secondary key/credential
  
  // MCC/MNC Configuration
  mcc: varchar("mcc", { length: 3 }), // Mobile Country Code
  mnc: varchar("mnc", { length: 3 }), // Mobile Network Code
  providerName: text("provider_name"), // "Vodafone", "Telna", etc.
  providerEndpoint: text("provider_endpoint"), // API endpoint for provisioning
  providerConfig: jsonb("provider_config"), // Additional provider-specific config
  
  supportedNetworkTypes: jsonb("supported_network_types").default(sql`'["LTE", "5G"]'::jsonb`), // ["LTE", "5G", "3G"]
  coverageCountries: jsonb("coverage_countries").default(sql`'["USA"]'::jsonb`), // Countries this profile supports
  roamingEnabled: boolean("roaming_enabled").default(false),
  roamingPartners: jsonb("roaming_partners"), // Partner provider IDs for roaming
  
  // Profile Settings
  profileType: text("profile_type").default("consumer"), // "consumer" | "m2m" | "iot"
  dataLimit: integer("data_limit"), // Default data limit in MB
  voiceEnabled: boolean("voice_enabled").default(true),
  smsEnabled: boolean("sms_enabled").default(true),
  
  isActive: boolean("is_active").default(true),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Plan-Profile pairing (many-to-many)
export const planSimProfiles = pgTable("plan_sim_profiles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  planId: varchar("plan_id").references(() => plans.id, { onDelete: "cascade" }).notNull(),
  simProfileId: varchar("sim_profile_id").references(() => simProfiles.id, { onDelete: "cascade" }).notNull(),
  isPrimary: boolean("is_primary").default(false), // Primary profile for the plan
  createdAt: timestamp("created_at").defaultNow(),
});

// eSIM Inventory - tracking ICCIDs and their status
export const esimInventory = pgTable("esim_inventory", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  iccid: varchar("iccid", { length: 22 }).notNull().unique(), // 19-20 digit ICCID
  eid: varchar("eid", { length: 34 }), // 32-character EID for eSIM
  imsi: varchar("imsi", { length: 16 }), // IMSI if assigned
  status: text("status").notNull().default("available"), // "available" | "assigned" | "activated" | "suspended" | "deactivated" | "faulty"
  simProfileId: varchar("sim_profile_id").references(() => simProfiles.id, { onDelete: "set null" }),
  providerId: varchar("provider_id").references(() => imsiProviders.id, { onDelete: "set null" }),
  assignedPlanId: varchar("assigned_plan_id").references(() => plans.id, { onDelete: "set null" }),
  assignedUserId: varchar("assigned_user_id").references(() => users.id, { onDelete: "set null" }),
  activatedAt: timestamp("activated_at"),
  suspendedAt: timestamp("suspended_at"),
  batchId: text("batch_id"), // Batch from manufacturer
  manufacturerFile: text("manufacturer_file"), // Input/output file reference
  notes: text("notes"),
  lpaCode: text("lpa_code"),
  country: varchar("country", { length: 4 }),
  source: text("source"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Schemas for IMSI Providers
export const insertImsiProviderSchema = createInsertSchema(imsiProviders).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type ImsiProvider = typeof imsiProviders.$inferSelect;
export type InsertImsiProvider = z.infer<typeof insertImsiProviderSchema>;

// Country Carriers - admin-configurable carrier catalog per country used by the
// plan wizard's network-preference picker (replaces the hardcoded
// CARRIER_NETWORKS constant in client/src/lib/constants.tsx).
export const countryCarriers = pgTable("country_carriers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  country: text("country").notNull(), // matches COUNTRIES value, e.g. "United States"
  name: text("name").notNull(), // carrier display name, e.g. "AT&T"
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCountryCarrierSchema = createInsertSchema(countryCarriers, {
  country: z.string().trim().min(1, "Country is required"),
  name: z.string().trim().min(1, "Carrier name is required"),
}).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type CountryCarrier = typeof countryCarriers.$inferSelect;
export type InsertCountryCarrier = z.infer<typeof insertCountryCarrierSchema>;

// Schemas for SIM Profiles
export const insertSimProfileSchema = createInsertSchema(simProfiles).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type SimProfile = typeof simProfiles.$inferSelect;
export type InsertSimProfile = z.infer<typeof insertSimProfileSchema>;

// Schemas for Plan-SIM Profile pairing
export const insertPlanSimProfileSchema = createInsertSchema(planSimProfiles).omit({
  id: true,
  createdAt: true,
});
export type PlanSimProfile = typeof planSimProfiles.$inferSelect;
export type InsertPlanSimProfile = z.infer<typeof insertPlanSimProfileSchema>;

// Schemas for eSIM Inventory
export const insertEsimInventorySchema = createInsertSchema(esimInventory).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type EsimInventory = typeof esimInventory.$inferSelect;
export type InsertEsimInventory = z.infer<typeof insertEsimInventorySchema>;

// Status enum for validation
export const esimStatusSchema = z.enum(["available", "assigned", "activated", "suspended", "deactivated", "faulty"]);

// Relations for eSIM tables
import { relations } from "drizzle-orm";

export const imsiProvidersRelations = relations(imsiProviders, ({ many }) => ({
  simProfiles: many(simProfiles),
  esimInventory: many(esimInventory),
}));

export const simProfilesRelations = relations(simProfiles, ({ one, many }) => ({
  provider: one(imsiProviders, {
    fields: [simProfiles.providerId],
    references: [imsiProviders.id],
  }),
  planSimProfiles: many(planSimProfiles),
  esimInventory: many(esimInventory),
}));

export const planSimProfilesRelations = relations(planSimProfiles, ({ one }) => ({
  plan: one(plans, {
    fields: [planSimProfiles.planId],
    references: [plans.id],
  }),
  simProfile: one(simProfiles, {
    fields: [planSimProfiles.simProfileId],
    references: [simProfiles.id],
  }),
}));

// ===== OXIO Lines (eSIM line provisioning via OXIO) =====
export const oxioLines = pgTable("oxio_lines", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "set null" }),
  oxioEndUserId: text("oxio_end_user_id").notNull(),
  lineId: text("line_id").notNull().unique(),
  brandId: text("brand_id"),
  countryCode: varchar("country_code", { length: 4 }).notNull().default("US"),
  phoneNumber: text("phone_number"),
  iccid: varchar("iccid", { length: 22 }),
  activationUrl: text("activation_url"),
  activationCode: text("activation_code"),
  qrCodeUrl: text("qr_code_url"),
  status: text("status"),
  // First trustworthy local observation of an ACTIVE/ACTIVATED provider state.
  // Preserved even while subscription attribution is pending so a later link
  // can emit the activation at the observed time rather than the link time.
  activationObservedAt: timestamp("activation_observed_at", { withTimezone: true }),
  planId: text("plan_id"),
  lastError: text("last_error"),
  // Which OXIO environment this line was created/synced against ("staging" |
  // "production"). Lines from the other environment are skipped on refresh and
  // never sent to the current environment's API (Task #639).
  oxioEnvironment: text("oxio_environment"),
  // Task #655: stale-environment line credentials are ARCHIVED (never deleted)
  // when the deployment's OXIO environment changes. Archived rows stay
  // queryable history but are excluded from active-line guards and displays.
  archivedAt: timestamp("archived_at"),
  archiveReason: text("archive_reason"),
  // Task #728: set when the line's SIM credentials are known-bad — e.g. after
  // an eSIM swap OXIO reported a NEW ICCID but kept the OLD (already-consumed)
  // activation code. While set, the activation code/LPA/QR must never be
  // served to subscribers or staff as installable credentials.
  simFaultAt: timestamp("sim_fault_at"),
  simFaultReason: text("sim_fault_reason"),
  // Classification snapshot used by the transactional BrandIQ SIM-swap fact.
  // Never stores an ICCID/IMSI or activation credential.
  lastSimType: text("last_sim_type"),
  rawPayload: jsonb("raw_payload"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOxioLineSchema = createInsertSchema(oxioLines).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type OxioLine = typeof oxioLines.$inferSelect;
export type InsertOxioLine = z.infer<typeof insertOxioLineSchema>;

export const createOxioLineRequestSchema = z.object({
  userId: z.string().min(1),
  countryCode: z.string().min(2).max(4).default("US"),
  brandId: z.string().optional(),
  force: z.boolean().optional(),
  // Optional subscription linkage: ties the created line to a specific
  // subscription so self-serve SIM swap/number change resolve correctly.
  subscriptionId: z.number().int().positive().optional(),
  // Optional OXIO phone-number preference. When omitted, OXIO assigns a
  // random number (default behavior). When provided, we send
  // `phoneNumberRequirements.preferredAreaCode` per the BrandVNO createLine
  // spec. (There is no ZIP-code field in the spec.)
  preferredAreaCode: z
    .string()
    .regex(/^\d{3}$/, "Area code must be exactly 3 digits")
    .optional()
    .or(z.literal("")),
});
export type CreateOxioLineRequest = z.infer<typeof createOxioLineRequestSchema>;

// NOTE: The previous Gorse/MCP inventory sync configuration table and
// pull/push request schemas have been removed. With EMBEDDED eSIM lines
// provisioned through OXIO Create Line, no external ICCID inventory pool is
// required. Any future external inventory feed should be reintroduced as a
// generic, application-agnostic integration.

export const refreshOxioLineRequestSchema = z.object({
  userId: z.string().min(1, "userId is required"),
});

export const listOxioLinesQuerySchema = z.object({
  userId: z.string().min(1).optional(),
});

export const oxioLinesRelations = relations(oxioLines, ({ one }) => ({
  user: one(users, {
    fields: [oxioLines.userId],
    references: [users.id],
  }),
}));

export const esimInventoryRelations = relations(esimInventory, ({ one }) => ({
  simProfile: one(simProfiles, {
    fields: [esimInventory.simProfileId],
    references: [simProfiles.id],
  }),
  provider: one(imsiProviders, {
    fields: [esimInventory.providerId],
    references: [imsiProviders.id],
  }),
  assignedPlan: one(plans, {
    fields: [esimInventory.assignedPlanId],
    references: [plans.id],
  }),
  assignedUser: one(users, {
    fields: [esimInventory.assignedUserId],
    references: [users.id],
  }),
}));

// ===== Device Management - IMEI Blacklist =====

export const imeiBlacklist = pgTable("imei_blacklist", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  imei: varchar("imei", { length: 20 }).notNull().unique(), // 15-digit IMEI (TAC + Serial + Check digit)
  reason: text("reason"), // Reason for blacklisting
  status: text("status").notNull().default("active"), // "active" | "removed"
  addedBy: varchar("added_by").references(() => users.id, { onDelete: "set null" }),
  addedByName: text("added_by_name"), // Cached user name for display
  removedBy: varchar("removed_by").references(() => users.id, { onDelete: "set null" }),
  removedByName: text("removed_by_name"),
  removedAt: timestamp("removed_at"),
  removeReason: text("remove_reason"),
  batchId: text("batch_id"), // For bulk uploads
  sourceFile: text("source_file"), // Original filename for bulk uploads
  lastAuditAction: text("last_audit_action"), // "disconnected" | "flagged" | null
  lastAuditAt: timestamp("last_audit_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Audit log for network disconnection events
export const imeiAuditLog = pgTable("imei_audit_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  imeiBlacklistId: varchar("imei_blacklist_id").references(() => imeiBlacklist.id, { onDelete: "cascade" }),
  imei: varchar("imei", { length: 20 }).notNull(),
  action: text("action").notNull(), // "disconnected" | "flagged" | "reconnected" | "manual_review"
  details: jsonb("details"), // Additional context (network info, subscriber info, etc.)
  performedAt: timestamp("performed_at").defaultNow(),
  auditBatchId: text("audit_batch_id"), // Hourly audit batch reference
});

// Schemas for IMEI Blacklist
export const insertImeiBlacklistSchema = createInsertSchema(imeiBlacklist).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  removedAt: true,
  lastAuditAt: true,
});
export type ImeiBlacklist = typeof imeiBlacklist.$inferSelect;
export type InsertImeiBlacklist = z.infer<typeof insertImeiBlacklistSchema>;

// Schemas for IMEI Audit Log
export const insertImeiAuditLogSchema = createInsertSchema(imeiAuditLog).omit({
  id: true,
  performedAt: true,
});
export type ImeiAuditLog = typeof imeiAuditLog.$inferSelect;
export type InsertImeiAuditLog = z.infer<typeof insertImeiAuditLogSchema>;

// Status enum for IMEI blacklist
export const imeiBlacklistStatusSchema = z.enum(["active", "removed"]);

// Relations for IMEI tables
export const imeiBlacklistRelations = relations(imeiBlacklist, ({ one, many }) => ({
  addedByUser: one(users, {
    fields: [imeiBlacklist.addedBy],
    references: [users.id],
  }),
  removedByUser: one(users, {
    fields: [imeiBlacklist.removedBy],
    references: [users.id],
  }),
  auditLogs: many(imeiAuditLog),
}));

export const imeiAuditLogRelations = relations(imeiAuditLog, ({ one }) => ({
  imeiBlacklistEntry: one(imeiBlacklist, {
    fields: [imeiAuditLog.imeiBlacklistId],
    references: [imeiBlacklist.id],
  }),
}));

// ============================================
// SIM Profile Management - Additional Tables
// ============================================

// IMSI Inventory - Pool of available IMSI numbers
export const imsiInventory = pgTable("imsi_inventory", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  imsi: varchar("imsi", { length: 15 }).notNull().unique(), // 15-digit IMSI
  
  // Profile association
  profileId: varchar("profile_id").references(() => simProfiles.id, { onDelete: "set null" }),
  
  // MCC/MNC (denormalized for quick filtering)
  mcc: varchar("mcc", { length: 3 }).notNull(),
  mnc: varchar("mnc", { length: 3 }).notNull(),
  
  // Status tracking
  status: text("status").default("available"), // "available" | "reserved" | "assigned" | "suspended" | "retired"
  
  // Assignment info
  assignedToOrderId: varchar("assigned_to_order_id"),
  assignedToUserId: varchar("assigned_to_user_id").references(() => users.id, { onDelete: "set null" }),
  assignedAt: timestamp("assigned_at"),
  
  // Phone number pairing
  phoneNumberId: varchar("phone_number_id"),
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// eSIM Orders - Track eSIM purchases and provisioning
export const esimOrders = pgTable("esim_orders", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  orderNumber: varchar("order_number").notNull().unique(),
  
  // User/API user who placed the order
  userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  apiUserId: varchar("api_user_id"), // For API-based orders
  
  // Profile selection
  profileId: varchar("profile_id").references(() => simProfiles.id, { onDelete: "set null" }),
  
  // Order details
  quantity: integer("quantity").notNull().default(1),
  pricePerSim: decimal("price_per_sim", { precision: 10, scale: 2 }).notNull().default("1.00"),
  totalAmount: decimal("total_amount", { precision: 10, scale: 2 }).notNull(),
  
  // Status
  status: text("status").default("pending"), // "pending" | "processing" | "provisioned" | "failed" | "cancelled"
  
  // Provisioning details
  provisionedAt: timestamp("provisioned_at"),
  provisioningError: text("provisioning_error"),
  
  // Configuration file handling
  inputConfigFile: text("input_config_file"), // Path or reference to input config
  outputConfigFile: text("output_config_file"), // Generated output config
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// eSIM Order Items - Individual eSIMs in an order
export const esimOrderItems = pgTable("esim_order_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  orderId: varchar("order_id").references(() => esimOrders.id, { onDelete: "cascade" }).notNull(),
  
  // IMSI assignment
  imsiId: varchar("imsi_id").references(() => imsiInventory.id, { onDelete: "set null" }),
  imsi: varchar("imsi", { length: 15 }),
  
  // Phone number assignment
  phoneNumberId: varchar("phone_number_id"),
  phoneNumber: varchar("phone_number", { length: 15 }),
  
  // eSIM profile data
  activationCode: text("activation_code"), // QR code data or activation URL
  iccid: varchar("iccid", { length: 20 }), // Integrated Circuit Card Identifier
  
  // Status
  status: text("status").default("pending"), // "pending" | "provisioned" | "activated" | "suspended" | "deactivated"
  activatedAt: timestamp("activated_at"),
  
  createdAt: timestamp("created_at").defaultNow(),
});

// User Spending Tracking - Track spending per user for billing limits
export const userSpending = pgTable("user_spending", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull().unique(),
  
  // Spending totals
  totalSimsOrdered: integer("total_sims_ordered").default(0),
  totalSpent: decimal("total_spent", { precision: 10, scale: 2 }).default("0.00"),
  
  // Billing limit
  spendingLimit: decimal("spending_limit", { precision: 10, scale: 2 }).default("1000.00"),
  
  // Notification tracking
  limitNotificationDismissed: boolean("limit_notification_dismissed").default(false),
  limitNotificationDismissedAt: timestamp("limit_notification_dismissed_at"),
  
  // Account tier
  accountTier: text("account_tier").default("standard"), // "standard" | "enterprise"
  
  // Balance/credits
  accountBalance: decimal("account_balance", { precision: 10, scale: 2 }).default("0.00"),
  
  lastOrderAt: timestamp("last_order_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// SIM Profile Configuration Files - Track imported/exported configs
export const simConfigFiles = pgTable("sim_config_files", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  profileId: varchar("profile_id").references(() => simProfiles.id, { onDelete: "cascade" }),
  
  // File info
  fileName: text("file_name").notNull(),
  fileType: text("file_type").notNull(), // "input" | "output"
  fileFormat: text("file_format").default("json"), // "json" | "csv" | "xml"
  
  // Secure storage
  fileHash: text("file_hash"), // SHA-256 hash for integrity
  encryptedContent: text("encrypted_content"), // Encrypted file content
  
  // Processing status
  status: text("status").default("pending"), // "pending" | "processing" | "completed" | "failed"
  processingError: text("processing_error"),
  
  // Upload tracking
  uploadedBy: varchar("uploaded_by").references(() => users.id, { onDelete: "set null" }),
  processedAt: timestamp("processed_at"),
  
  createdAt: timestamp("created_at").defaultNow(),
});

// ============================================
// SIM Profile Management Schemas (Additional)
// ============================================

export const simProfileValidationSchema = z.object({
  name: z.string().min(1, "Profile name is required").max(50),
  displayName: z.string().min(1, "Display name is required").max(100).optional().nullable(),
  profileCode: z.string().min(1, "Profile code is required").max(20),
  description: z.string().optional().nullable(),
  key1: z.string().optional().nullable(),
  key2: z.string().optional().nullable(),
  mcc: z.string().length(3, "MCC must be 3 digits").optional().nullable(),
  mnc: z.string().min(2).max(3, "MNC must be 2-3 digits").optional().nullable(),
  providerName: z.string().optional().nullable(),
  providerEndpoint: z.string().url().optional().nullable(),
  providerConfig: z.any().optional(),
  profileType: z.enum(["consumer", "m2m", "iot"]).default("consumer"),
  dataLimit: z.number().int().positive().optional().nullable(),
  voiceEnabled: z.boolean().default(true),
  smsEnabled: z.boolean().default(true),
  isActive: z.boolean().default(true),
});

export type ValidatedSimProfile = z.infer<typeof simProfileValidationSchema>;

export const insertImsiInventorySchema = createInsertSchema(imsiInventory).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type ImsiInventory = typeof imsiInventory.$inferSelect;
export type InsertImsiInventory = z.infer<typeof insertImsiInventorySchema>;

export const insertEsimOrderSchema = createInsertSchema(esimOrders).omit({
  id: true,
  orderNumber: true,
  createdAt: true,
  updatedAt: true,
});

export const esimOrderValidationSchema = z.object({
  profileId: z.string().min(1, "Profile is required"),
  quantity: z.number().int().min(1).max(10000, "Maximum 10,000 SIMs per order"),
});

export type EsimOrder = typeof esimOrders.$inferSelect;
export type InsertEsimOrder = z.infer<typeof insertEsimOrderSchema>;
export type ValidatedEsimOrder = z.infer<typeof esimOrderValidationSchema>;

export const insertEsimOrderItemSchema = createInsertSchema(esimOrderItems).omit({
  id: true,
  createdAt: true,
});

export type EsimOrderItem = typeof esimOrderItems.$inferSelect;
export type InsertEsimOrderItem = z.infer<typeof insertEsimOrderItemSchema>;

export const insertUserSpendingSchema = createInsertSchema(userSpending).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type UserSpending = typeof userSpending.$inferSelect;
export type InsertUserSpending = z.infer<typeof insertUserSpendingSchema>;

export const insertSimConfigFileSchema = createInsertSchema(simConfigFiles).omit({
  id: true,
  createdAt: true,
});

export type SimConfigFile = typeof simConfigFiles.$inferSelect;
export type InsertSimConfigFile = z.infer<typeof insertSimConfigFileSchema>;

// ============================================
// ACP (Agentic Commerce Protocol) Tables
// ============================================

// ACP API Keys - For customer integrations with ChatGPT/Gemini/Claude
export const acpApiKeys = pgTable("acp_api_keys", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  
  // API Key info
  name: text("name").notNull(), // User-friendly name like "ChatGPT Integration"
  keyPrefix: varchar("key_prefix", { length: 8 }).notNull(), // First 8 chars for identification
  keyHash: text("key_hash").notNull(), // Hashed API key (argon2)
  
  // Permissions
  permissions: jsonb("permissions").default(sql`'["order:esim", "order:physical", "order:status"]'::jsonb`),
  
  // Rate limiting
  rateLimit: integer("rate_limit").default(100), // Requests per hour
  
  // Status
  isActive: boolean("is_active").default(true),
  lastUsedAt: timestamp("last_used_at"),
  expiresAt: timestamp("expires_at"),
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Production MCP OAuth stores only SHA-256 digests of bearer/code values.
// These definitions intentionally omit any plaintext credential column.
export const mcpOauthClients = pgTable("mcp_oauth_clients", {
  id: varchar("id").primaryKey(),
  ownerUserId: varchar("owner_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  acpApiKeyId: varchar("acp_api_key_id").notNull().references(() => acpApiKeys.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  scopes: jsonb("scopes").$type<string[]>().notNull(),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "set null" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  secretHash: text("secret_hash"), isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export const mcpOauthAccessTokens = pgTable("mcp_oauth_access_tokens", {
  id: varchar("id").primaryKey(), tokenHash: text("token_hash").notNull(),
  clientId: varchar("client_id").notNull().references(() => mcpOauthClients.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), resource: text("resource").notNull(),
  scope: text("scope").notNull(), expiresAt: timestamp("expires_at").notNull(), revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(), lastUsedAt: timestamp("last_used_at"),
});
export const mcpOauthAuthorizationCodes = pgTable("mcp_oauth_authorization_codes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), codeHash: text("code_hash").notNull(),
  clientId: varchar("client_id").notNull().references(() => mcpOauthClients.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), resource: text("resource").notNull(),
  redirectUri: text("redirect_uri").notNull(), scope: text("scope").notNull(), codeChallenge: text("code_challenge").notNull(),
  expiresAt: timestamp("expires_at").notNull(), consumedAt: timestamp("consumed_at"), createdAt: timestamp("created_at").notNull().defaultNow(),
});
export const mcpToolAudits = pgTable("mcp_tool_audits", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), clientId: varchar("client_id").references(() => mcpOauthClients.id, { onDelete: "set null" }), userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "set null" }), brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }), tool: text("tool").notNull(),
  outcome: text("outcome").notNull(), statusCode: integer("status_code").notNull(), latencyMs: integer("latency_ms").notNull(),
  targetDigest: text("target_digest"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Admin-governed, default-off policy for the single controlled ACP
// activation action. There is one policy per OXIO environment; nullable
// organization/brand fields mean that no additional tenant restriction is
// configured. Production still requires an explicit approval stamp.
export const acpActivationPolicies = pgTable("acp_activation_policies", {
  environment: text("environment").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "set null" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  allowedProfileIds: jsonb("allowed_profile_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  perKeyHourlyCap: integer("per_key_hourly_cap").notNull().default(0),
  perKeyDailyCap: integer("per_key_daily_cap").notNull().default(0),
  revision: integer("revision").notNull().default(0),
  productionApprovedAt: timestamp("production_approved_at"),
  productionApprovedBy: varchar("production_approved_by").references(() => users.id, { onDelete: "set null" }),
  updatedBy: varchar("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Short-lived, actor-bound approval records contain only a hash of the
// proposed production policy; they never contain credentials or request data.
export const acpActivationApprovalChallenges = pgTable("acp_activation_approval_challenges", {
  id: varchar("id").primaryKey(),
  actorUserId: varchar("actor_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  policyHash: text("policy_hash").notNull(),
  policyRevision: integer("policy_revision").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  consumedAt: timestamp("consumed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const acpActivationRequests = pgTable(
  "acp_activation_requests",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    acpApiKeyId: varchar("acp_api_key_id").notNull().references(() => acpApiKeys.id, { onDelete: "restrict" }),
    requestKey: text("request_key").notNull(),
    requestHash: text("request_hash").notNull(),
    environment: text("environment").notNull(),
    targetUserId: varchar("target_user_id").references(() => users.id, { onDelete: "set null" }),
    profileId: varchar("profile_id"),
    checkoutId: varchar("checkout_id"),
    subscriptionId: integer("subscription_id"),
    outcome: text("outcome").notNull().default("processing"),
    statusCode: integer("status_code"),
    errorCode: text("error_code"),
    latencyMs: integer("latency_ms"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("acp_activation_key_request_uniq").on(t.acpApiKeyId, t.requestKey),
    check("acp_activation_request_outcome_chk", sql`
      ${t.outcome} IN ('processing','completed','denied','throttled','upstream_failure')
    `),
  ],
);

// One row per HTTP attempt. Bodies, email addresses, credentials, carrier
// identifiers and activation material are intentionally never persisted.
export const acpActivationAudits = pgTable("acp_activation_audits", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  activationRequestId: varchar("activation_request_id").references(() => acpActivationRequests.id, { onDelete: "set null" }),
  acpApiKeyId: varchar("acp_api_key_id").references(() => acpApiKeys.id, { onDelete: "set null" }),
  targetUserId: varchar("target_user_id").references(() => users.id, { onDelete: "set null" }),
  environment: text("environment").notNull(),
  profileId: varchar("profile_id"),
  outcome: text("outcome").notNull(),
  statusCode: integer("status_code").notNull(),
  latencyMs: integer("latency_ms").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  check("acp_activation_audit_outcome_chk", sql`
    ${t.outcome} IN ('completed','denied','throttled','duplicate','upstream_failure')
  `),
]);

export const acpInvitationPolicies = pgTable("acp_invitation_policies", {
  environment: text("environment").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "restrict" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "restrict" }),
  expiresInHours: integer("expires_in_hours").notNull().default(24),
  perKeyHourlyCap: integer("per_key_hourly_cap").notNull().default(0),
  perKeyDailyCap: integer("per_key_daily_cap").notNull().default(0),
  updatedBy: varchar("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export const physicalSimOrders = pgTable("physical_sim_orders", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  orderNumber: varchar("order_number").notNull().unique(),
  
  // Link to parent eSIM order or standalone
  esimOrderId: varchar("esim_order_id").references(() => esimOrders.id, { onDelete: "set null" }),
  
  // User/API info
  userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  acpApiKeyId: varchar("acp_api_key_id").references(() => acpApiKeys.id, { onDelete: "set null" }),
  
  // Order details
  quantity: integer("quantity").notNull().default(1),
  pricePerSim: decimal("price_per_sim", { precision: 10, scale: 2 }).notNull().default("5.00"),
  shippingCost: decimal("shipping_cost", { precision: 10, scale: 2 }).default("0.00"),
  totalAmount: decimal("total_amount", { precision: 10, scale: 2 }).notNull(),
  
  // Shipping address
  shippingName: text("shipping_name").notNull(),
  shippingAddress1: text("shipping_address_1").notNull(),
  shippingAddress2: text("shipping_address_2"),
  shippingCity: text("shipping_city").notNull(),
  shippingState: text("shipping_state").notNull(),
  shippingZip: text("shipping_zip").notNull(),
  shippingCountry: text("shipping_country").notNull().default("US"),
  shippingPhone: text("shipping_phone"),
  
  // Shipping details
  shippingMethod: text("shipping_method").default("standard"), // "standard" | "express" | "overnight"
  trackingNumber: text("tracking_number"),
  carrier: text("carrier"), // "USPS" | "UPS" | "FedEx" | "DHL"
  
  // Status
  status: text("status").default("pending"), // "pending" | "paid" | "processing" | "shipped" | "delivered" | "failed"
  
  // Payment (Stripe)
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  stripePaymentStatus: text("stripe_payment_status"),
  paidAt: timestamp("paid_at"),
  
  // Fulfillment
  shippedAt: timestamp("shipped_at"),
  deliveredAt: timestamp("delivered_at"),
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// ACP Order Logs - Track all ACP API interactions for auditing
export const acpOrderLogs = pgTable("acp_order_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  acpApiKeyId: varchar("acp_api_key_id").references(() => acpApiKeys.id, { onDelete: "set null" }),
  
  // Request info
  endpoint: text("endpoint").notNull(),
  method: text("method").notNull(),
  requestBody: jsonb("request_body"),
  
  // Response info
  statusCode: integer("status_code"),
  responseBody: jsonb("response_body"),
  
  // Order references
  esimOrderId: varchar("esim_order_id").references(() => esimOrders.id, { onDelete: "set null" }),
  physicalOrderId: varchar("physical_order_id").references(() => physicalSimOrders.id, { onDelete: "set null" }),
  
  // Metadata
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  
  createdAt: timestamp("created_at").defaultNow(),
});

// Insert schemas
export const insertAcpApiKeySchema = createInsertSchema(acpApiKeys).omit({
  id: true,
  keyPrefix: true,
  keyHash: true,
  lastUsedAt: true,
  createdAt: true,
  updatedAt: true,
});

export const insertPhysicalSimOrderSchema = createInsertSchema(physicalSimOrders).omit({
  id: true,
  orderNumber: true,
  createdAt: true,
  updatedAt: true,
});

// ACP Order validation schemas
export const acpEsimOrderSchema = z.object({
  profileId: z.string().min(1, "Profile ID is required"),
  quantity: z.number().int().min(1).max(10000, "Maximum 10,000 SIMs per order"),
});

export const acpPhysicalSimOrderSchema = z.object({
  profileId: z.string().min(1, "Profile ID is required"),
  quantity: z.number().int().min(1).max(1000, "Maximum 1,000 physical SIMs per order"),
  shippingName: z.string().min(1, "Recipient name is required"),
  shippingAddress1: z.string().min(1, "Address is required"),
  shippingAddress2: z.string().optional(),
  shippingCity: z.string().min(1, "City is required"),
  shippingState: z.string().min(1, "State is required"),
  shippingZip: z.string().min(1, "ZIP code is required"),
  shippingCountry: z.string().default("US"),
  shippingPhone: z.string().optional(),
  shippingMethod: z.enum(["standard", "express", "overnight"]).default("standard"),
});

// Types
export type AcpApiKey = typeof acpApiKeys.$inferSelect;
export type InsertAcpApiKey = z.infer<typeof insertAcpApiKeySchema>;
export type PhysicalSimOrder = typeof physicalSimOrders.$inferSelect;
export type InsertPhysicalSimOrder = z.infer<typeof insertPhysicalSimOrderSchema>;
export type AcpOrderLog = typeof acpOrderLogs.$inferSelect;

// Data Traffic Labels - Admin-configurable traffic classification labels
export const dataTrafficLabels = pgTable("data_traffic_labels", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description"),
  protocol: text("protocol"),
  sourceIp: text("source_ip"),
  destinationIp: text("destination_ip"),
  sourcePort: text("source_port"),
  destinationPort: text("destination_port"),
  isActive: boolean("is_active").default(true),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDataTrafficLabelSchema = createInsertSchema(dataTrafficLabels).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type DataTrafficLabel = typeof dataTrafficLabels.$inferSelect;
export type InsertDataTrafficLabel = z.infer<typeof insertDataTrafficLabelSchema>;

// Data Speed Templates - Admin-configurable speed options
export const dataSpeedTemplates = pgTable("data_speed_templates", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  speedValue: text("speed_value").notNull().unique(),
  speedLabel: text("speed_label").notNull(),
  isActive: boolean("is_active").default(true),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDataSpeedTemplateSchema = createInsertSchema(dataSpeedTemplates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type DataSpeedTemplate = typeof dataSpeedTemplates.$inferSelect;
export type InsertDataSpeedTemplate = z.infer<typeof insertDataSpeedTemplateSchema>;

export const notifications = pgTable("notifications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  category: text("category").notNull(), // "bill_reminder" | "usage_alert" | "financial_tip"
  title: text("title").notNull(),
  message: text("message").notNull(),
  icon: text("icon"), // lucide icon name
  metadata: jsonb("metadata"), // extra data like planId, amounts, etc.
  isRead: boolean("is_read").default(false),
  dismissedAt: timestamp("dismissed_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertNotificationSchema = createInsertSchema(notifications).omit({
  id: true,
  createdAt: true,
});
export type Notification = typeof notifications.$inferSelect;
export type InsertNotification = z.infer<typeof insertNotificationSchema>;

// ======================================
// User Profiles (CRM - extended contact info)
// ======================================
export const userProfiles = pgTable("user_profiles", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull().unique(),
  phone: text("phone"),
  secondaryEmail: text("secondary_email"),
  dateOfBirth: text("date_of_birth"),
  company: text("company"),
  jobTitle: text("job_title"),
  notes: text("notes"),
  tags: text("tags").array(),
  externalCrmId: text("external_crm_id"),
  externalSource: text("external_source"),
  lastContactedAt: timestamp("last_contacted_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertUserProfileSchema = createInsertSchema(userProfiles).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type UserProfile = typeof userProfiles.$inferSelect;
export type InsertUserProfile = z.infer<typeof insertUserProfileSchema>;

// ======================================
// Step-up security (Task #549)
// Recovery configuration (backup email/phone, verify-before-activate) plus
// short-lived verification challenges (email OTP codes, eSIM nonces). Codes
// are stored only as SHA-256 hashes; challenges expire and are single-use.
// ======================================
export const userRecoveryConfig = pgTable("user_recovery_config", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull().unique(),
  backupEmail: text("backup_email"),
  backupEmailVerifiedAt: timestamp("backup_email_verified_at"),
  backupPhone: text("backup_phone"),
  backupPhoneVerifiedAt: timestamp("backup_phone_verified_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertUserRecoveryConfigSchema = createInsertSchema(userRecoveryConfig).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type UserRecoveryConfig = typeof userRecoveryConfig.$inferSelect;
export type InsertUserRecoveryConfig = z.infer<typeof insertUserRecoveryConfigSchema>;

export const stepUpChallenges = pgTable("step_up_challenges", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  // "step_up_email" | "recovery_email" | "recovery_phone" | "esim"
  purpose: text("purpose").notNull(),
  // SHA-256 hash of the emailed one-time code (null for eSIM challenges).
  codeHash: text("code_hash"),
  // The contact being verified (new backup email / phone), when applicable.
  target: text("target"),
  // Server-issued nonce for eSIM JWS challenges (null for email codes).
  nonce: text("nonce"),
  attempts: integer("attempts").notNull().default(0),
  expiresAt: timestamp("expires_at").notNull(),
  consumedAt: timestamp("consumed_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertStepUpChallengeSchema = createInsertSchema(stepUpChallenges).omit({
  id: true,
  createdAt: true,
});
export type StepUpChallenge = typeof stepUpChallenges.$inferSelect;
export type InsertStepUpChallenge = z.infer<typeof insertStepUpChallengeSchema>;

// ======================================
// User Addresses (billing, shipping, notification)
// ======================================
export const userAddresses = pgTable("user_addresses", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  addressType: text("address_type").notNull(), // "billing" | "shipping" | "notification"
  label: text("label"),
  line1: text("line1").notNull(),
  line2: text("line2"),
  city: text("city").notNull(),
  state: text("state"),
  postalCode: text("postal_code"),
  country: text("country").notNull().default("US"),
  isPrimary: boolean("is_primary").default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertUserAddressSchema = createInsertSchema(userAddresses).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type UserAddress = typeof userAddresses.$inferSelect;
export type InsertUserAddress = z.infer<typeof insertUserAddressSchema>;

// ======================================
// User Preferences (notification & communication settings)
// ======================================
export const userPreferences = pgTable("user_preferences", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull().unique(),
  emailNotifications: boolean("email_notifications").default(true),
  smsNotifications: boolean("sms_notifications").default(false),
  pushNotifications: boolean("push_notifications").default(true),
  marketingEmails: boolean("marketing_emails").default(false),
  billingAlerts: boolean("billing_alerts").default(true),
  usageAlerts: boolean("usage_alerts").default(true),
  securityAlerts: boolean("security_alerts").default(true),
  language: text("language").default("en"),
  timezone: text("timezone").default("America/New_York"),
  dateFormat: text("date_format").default("MM/DD/YYYY"),
  currency: text("currency").default("USD"),
  quietHoursEnabled: boolean("quiet_hours_enabled").default(false),
  quietHoursStart: text("quiet_hours_start").default("22:00"),
  quietHoursEnd: text("quiet_hours_end").default("07:00"),
  deliverySchedule: text("delivery_schedule").default("immediate"),
  digestFrequency: text("digest_frequency").default("daily"),
  commsGroupId: varchar("comms_group_id"),
  linkedAccountIds: text("linked_account_ids").array(),
  customPreferences: jsonb("custom_preferences"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertUserPreferencesSchema = createInsertSchema(userPreferences).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type UserPreferences = typeof userPreferences.$inferSelect;
export type InsertUserPreferences = z.infer<typeof insertUserPreferencesSchema>;

// ======================================
// User Policies (Task #546 — personalized policy & experience controls)
//
// One row per user. Four control families (security, enforcement,
// experience, cost) plus accessibility & support-level preferences.
// Values are clamped server-side to what the user's plan and role allow
// (see server/user-policies.ts); this table stores the *requested* policy
// after clamping. Enforcement here reuses the risk-rule action vocabulary
// (notify | throttle | pause) so the risk pipeline can evaluate it.
// ======================================
export const userPolicies = pgTable("user_policies", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull().unique(),
  // --- Security ---
  blockRiskyDestinations: boolean("block_risky_destinations").default(false),
  restrictInternational: boolean("restrict_international").default(false),
  requireVerificationHighRisk: boolean("require_verification_high_risk").default(true),
  // --- Enforcement (what happens at limits) ---
  limitAction: text("limit_action").default("notify"), // "notify" | "throttle" | "pause"
  // --- Experience ---
  networkPriority: text("network_priority").default("standard"), // "standard" | "performance" | "saver"
  roamingMode: text("roaming_mode").default("blocked"), // "roam_like_home" | "payg" | "blocked"
  dataSaver: boolean("data_saver").default(false),
  // --- Cost ---
  spendCapUsd: decimal("spend_cap_usd", { precision: 10, scale: 2 }), // null = no cap
  roamingAlertUsd: decimal("roaming_alert_usd", { precision: 10, scale: 2 }), // null = no alert
  categoryBudgets: jsonb("category_budgets"), // { [dataLabel: string]: number (USD) }
  // --- Accessibility & support ---
  language: text("language").default("en"), // "en" | "es" | "fr"
  largeText: boolean("large_text").default(false),
  reduceMotion: boolean("reduce_motion").default(false),
  supportLevel: text("support_level").default("self_serve"), // "self_serve" | "assisted"
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertUserPolicySchema = createInsertSchema(userPolicies).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type UserPolicy = typeof userPolicies.$inferSelect;
export type InsertUserPolicy = z.infer<typeof insertUserPolicySchema>;

// Update payload accepted by the policy routes (all optional; clamped server-side).
export const updateUserPolicySchema = z.object({
  blockRiskyDestinations: z.boolean().optional(),
  restrictInternational: z.boolean().optional(),
  requireVerificationHighRisk: z.boolean().optional(),
  limitAction: z.enum(["notify", "throttle", "pause"]).optional(),
  networkPriority: z.enum(["standard", "performance", "saver"]).optional(),
  roamingMode: z.enum(["roam_like_home", "payg", "blocked"]).optional(),
  dataSaver: z.boolean().optional(),
  spendCapUsd: z.number().min(0).max(100000).nullable().optional(),
  roamingAlertUsd: z.number().min(0).max(100000).nullable().optional(),
  categoryBudgets: z.record(z.number().min(0).max(100000)).nullable().optional(),
  language: z.enum(["en", "es", "fr"]).optional(),
  largeText: z.boolean().optional(),
  reduceMotion: z.boolean().optional(),
  supportLevel: z.enum(["self_serve", "assisted"]).optional(),
});
export type UpdateUserPolicy = z.infer<typeof updateUserPolicySchema>;

// ======================================
// Support Tickets (CRM ticketing)
// ======================================
export const supportTickets = pgTable("support_tickets", {
  id: serial("id").primaryKey(),
  ticketNumber: varchar("ticket_number").notNull().unique(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  assignedTo: varchar("assigned_to").references(() => users.id),
  subject: text("subject").notNull(),
  description: text("description").notNull(),
  status: text("status").notNull().default("open"), // "open" | "in_progress" | "waiting_on_customer" | "resolved" | "closed"
  priority: text("priority").notNull().default("medium"), // "low" | "medium" | "high" | "urgent"
  category: text("category").notNull().default("general"), // "general" | "billing" | "technical" | "account" | "network" | "device" | "activation"
  tags: text("tags").array(),
  externalTicketId: text("external_ticket_id"),
  externalSource: text("external_source"),
  webhookUrl: text("webhook_url"),
  slaDeadline: timestamp("sla_deadline"),
  firstResponseAt: timestamp("first_response_at"),
  resolvedAt: timestamp("resolved_at"),
  closedAt: timestamp("closed_at"),
  // Agent Support Console
  escalatedInvestigationId: varchar("escalated_investigation_id"),
  reopenedAt: timestamp("reopened_at"),
  // Agent KPI tracking — first time a staff member posted a public reply,
  // first time the ticket was marked resolved (used for first-contact-
  // resolution; reopens leave reopenedAt set, which means !FCR).
  firstAgentResponseAt: timestamp("first_agent_response_at"),
  firstResolvedAt: timestamp("first_resolved_at"),
  // CSAT survey filled in by the customer once the ticket is resolved/closed.
  csatRating: integer("csat_rating"),
  csatComment: text("csat_comment"),
  csatSubmittedAt: timestamp("csat_submitted_at"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertSupportTicketSchema = createInsertSchema(supportTickets).omit({
  id: true,
  ticketNumber: true,
  createdAt: true,
  updatedAt: true,
});

export const updateSupportTicketSchema = z.object({
  assignedTo: z.string().optional().nullable(),
  subject: z.string().optional(),
  description: z.string().optional(),
  status: z.enum(["open", "in_progress", "waiting_on_customer", "resolved", "closed"]).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  category: z.enum(["general", "billing", "technical", "account", "network", "device", "activation"]).optional(),
  tags: z.array(z.string()).optional(),
  externalTicketId: z.string().optional().nullable(),
  externalSource: z.string().optional().nullable(),
  webhookUrl: z.string().optional().nullable(),
  slaDeadline: z.string().optional().nullable(),
  metadata: z.any().optional(),
});

export type SupportTicket = typeof supportTickets.$inferSelect;
export type InsertSupportTicket = z.infer<typeof insertSupportTicketSchema>;
export type UpdateSupportTicket = z.infer<typeof updateSupportTicketSchema>;

// ======================================
// Ticket Comments (threaded conversation)
// ======================================
export const ticketComments = pgTable("ticket_comments", {
  id: serial("id").primaryKey(),
  ticketId: integer("ticket_id").references(() => supportTickets.id, { onDelete: "cascade" }).notNull(),
  authorId: varchar("author_id").references(() => users.id).notNull(),
  content: text("content").notNull(),
  isInternal: boolean("is_internal").default(false),
  attachments: jsonb("attachments"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertTicketCommentSchema = createInsertSchema(ticketComments).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type TicketComment = typeof ticketComments.$inferSelect;
export type InsertTicketComment = z.infer<typeof insertTicketCommentSchema>;

// ======================================
// Agent Support Console
// ======================================
export const AGENT_TICKET_CATEGORIES = [
  "general",
  "billing",
  "technical",
  "account",
  "network",
  "device",
  "activation",
] as const;
export type AgentTicketCategory = (typeof AGENT_TICKET_CATEGORIES)[number];

export const AGENT_PRESENCE_STATUSES = ["available", "busy", "away", "offline"] as const;
export type AgentPresenceStatus = (typeof AGENT_PRESENCE_STATUSES)[number];

export const TICKET_REOPEN_WINDOW_DAYS = 7;

export const TICKET_EVENT_KINDS = [
  "created",
  "assigned",
  "reassigned",
  "unassigned",
  "status_changed",
  "priority_changed",
  "category_changed",
  "customer_reply",
  "internal_note",
  "escalated",
  "reopened",
  "closed",
  "auto_routed",
] as const;
export type TicketEventKind = (typeof TICKET_EVENT_KINDS)[number];

// One row per agent (subset of users with role=agent/admin/owner who can take
// tickets). Skills are the categories the agent is trained on; tier 1=L1,
// 2=L2, 3=L3. The auto-router picks the lowest sufficient tier with the
// lightest open load.
export const agentProfiles = pgTable("agent_profiles", {
  userId: varchar("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  skills: text("skills").array().notNull().default(sql`ARRAY[]::text[]`),
  tier: integer("tier").notNull().default(1),
  maxConcurrent: integer("max_concurrent").notNull().default(10),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertAgentProfileSchema = createInsertSchema(agentProfiles)
  .omit({ createdAt: true, updatedAt: true })
  .extend({
    skills: z.array(z.enum(AGENT_TICKET_CATEGORIES)).default([]),
    tier: z.number().int().min(1).max(3).default(1),
    maxConcurrent: z.number().int().min(1).max(100).default(10),
    active: z.boolean().optional(),
  });
export type AgentProfile = typeof agentProfiles.$inferSelect;
export type InsertAgentProfile = z.infer<typeof insertAgentProfileSchema>;

// Heartbeat-driven presence. The client posts a heartbeat every ~30s; rows
// with lastHeartbeatAt > now-90s and status != "offline" are considered
// online for routing.
export const agentPresence = pgTable("agent_presence", {
  userId: varchar("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("offline"),
  lastHeartbeatAt: timestamp("last_heartbeat_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertAgentPresenceSchema = createInsertSchema(agentPresence)
  .omit({ updatedAt: true })
  .extend({ status: z.enum(AGENT_PRESENCE_STATUSES) });
export type AgentPresence = typeof agentPresence.$inferSelect;
export type InsertAgentPresence = z.infer<typeof insertAgentPresenceSchema>;

// Worked-hours tracking. A session is opened the first time an agent
// heartbeats with a non-offline status and closed when they go offline (or
// when the periodic sweep notices their heartbeat has gone stale). Sum of
// durationSeconds across closed sessions + (now - startedAt) of any open
// session is the time-on-shift for that agent.
export const agentWorkSessions = pgTable("agent_work_sessions", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  startedAt: timestamp("started_at").notNull().defaultNow(),
  endedAt: timestamp("ended_at"),
  durationSeconds: integer("duration_seconds"),
  endReason: text("end_reason"),
});
export type AgentWorkSession = typeof agentWorkSessions.$inferSelect;

// Per-ticket audit log driving the activity timeline on /agent and the
// admin routing-health panel.
export const ticketEvents = pgTable("ticket_events", {
  id: serial("id").primaryKey(),
  ticketId: integer("ticket_id")
    .notNull()
    .references(() => supportTickets.id, { onDelete: "cascade" }),
  actorId: varchar("actor_id").references(() => users.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  fromValue: text("from_value"),
  toValue: text("to_value"),
  note: text("note"),
  payload: jsonb("payload"),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertTicketEventSchema = createInsertSchema(ticketEvents)
  .omit({ id: true, createdAt: true })
  .extend({ eventType: z.enum(TICKET_EVENT_KINDS) });
export type TicketEvent = typeof ticketEvents.$inferSelect;
export type InsertTicketEvent = z.infer<typeof insertTicketEventSchema>;

// ======================================
// Support Operations (Task #218)
// Admin/owner-managed shared canned replies / macros and SLA breach
// tracking. Canned replies support per-user "personal" scope and
// org-wide "shared" scope; agents pick from any usable template in the
// composer. Variables like {{customer_name}} are substituted client-side.
// ======================================
export const CANNED_REPLY_SCOPES = ["personal", "shared"] as const;
export type CannedReplyScope = (typeof CANNED_REPLY_SCOPES)[number];

export const cannedReplies = pgTable("canned_replies", {
  id: serial("id").primaryKey(),
  scope: text("scope").notNull().default("shared"),
  ownerUserId: varchar("owner_user_id").references(() => users.id, { onDelete: "set null" }),
  category: text("category").notNull().default("general"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  variables: text("variables").array().notNull().default(sql`ARRAY[]::text[]`),
  archived: boolean("archived").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertCannedReplySchema = createInsertSchema(cannedReplies)
  .omit({ id: true, createdAt: true, updatedAt: true })
  .extend({
    scope: z.enum(CANNED_REPLY_SCOPES).default("shared"),
    title: z.string().min(1).max(200),
    body: z.string().min(1).max(8000),
    category: z.string().max(64).default("general"),
    variables: z.array(z.string()).default([]),
    archived: z.boolean().default(false),
  });
export type CannedReply = typeof cannedReplies.$inferSelect;
export type InsertCannedReply = z.infer<typeof insertCannedReplySchema>;

export const SLA_BREACH_SEVERITIES = ["at_risk", "breached"] as const;
export type SlaBreachSeverity = (typeof SLA_BREACH_SEVERITIES)[number];

export const slaBreachEvents = pgTable("sla_breach_events", {
  id: serial("id").primaryKey(),
  ticketId: integer("ticket_id")
    .notNull()
    .references(() => supportTickets.id, { onDelete: "cascade" }),
  severity: text("severity").notNull(),
  breachedAt: timestamp("breached_at").notNull().defaultNow(),
  acknowledgedAt: timestamp("acknowledged_at"),
  acknowledgedBy: varchar("acknowledged_by").references(() => users.id, { onDelete: "set null" }),
});
export const insertSlaBreachEventSchema = createInsertSchema(slaBreachEvents)
  .omit({ id: true, breachedAt: true, acknowledgedAt: true, acknowledgedBy: true })
  .extend({ severity: z.enum(SLA_BREACH_SEVERITIES) });
export type SlaBreachEvent = typeof slaBreachEvents.$inferSelect;
export type InsertSlaBreachEvent = z.infer<typeof insertSlaBreachEventSchema>;

// ======================================
// User Subscriptions
// ======================================
export const userSubscriptions = pgTable("user_subscriptions", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  planId: varchar("plan_id").references(() => plans.id).notNull(),
  status: text("status").notNull().default("active"),
  activatedAt: timestamp("activated_at").defaultNow(),
  expiresAt: timestamp("expires_at"),
  cancelledAt: timestamp("cancelled_at"),
  billingCycleStart: timestamp("billing_cycle_start").defaultNow(),
  billingCycleEnd: timestamp("billing_cycle_end"),
  autoRenew: boolean("auto_renew").default(true),
  msisdn: text("msisdn"),
  imsi: text("imsi"),
  iccid: text("iccid"),
  externalSubscriptionId: text("external_subscription_id"),
  metadata: jsonb("metadata"),
  // Task #230: discriminator distinguishing wireless lines from broadband
  // (home internet) subscriptions. Defaults to "wireless" so legacy rows
  // are unchanged. The Postgres column is added at boot via runStartupMigrations.
  serviceType: text("service_type").notNull().default("wireless"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  topUpIntent: uniqueIndex("user_subscriptions_topup_intent_uniq")
    .on(table.userId, sql`(${table.metadata}->>'topUpIntentId')`)
    .where(sql`${table.metadata}->>'topUpIntentId' IS NOT NULL`),
}));

export const SERVICE_VERIFICATION_RUN_STATUSES = ["in_progress", "completed"] as const;
export const SERVICE_VERIFICATION_CASE_STATUSES = ["not_started", "passed", "failed", "blocked"] as const;

export const serviceVerificationRuns = pgTable("service_verification_runs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  subscriptionId: integer("subscription_id")
    .notNull()
    .references(() => userSubscriptions.id, { onDelete: "cascade" }),
  testerId: varchar("tester_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("in_progress"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  subscriptionTesterIdx: index("service_verification_runs_subscription_tester_idx")
    .on(table.subscriptionId, table.testerId, table.updatedAt),
  oneActiveRun: uniqueIndex("service_verification_runs_one_active_uniq")
    .on(table.subscriptionId, table.testerId)
    .where(sql`${table.status} = 'in_progress'`),
}));

export const serviceVerificationCaseResults = pgTable("service_verification_case_results", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  runId: varchar("run_id")
    .notNull()
    .references(() => serviceVerificationRuns.id, { onDelete: "cascade" }),
  caseKey: text("case_key").notNull(),
  status: text("status").notNull().default("not_started"),
  notes: text("notes"),
  evidenceReference: text("evidence_reference"),
  testedAt: timestamp("tested_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  runCaseUnique: uniqueIndex("service_verification_case_results_run_case_uniq")
    .on(table.runId, table.caseKey),
}));

export type ServiceVerificationRun = typeof serviceVerificationRuns.$inferSelect;
export type ServiceVerificationCaseResult = typeof serviceVerificationCaseResults.$inferSelect;

// Task #811: immutable, idempotent facts for BrandIQ lifecycle reporting.
// Deliberately contains no subscriber identifiers or free-form payload. The
// sourceEntityDigest is a one-way correlation value and is never projected by
// aggregate report APIs.
export const reportingFacts = pgTable("reporting_facts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").notNull().references(() => organizations.id, { onDelete: "restrict" }),
  brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "restrict" }),
  eventType: text("event_type").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  sourceSystem: text("source_system").notNull(),
  sourceEventId: text("source_event_id").notNull(),
  sourceEntityDigest: text("source_entity_digest"),
  provenance: text("provenance").notNull().default("live"), // live | backfill | demo
  action: text("action"),
  category: text("category"),
  reasonCode: text("reason_code"),
  outcome: text("outcome"),
  feature: text("feature"),
  simType: text("sim_type"),
  deviceType: text("device_type"),
  purchaseType: text("purchase_type"),
  activationType: text("activation_type"),
  disconnectionType: text("disconnection_type"),
  feedbackType: text("feedback_type"),
  planCode: text("plan_code"),
  planNameSnapshot: text("plan_name_snapshot"),
  chargeType: text("charge_type"),
  amountMinor: decimal("amount_minor", { precision: 20, scale: 0 }),
  currency: varchar("currency", { length: 3 }),
  metricValue: decimal("metric_value", { precision: 12, scale: 4 }),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  sourceEventUnique: uniqueIndex("reporting_facts_source_event_uniq").on(
    table.organizationId, table.brandId, table.sourceSystem, table.sourceEventId, table.eventType,
  ),
  reportWindowIdx: index("reporting_facts_report_window_idx").on(
    table.organizationId, table.brandId, table.eventType, table.occurredAt,
  ),
}));

export const insertReportingFactSchema = createInsertSchema(reportingFacts).omit({
  id: true,
  recordedAt: true,
}).extend({
  provenance: z.enum(["live", "backfill", "demo"]).default("live"),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
});
export type ReportingFact = typeof reportingFacts.$inferSelect;
export type InsertReportingFact = z.infer<typeof insertReportingFactSchema>;

export const insertUserSubscriptionSchema = createInsertSchema(userSubscriptions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type UserSubscription = typeof userSubscriptions.$inferSelect;
export type InsertUserSubscription = z.infer<typeof insertUserSubscriptionSchema>;

// ======================================
// Usage Records
// ======================================
export const usageRecords = pgTable("usage_records", {
  id: serial("id").primaryKey(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "cascade" }).notNull(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  recordType: text("record_type").notNull(),
  amount: decimal("amount", { precision: 12, scale: 4 }).notNull(),
  unit: text("unit").notNull(),
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  description: text("description"),
  provider: text("provider"),
  providerEnvironment: text("provider_environment"),
  providerLineKey: text("provider_line_key"),
  providerEventKey: text("provider_event_key"),
  providerPayload: jsonb("provider_payload"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const usageSyncCheckpoints = pgTable("usage_sync_checkpoints", {
  id: serial("id").primaryKey(),
  provider: text("provider").notNull(),
  providerEnvironment: text("provider_environment").notNull(),
  providerLineId: text("provider_line_id").notNull(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "cascade" }).notNull(),
  cursorTime: timestamp("cursor_time"),
  lastSuccessAt: timestamp("last_success_at"),
  // Only set by the canonical direct line endpoint. Legacy/import checkpoints
  // keep lastSuccessAt as audit evidence but cannot claim a direct observation.
  directSuccessAt: timestamp("direct_success_at"),
  lastAttemptAt: timestamp("last_attempt_at"),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertUsageRecordSchema = createInsertSchema(usageRecords).omit({
  id: true,
  createdAt: true,
});
export type UsageRecord = typeof usageRecords.$inferSelect;
export type InsertUsageRecord = z.infer<typeof insertUsageRecordSchema>;

// ======================================
// Payments
// ======================================
export const payments = pgTable("payments", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  currency: text("currency").notNull().default("USD"),
  status: text("status").notNull().default("completed"),
  // Explicitly distinguishes provider/live charges from staff test activations.
  paymentMode: text("payment_mode").notNull().default("live"), // live | test
  settlementStatus: text("settlement_status").notNull().default("settled"), // pending | settled | failed | simulated
  // Durable non-provider reference used to make simulated attempts idempotent.
  simulationReference: text("simulation_reference"),
  paymentMethod: text("payment_method"),
  transactionId: text("transaction_id"),
  source: text("source").notNull().default("self_service"),
  actorId: varchar("actor_id").references(() => users.id),
  actorRole: text("actor_role"),
  description: text("description"),
  invoiceId: integer("invoice_id"),
  metadata: jsonb("metadata"),
  paidAt: timestamp("paid_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  mockTopUpTransaction: uniqueIndex("payments_mock_topup_transaction_uniq")
    .on(table.transactionId)
    .where(sql`${table.metadata}->>'provenance' = 'mock_topup' AND ${table.transactionId} IS NOT NULL`),
}));

export const insertPaymentSchema = createInsertSchema(payments).omit({
  id: true,
  createdAt: true,
}).extend({
  paymentMode: z.enum(["live", "test"]).optional(),
  settlementStatus: z.enum(["pending", "settled", "failed", "simulated"]).optional(),
});
export type Payment = typeof payments.$inferSelect;
export type InsertPayment = z.infer<typeof insertPaymentSchema>;

// ======================================
// Payment Methods (stored cards / third-party payer)
// ======================================
export const paymentMethods = pgTable("payment_methods", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  type: text("type").notNull().default("credit_card"),
  cardBrand: text("card_brand"),
  cardLast4: text("card_last4"),
  cardExpMonth: integer("card_exp_month"),
  cardExpYear: integer("card_exp_year"),
  holderName: text("holder_name"),
  billingAddress: text("billing_address"),
  isDefault: boolean("is_default").default(false),
  status: text("status").notNull().default("active"),
  isThirdPartyPayer: boolean("is_third_party_payer").default(false),
  thirdPartyPayerName: text("third_party_payer_name"),
  thirdPartyPayerEmail: text("third_party_payer_email"),
  thirdPartyPayerPhone: text("third_party_payer_phone"),
  thirdPartyPayerRelationship: text("third_party_payer_relationship"),
  externalId: text("external_id"),
  nickname: text("nickname"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPaymentMethodSchema = createInsertSchema(paymentMethods).omit({
  id: true,
  createdAt: true,
});
export type PaymentMethod = typeof paymentMethods.$inferSelect;
export type InsertPaymentMethod = z.infer<typeof insertPaymentMethodSchema>;

// ======================================
// Invoices & Statements
// ======================================
export const invoices = pgTable("invoices", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id),
  invoiceNumber: text("invoice_number").notNull().unique(),
  type: text("type").notNull().default("invoice"),
  status: text("status").notNull().default("draft"),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  tax: decimal("tax", { precision: 10, scale: 2 }).default("0"),
  totalAmount: decimal("total_amount", { precision: 10, scale: 2 }).notNull(),
  currency: text("currency").notNull().default("USD"),
  periodStart: timestamp("period_start"),
  periodEnd: timestamp("period_end"),
  dueDate: timestamp("due_date"),
  sentAt: timestamp("sent_at"),
  paidAt: timestamp("paid_at"),
  lineItems: jsonb("line_items"),
  notes: text("notes"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertInvoiceSchema = createInsertSchema(invoices).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type Invoice = typeof invoices.$inferSelect;
export type InsertInvoice = z.infer<typeof insertInvoiceSchema>;

// ======================================
// Privacy Requests (Leave & Privacy Manager)
// ======================================
export const privacyRequests = pgTable("privacy_requests", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  requestType: text("request_type").notNull(), // "account_deletion" | "data_opt_out" | "data_export" | "marketing_opt_out"
  status: text("status").notNull().default("pending"), // "pending" | "approved" | "processing" | "completed" | "rejected"
  reason: text("reason"),
  ticketId: integer("ticket_id").references(() => supportTickets.id),
  processedBy: varchar("processed_by").references(() => users.id),
  processedAt: timestamp("processed_at"),
  retentionPolicy: text("retention_policy").default("minimal"), // "minimal" | "full_deletion" | "anonymized"
  dataRetained: jsonb("data_retained"),
  anonymizationDetails: jsonb("anonymization_details"),
  complianceNotes: text("compliance_notes"),
  rejectionReason: text("rejection_reason"),
  scheduledDeletionDate: timestamp("scheduled_deletion_date"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertPrivacyRequestSchema = createInsertSchema(privacyRequests).omit({
  id: true,
  processedAt: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
});
export type PrivacyRequest = typeof privacyRequests.$inferSelect;
export type InsertPrivacyRequest = z.infer<typeof insertPrivacyRequestSchema>;

// ===== Device Intelligence - Device History =====

export const deviceHistory = pgTable("device_history", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "set null" }),
  imei: varchar("imei", { length: 20 }).notNull(),
  make: text("make"),
  model: text("model"),
  deviceType: text("device_type").default("phone"), // "phone" | "tablet" | "hotspot" | "wearable" | "other"
  osType: text("os_type"), // "iOS" | "Android" | "other"
  osVersion: text("os_version"),
  iccid: text("iccid"),
  msisdn: text("msisdn"),
  status: text("status").notNull().default("active"), // "active" | "inactive" | "swapped"
  firstSeenAt: timestamp("first_seen_at").defaultNow(),
  lastSeenAt: timestamp("last_seen_at"),
  deactivatedAt: timestamp("deactivated_at"),
  swapReason: text("swap_reason"),
  notes: text("notes"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDeviceHistorySchema = createInsertSchema(deviceHistory).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type DeviceHistory = typeof deviceHistory.$inferSelect;
export type InsertDeviceHistory = z.infer<typeof insertDeviceHistorySchema>;

// ===== Device Intelligence - Device Term Contracts =====

export const deviceTermContracts = pgTable("device_term_contracts", {
  id: serial("id").primaryKey(),
  deviceHistoryId: integer("device_history_id").references(() => deviceHistory.id, { onDelete: "cascade" }).notNull(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  planId: varchar("plan_id").references(() => plans.id, { onDelete: "set null" }),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "set null" }),
  imei: varchar("imei", { length: 20 }).notNull(),
  contractStartDate: timestamp("contract_start_date").notNull(),
  contractEndDate: timestamp("contract_end_date").notNull(),
  termDuration: text("term_duration").notNull(), // "6_months" | "1_year" | "2_years" | "3_years"
  termCycles: integer("term_cycles"),
  status: text("status").notNull().default("active"), // "active" | "completed" | "early_terminated" | "transferred"
  earlyTerminationDate: timestamp("early_termination_date"),
  earlyTerminationFee: decimal("early_termination_fee", { precision: 10, scale: 2 }),
  earlyTerminationReason: text("early_termination_reason"),
  notes: text("notes"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDeviceTermContractSchema = createInsertSchema(deviceTermContracts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type DeviceTermContract = typeof deviceTermContracts.$inferSelect;
export type InsertDeviceTermContract = z.infer<typeof insertDeviceTermContractSchema>;

// Device History Relations
export const deviceHistoryRelations = relations(deviceHistory, ({ one, many }) => ({
  user: one(users, {
    fields: [deviceHistory.userId],
    references: [users.id],
  }),
  subscription: one(userSubscriptions, {
    fields: [deviceHistory.subscriptionId],
    references: [userSubscriptions.id],
  }),
  termContracts: many(deviceTermContracts),
}));

export const deviceTermContractRelations = relations(deviceTermContracts, ({ one }) => ({
  deviceHistory: one(deviceHistory, {
    fields: [deviceTermContracts.deviceHistoryId],
    references: [deviceHistory.id],
  }),
  user: one(users, {
    fields: [deviceTermContracts.userId],
    references: [users.id],
  }),
  plan: one(plans, {
    fields: [deviceTermContracts.planId],
    references: [plans.id],
  }),
  subscription: one(userSubscriptions, {
    fields: [deviceTermContracts.subscriptionId],
    references: [userSubscriptions.id],
  }),
}));

// Device status enum
export const deviceStatusSchema = z.enum(["active", "inactive", "swapped"]);
export const deviceTypeSchema = z.enum(["phone", "tablet", "hotspot", "wearable", "other"]);
export const deviceTermStatusSchema = z.enum(["active", "completed", "early_terminated", "transferred"]);
export const deviceTermDurationSchema = z.enum(["6_months", "1_year", "2_years", "3_years"]);

export const portRequests = pgTable("port_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  direction: text("direction").notNull(),
  phoneNumber: text("phone_number").notNull(),
  status: text("status").notNull().default("requested"),
  requestorName: text("requestor_name").notNull(),
  requestorAddress: text("requestor_address"),
  requestorZip: text("requestor_zip"),
  pin: text("pin"),
  accountNumber: text("account_number"),
  notes: text("notes"),
  errorReason: text("error_reason"),
  carrierId: text("carrier_id"),
  carrierName: text("carrier_name"),
  submittedBy: varchar("submitted_by").references(() => users.id),
  targetSubscriptionId: integer("target_subscription_id").references(() => userSubscriptions.id, { onDelete: "set null" }),
  targetBrandId: varchar("target_brand_id").references(() => brands.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertPortRequestSchema = createInsertSchema(portRequests).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertPortRequest = z.infer<typeof insertPortRequestSchema>;
export type PortRequest = typeof portRequests.$inferSelect;

export const portRequestStatusSchema = z.enum(["requested", "in_progress", "retry", "error", "completed", "cancelled"]);
export const portDirectionSchema = z.enum(["inbound", "outbound"]);
// Help Center Search Analytics
export const helpSearchLogs = pgTable("help_search_logs", {
  id: serial("id").primaryKey(),
  query: text("query").notNull(),
  userId: varchar("user_id").references(() => users.id),
  lang: text("lang").notNull().default("en"),
  resultsCount: integer("results_count").notNull().default(0),
  aiAnswered: boolean("ai_answered").notNull().default(false),
  aiAnswer: text("ai_answer"),
  rating: integer("rating"),
  sessionId: text("session_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertHelpSearchLogSchema = createInsertSchema(helpSearchLogs).omit({
  id: true,
  createdAt: true,
});

export type InsertHelpSearchLog = z.infer<typeof insertHelpSearchLogSchema>;
export type HelpSearchLog = typeof helpSearchLogs.$inferSelect;

// Invite System
export const invites = pgTable("invites", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  email: text("email").notNull(),
  invitedByUserId: varchar("invited_by_user_id").references(() => users.id, { onDelete: "set null" }),
  invitedByName: text("invited_by_name"),
  role: text("role").notNull().default("user"),
  status: text("status").notNull().default("pending"), // 'pending' | 'accepted' | 'retracted' | 'expired'
  message: text("message"),
  token: varchar("token").unique(),
  expiresAt: timestamp("expires_at"),
  retractedAt: timestamp("retracted_at"),
  retractedByUserId: varchar("retracted_by_user_id").references(() => users.id, { onDelete: "set null" }),
  acceptedAt: timestamp("accepted_at"),
  acceptedByUserId: varchar("accepted_by_user_id").references(() => users.id, { onDelete: "set null" }),
  // Resend audit trail (Task #127). Bumped each time POST /api/admin/invites/:id/resend succeeds.
  resendCount: integer("resend_count").notNull().default(0),
  lastResentAt: timestamp("last_resent_at"),
  lastResentByUserId: varchar("last_resent_by_user_id").references(() => users.id, { onDelete: "set null" }),
  lastResentByName: text("last_resent_by_name"),
  // Email delivery audit (Task: real email invites). emailDeliveryStatus is one of
  // 'pending' | 'sent' | 'failed' | 'skipped' | null (null when never attempted).
  emailDeliveryStatus: text("email_delivery_status"),
  emailLastSentAt: timestamp("email_last_sent_at"),
  emailLastError: text("email_last_error"),
  emailProvider: text("email_provider"), // 'smtp' | 'sendgrid' | 'none'
  // Optional bulk-batch grouping so admins can see "this row was part of a 35-row import".
  bulkBatchId: varchar("bulk_batch_id"),
  // Partner-role invites must carry the wholesale org so the accepted user
  // is created with the correct `users.organization_id` scope (otherwise
  // partner middleware blocks them with `__BLOCKED__`).
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertInviteSchema = createInsertSchema(invites).omit({
  id: true,
  createdAt: true,
  retractedAt: true,
  acceptedAt: true,
  acceptedByUserId: true,
  retractedByUserId: true,
  resendCount: true,
  lastResentAt: true,
  lastResentByUserId: true,
  lastResentByName: true,
  emailDeliveryStatus: true,
  emailLastSentAt: true,
  emailLastError: true,
  emailProvider: true,
  bulkBatchId: true,
  organizationId: true,
});

export type InsertInvite = z.infer<typeof insertInviteSchema>;
export type Invite = typeof invites.$inferSelect;

// Public "Request access" flow. A visitor with no invite submits their email +
// a short description; an Owner reviews and either approves (which creates the
// account with a chosen role + temporary password) or rejects the request.
export const accessRequests = pgTable("access_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  email: text("email").notNull(),
  description: text("description").notNull(),
  status: text("status").notNull().default("pending"), // 'pending' | 'approved' | 'rejected'
  reviewedByUserId: varchar("reviewed_by_user_id").references(() => users.id, { onDelete: "set null" }),
  reviewedByName: text("reviewed_by_name"),
  reviewedAt: timestamp("reviewed_at"),
  assignedRole: text("assigned_role"),
  createdUserId: varchar("created_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertAccessRequestSchema = createInsertSchema(accessRequests).omit({
  id: true,
  status: true,
  reviewedByUserId: true,
  reviewedByName: true,
  reviewedAt: true,
  assignedRole: true,
  createdUserId: true,
  createdAt: true,
});

export type InsertAccessRequest = z.infer<typeof insertAccessRequestSchema>;
export type AccessRequest = typeof accessRequests.$inferSelect;

// Business Planning
// `organizationId` (and optional `brandId`) tag a plan to a wholesale partner
// so the Partner role only sees its own plans. Admin/owner can still see and
// manage every plan (their `organizationId` filter is null in the routes).
// Both columns are nullable so legacy plans created before partner-scoping
// remain visible to admin/owner only — partners never see un-scoped plans.
export const businessPlans = pgTable("business_plans", {
  id: serial("id").primaryKey(),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  country: text("country").notNull().default("USA"),
  launchMonth: text("launch_month").notNull().default("2025-01"),
  yearsOfOperation: integer("years_of_operation").notNull().default(5),
  inputs: jsonb("inputs").notNull().default({}),
  scenarios: jsonb("scenarios").notNull().default({}),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBusinessPlanSchema = createInsertSchema(businessPlans).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertBusinessPlan = z.infer<typeof insertBusinessPlanSchema>;
export type BusinessPlan = typeof businessPlans.$inferSelect;

export const networkAlerts = pgTable("network_alerts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  externalId: text("external_id"),
  sourceChannel: text("source_channel").notNull(),
  severity: text("severity").notNull().default("info"),
  type: text("type").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  region: text("region"),
  metric: text("metric"),
  baseline: decimal("baseline", { precision: 12, scale: 4 }),
  current: decimal("current", { precision: 12, scale: 4 }),
  unit: text("unit"),
  rootCause: text("root_cause"),
  recommendation: text("recommendation"),
  status: text("status").notNull().default("active"),
  confidence: integer("confidence"),
  fingerprint: text("fingerprint").notNull(),
  recurrenceCount: integer("recurrence_count").notNull().default(1),
  firstSeenAt: timestamp("first_seen_at").defaultNow(),
  lastSeenAt: timestamp("last_seen_at").defaultNow(),
  noveltyScore: text("novelty_score").notNull().default("new"),
  rawPayload: jsonb("raw_payload"),
  resolvedAt: timestamp("resolved_at"),
  isDemo: boolean("is_demo").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertNetworkAlertSchema = createInsertSchema(networkAlerts).omit({
  id: true,
  createdAt: true,
});

export type InsertNetworkAlert = z.infer<typeof insertNetworkAlertSchema>;
export type NetworkAlert = typeof networkAlerts.$inferSelect;

export const networkAlertConfig = pgTable("network_alert_config", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  baseUrl: text("base_url").notNull(),
  apiKey: text("api_key"),
  pollingIntervalSeconds: integer("polling_interval_seconds").notNull().default(300),
  isEnabled: boolean("is_enabled").notNull().default(true),
  lastSyncAt: timestamp("last_sync_at"),
  lastSyncStatus: text("last_sync_status"),
  lastSyncAlertCount: integer("last_sync_alert_count"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertNetworkAlertConfigSchema = createInsertSchema(networkAlertConfig).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertNetworkAlertConfig = z.infer<typeof insertNetworkAlertConfigSchema>;
export type NetworkAlertConfig = typeof networkAlertConfig.$inferSelect;

export const networkAlertOccurrences = pgTable("network_alert_occurrences", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  alertId: varchar("alert_id").notNull(),
  fingerprint: text("fingerprint").notNull(),
  severity: text("severity").notNull(),
  sourceChannel: text("source_channel").notNull(),
  type: text("type").notNull(),
  region: text("region"),
  detectedAt: timestamp("detected_at").defaultNow(),
  rawPayload: jsonb("raw_payload"),
  createdAt: timestamp("created_at").defaultNow(),
});

export type NetworkAlertOccurrence = typeof networkAlertOccurrences.$inferSelect;

export const roadmapSections = pgTable("roadmap_sections", {
  id: serial("id").primaryKey(),
  sectionNumber: integer("section_number").notNull(),
  name: text("name").notNull(),
  color: text("color").notNull().default("#3b82f6"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertRoadmapSectionSchema = createInsertSchema(roadmapSections).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertRoadmapSection = z.infer<typeof insertRoadmapSectionSchema>;
export type RoadmapSection = typeof roadmapSections.$inferSelect;

export const roadmapItems = pgTable("roadmap_items", {
  id: serial("id").primaryKey(),
  sectionId: integer("section_id").references(() => roadmapSections.id, { onDelete: "cascade" }).notNull(),
  taskNumber: text("task_number").notNull(),
  name: text("name").notNull(),
  assignedTo: text("assigned_to"),
  effortWeeks: integer("effort_weeks"),
  startDate: text("start_date"),
  endDate: text("end_date"),
  progress: integer("progress").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertRoadmapItemSchema = createInsertSchema(roadmapItems).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertRoadmapItem = z.infer<typeof insertRoadmapItemSchema>;
export type RoadmapItem = typeof roadmapItems.$inferSelect;

export const developerApiCredentials = pgTable("developer_api_credentials", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }).notNull(),
  environment: text("environment").notNull().default("dev"),
  clientId: text("client_id").default(""),
  clientSecret: text("client_secret").default(""),
  apiKey: text("api_key").default(""),
  authToken: text("auth_token").default(""),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDeveloperApiCredentialSchema = createInsertSchema(developerApiCredentials).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertDeveloperApiCredential = z.infer<typeof insertDeveloperApiCredentialSchema>;
export type DeveloperApiCredential = typeof developerApiCredentials.$inferSelect;

export const developerTestChecklists = pgTable("developer_test_checklists", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertDeveloperTestChecklistSchema = createInsertSchema(developerTestChecklists).omit({
  id: true,
  createdAt: true,
});

export type InsertDeveloperTestChecklist = z.infer<typeof insertDeveloperTestChecklistSchema>;
export type DeveloperTestChecklist = typeof developerTestChecklists.$inferSelect;

export const developerTestCases = pgTable("developer_test_cases", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  checklistId: varchar("checklist_id").references(() => developerTestChecklists.id, { onDelete: "cascade" }).notNull(),
  category: text("category").notNull(),
  name: text("name").notNull(),
  endpoint: text("endpoint").notNull(),
  method: text("method").notNull(),
  expectedResult: text("expected_result").notNull(),
  status: text("status").notNull().default("not_tested"),
  lastTestedAt: timestamp("last_tested_at"),
  testerNotes: text("tester_notes").default(""),
});

export const insertDeveloperTestCaseSchema = createInsertSchema(developerTestCases).omit({
  id: true,
});

export type InsertDeveloperTestCase = z.infer<typeof insertDeveloperTestCaseSchema>;
export type DeveloperTestCase = typeof developerTestCases.$inferSelect;

// ======================================
// Subscriber Network Events
// ======================================
export const subscriberNetworkEvents = pgTable("subscriber_network_events", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  cellId: text("cell_id"),
  lac: text("lac"),
  tac: text("tac"),
  latitude: decimal("latitude", { precision: 10, scale: 7 }),
  longitude: decimal("longitude", { precision: 10, scale: 7 }),
  networkType: text("network_type"),
  roaming: boolean("roaming").default(false),
  connectedNetwork: text("connected_network"),
  duration: integer("duration"),
  metadata: jsonb("metadata"),
  eventAt: timestamp("event_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertSubscriberNetworkEventSchema = createInsertSchema(subscriberNetworkEvents).omit({
  id: true,
  createdAt: true,
});
export type SubscriberNetworkEvent = typeof subscriberNetworkEvents.$inferSelect;
export type InsertSubscriberNetworkEvent = z.infer<typeof insertSubscriberNetworkEventSchema>;

// ======================================
// Subscriber Data Sessions
// ======================================
export const subscriberDataSessions = pgTable("subscriber_data_sessions", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "set null" }),
  startTime: timestamp("start_time").notNull(),
  endTime: timestamp("end_time"),
  bytesUp: decimal("bytes_up", { precision: 16, scale: 0 }).default("0"),
  bytesDown: decimal("bytes_down", { precision: 16, scale: 0 }).default("0"),
  apn: text("apn"),
  bearer: text("bearer"),
  cellId: text("cell_id"),
  networkType: text("network_type"),
  status: text("status").notNull().default("active"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertSubscriberDataSessionSchema = createInsertSchema(subscriberDataSessions).omit({
  id: true,
  createdAt: true,
});
export type SubscriberDataSession = typeof subscriberDataSessions.$inferSelect;
export type InsertSubscriberDataSession = z.infer<typeof insertSubscriberDataSessionSchema>;

// ======================================
// Subscriber Signaling Events
// ======================================
export const subscriberSignalingEvents = pgTable("subscriber_signaling_events", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  causeCode: text("cause_code"),
  details: text("details"),
  cellId: text("cell_id"),
  result: text("result"),
  metadata: jsonb("metadata"),
  eventAt: timestamp("event_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertSubscriberSignalingEventSchema = createInsertSchema(subscriberSignalingEvents).omit({
  id: true,
  createdAt: true,
});
export type SubscriberSignalingEvent = typeof subscriberSignalingEvents.$inferSelect;
export type InsertSubscriberSignalingEvent = z.infer<typeof insertSubscriberSignalingEventSchema>;

// ======================================
// Campaigns & Promos
// ======================================
export const campaignStatusEnum = ["draft", "scheduled", "active", "paused", "completed", "archived"] as const;
export type CampaignStatus = typeof campaignStatusEnum[number];

export const campaignScheduleTypeEnum = ["one_time", "recurring"] as const;
export type CampaignScheduleType = typeof campaignScheduleTypeEnum[number];

export const campaignRecurrenceEnum = ["daily", "weekly", "monthly", "custom"] as const;
export type CampaignRecurrence = typeof campaignRecurrenceEnum[number];

export const CAMPAIGN_TRANSITIONS: Record<CampaignStatus, CampaignStatus[]> = {
  draft: ["scheduled", "archived"],
  scheduled: ["active", "draft", "archived"],
  active: ["paused", "completed", "archived"],
  paused: ["active", "completed", "archived"],
  completed: ["archived"],
  archived: [],
};

export const campaignTemplates = pgTable("campaign_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  type: text("type").notNull(),
  category: text("category").notNull(),
  channel: text("channel").default("sms"),
  defaultContent: text("default_content"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCampaignTemplateSchema = createInsertSchema(campaignTemplates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertCampaignTemplate = z.infer<typeof insertCampaignTemplateSchema>;
export type CampaignTemplate = typeof campaignTemplates.$inferSelect;

export const campaigns = pgTable("campaigns", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  type: text("type").notNull().default("push_notification"),
  status: text("status").notNull().default("draft"),
  channel: text("channel").default("sms"),
  content: text("content"),
  targetAudience: text("target_audience"),
  metadata: jsonb("metadata"),
  channelConfig: jsonb("channel_config"),
  templateId: varchar("template_id").references(() => campaignTemplates.id, { onDelete: "set null" }),
  scheduleType: text("schedule_type"),
  recurrence: text("recurrence"),
  cronExpression: text("cron_expression"),
  scheduledAt: timestamp("scheduled_at"),
  startDate: timestamp("start_date"),
  endDate: timestamp("end_date"),
  nextRunAt: timestamp("next_run_at"),
  lastRunAt: timestamp("last_run_at"),
  validFrom: timestamp("valid_from"),
  validTo: timestamp("valid_to"),
  createdBy: varchar("created_by").references(() => users.id, { onDelete: "set null" }),
  sentAt: timestamp("sent_at"),
  totalRecipients: integer("total_recipients").default(0),
  deliveredCount: integer("delivered_count").default(0),
  failedCount: integer("failed_count").default(0),
  openedCount: integer("opened_count").default(0),
  clickedCount: integer("clicked_count").default(0),
  redeemedCount: integer("redeemed_count").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCampaignSchema = createInsertSchema(campaigns).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertCampaign = z.infer<typeof insertCampaignSchema>;
export type Campaign = typeof campaigns.$inferSelect;

export const campaignDeliveries = pgTable("campaign_deliveries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  campaignId: varchar("campaign_id").references(() => campaigns.id, { onDelete: "cascade" }).notNull(),
  subscriberId: varchar("subscriber_id").references(() => users.id, { onDelete: "set null" }),
  channel: text("channel").notNull(),
  status: text("status").notNull().default("pending"),
  message: text("message"),
  metadata: jsonb("metadata"),
  sentAt: timestamp("sent_at"),
  deliveredAt: timestamp("delivered_at"),
  failedAt: timestamp("failed_at"),
  openedAt: timestamp("opened_at"),
  clickedAt: timestamp("clicked_at"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCampaignDeliverySchema = createInsertSchema(campaignDeliveries).omit({
  id: true,
  createdAt: true,
});
export type CampaignDelivery = typeof campaignDeliveries.$inferSelect;
export type InsertCampaignDelivery = z.infer<typeof insertCampaignDeliverySchema>;

// ======================================
// Campaign Audiences
// ======================================
export const audienceTypeEnum = ["all_subscribers", "by_group", "by_plan", "by_country", "by_role", "custom"] as const;
export type AudienceType = typeof audienceTypeEnum[number];

export const campaignAudiences = pgTable("campaign_audiences", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  campaignId: varchar("campaign_id").references(() => campaigns.id, { onDelete: "cascade" }).notNull(),
  audienceType: text("audience_type").notNull().default("all_subscribers"),
  filters: jsonb("filters"),
  estimatedReach: integer("estimated_reach").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCampaignAudienceSchema = createInsertSchema(campaignAudiences).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertCampaignAudience = z.infer<typeof insertCampaignAudienceSchema>;
export type CampaignAudience = typeof campaignAudiences.$inferSelect;

// ======================================
// Campaign Audit Log
// ======================================
export const campaignAuditLog = pgTable("campaign_audit_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  campaignId: varchar("campaign_id").references(() => campaigns.id, { onDelete: "cascade" }).notNull(),
  action: text("action").notNull(),
  fromStatus: text("from_status"),
  toStatus: text("to_status"),
  userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  userName: text("user_name"),
  details: text("details"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCampaignAuditLogSchema = createInsertSchema(campaignAuditLog).omit({
  id: true,
  createdAt: true,
});

export type InsertCampaignAuditLog = z.infer<typeof insertCampaignAuditLogSchema>;
export type CampaignAuditLogEntry = typeof campaignAuditLog.$inferSelect;

// ======================================
// OTA (Over The Air) Pushes
// ======================================
export const otaPushes = pgTable("ota_pushes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  mode: text("mode").notNull(),
  status: text("status").notNull().default("pending"),
  targetMsisdn: text("target_msisdn"),
  targetAudience: jsonb("target_audience"),
  simProfileBuild: text("sim_profile_build").notNull(),
  files: jsonb("files"),
  scheduledAt: timestamp("scheduled_at"),
  triggeredBy: text("triggered_by"),
  lifecycleFlowId: varchar("lifecycle_flow_id"),
  metadata: jsonb("metadata"),
  deliveredCount: integer("delivered_count").default(0),
  failedCount: integer("failed_count").default(0),
  totalCount: integer("total_count").default(1),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOtaPushSchema = createInsertSchema(otaPushes).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type OtaPush = typeof otaPushes.$inferSelect;
export type InsertOtaPush = z.infer<typeof insertOtaPushSchema>;

// ======================================
// OTA Lifecycle Flows
// ======================================
export const otaLifecycleFlows = pgTable("ota_lifecycle_flows", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  triggerEvent: text("trigger_event").notNull(),
  conditions: jsonb("conditions"),
  simProfileBuild: text("sim_profile_build").notNull(),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOtaLifecycleFlowSchema = createInsertSchema(otaLifecycleFlows).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type OtaLifecycleFlow = typeof otaLifecycleFlows.$inferSelect;
export type InsertOtaLifecycleFlow = z.infer<typeof insertOtaLifecycleFlowSchema>;

// ======================================
// Cell Broadcasts
// ======================================
export const cellBroadcasts = pgTable("cell_broadcasts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  type: text("type").notNull(),
  title: text("title").notNull(),
  message: text("message").notNull(),
  cellIds: text("cell_ids").array(),
  geographicArea: text("geographic_area"),
  priority: text("priority").notNull().default("normal"),
  scheduleType: text("schedule_type").notNull().default("one_time"),
  recurrenceConfig: jsonb("recurrence_config"),
  status: text("status").notNull().default("draft"),
  regulatoryType: text("regulatory_type"),
  deliveredCells: integer("delivered_cells").default(0),
  totalCells: integer("total_cells").default(0),
  sentAt: timestamp("sent_at"),
  isRecurringActive: boolean("is_recurring_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCellBroadcastSchema = createInsertSchema(cellBroadcasts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type CellBroadcast = typeof cellBroadcasts.$inferSelect;
export type InsertCellBroadcast = z.infer<typeof insertCellBroadcastSchema>;

// ======================================
// Promotions
// ======================================
export const promotions = pgTable("promotions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  type: text("type").notNull(),
  value: decimal("value", { precision: 10, scale: 2 }).notNull(),
  conditions: jsonb("conditions"),
  validFrom: timestamp("valid_from"),
  validTo: timestamp("valid_to"),
  campaignId: varchar("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertPromotionSchema = createInsertSchema(promotions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type Promotion = typeof promotions.$inferSelect;
export type InsertPromotion = z.infer<typeof insertPromotionSchema>;

// ======================================
// Promo Codes
// ======================================
export const promoCodes = pgTable("promo_codes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  promotionId: varchar("promotion_id").references(() => promotions.id, { onDelete: "cascade" }).notNull(),
  code: text("code").notNull(),
  codeType: text("code_type").notNull(),
  maxRedemptions: integer("max_redemptions").default(1),
  currentRedemptions: integer("current_redemptions").default(0),
  status: text("status").notNull().default("active"),
  redeemedBy: jsonb("redeemed_by"),
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPromoCodeSchema = createInsertSchema(promoCodes).omit({
  id: true,
  currentRedemptions: true,
  redeemedBy: true,
  createdAt: true,
});
export type PromoCode = typeof promoCodes.$inferSelect;
export type InsertPromoCode = z.infer<typeof insertPromoCodeSchema>;

// ======================================
// Git Instructions (Skills)
// ======================================
export const gitInstructions = pgTable("git_instructions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  // Task #304: URL is no longer required — body-only Skills (e.g. the
  // RFI/RFQ doctrine) are stored entirely in the `body` column.
  url: text("url"),
  description: text("description"),
  sortOrder: integer("sort_order").default(0),
  // Task #304: Skill body lifted into the row so the Ethos editor and
  // downstream prompt resolvers can read/write content directly without
  // refetching the source repo. `kind` is a free-form classifier — the
  // RFI/RFQ doctrine skill uses kind='rfi_rfq'; existing rows default to
  // 'git'. `version` is bumped on every body edit so prompts can stamp
  // "Guided by: <name> v<n>".
  body: text("body"),
  kind: text("kind").notNull().default("git"),
  version: integer("version").notNull().default(1),
  sourceFilename: text("source_filename"),
  sourceMimeType: text("source_mime_type"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertGitInstructionSchema = createInsertSchema(gitInstructions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  version: true,
});
export type GitInstruction = typeof gitInstructions.$inferSelect;
export type InsertGitInstruction = z.infer<typeof insertGitInstructionSchema>;

// ======================================
// eSIM Authentication System
// ======================================

export const esimAuthUsers = pgTable("esim_auth_users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }).notNull(),
  userId: varchar("user_id").notNull(),
  iccid: varchar("iccid", { length: 22 }),
  msisdn: varchar("msisdn", { length: 20 }),
  imei: varchar("imei", { length: 20 }),
  deviceId: varchar("device_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertEsimAuthUserSchema = createInsertSchema(esimAuthUsers).omit({
  id: true,
  createdAt: true,
});
export type EsimAuthUser = typeof esimAuthUsers.$inferSelect;
export type InsertEsimAuthUser = z.infer<typeof insertEsimAuthUserSchema>;

export const esimAuthKeys = pgTable("esim_auth_keys", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }).notNull(),
  userId: varchar("user_id").notNull(),
  keyType: text("key_type").notNull(), // 'app' | 'applet'
  publicKey: text("public_key").notNull(),
  algorithm: text("algorithm").notNull(), // 'EdDSA' | 'ES256'
  isActive: boolean("is_active").default(true),
  rotationDueDate: timestamp("rotation_due_date"),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertEsimAuthKeySchema = createInsertSchema(esimAuthKeys).omit({
  id: true,
  createdAt: true,
  revokedAt: true,
});
export type EsimAuthKey = typeof esimAuthKeys.$inferSelect;
export type InsertEsimAuthKey = z.infer<typeof insertEsimAuthKeySchema>;

export const esimAuthTransactions = pgTable("esim_auth_transactions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }).notNull(),
  userId: varchar("user_id").notNull(),
  status: text("status").notNull().default("pending"), // 'pending' | 'completed' | 'failed'
  deviceInfo: jsonb("device_info"), // { imei, msisdn, iccid, location: { lat, lon }, ip }
  appJws: text("app_jws"),
  appletJws: text("applet_jws"),
  combinedJws: text("combined_jws"),
  nonce: varchar("nonce"),
  otaCommands: jsonb("ota_commands"), // [{ command_type, apdu, status }]
  locationData: jsonb("location_data"), // { lat, lon, city, country, timezone }
  createdAt: timestamp("created_at").defaultNow(),
  completedAt: timestamp("completed_at"),
});

export const insertEsimAuthTransactionSchema = createInsertSchema(esimAuthTransactions).omit({
  id: true,
  createdAt: true,
});
export type EsimAuthTransaction = typeof esimAuthTransactions.$inferSelect;
export type InsertEsimAuthTransaction = z.infer<typeof insertEsimAuthTransactionSchema>;

export const esimAuthConfig = pgTable("esim_auth_config", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }).notNull().unique(),
  enabled: boolean("enabled").default(false),
  supportedAlgorithms: jsonb("supported_algorithms").default(sql`'["EdDSA", "ES256"]'::jsonb`),
  keyRotationDays: integer("key_rotation_days").default(90),
  nonceTtlSeconds: integer("nonce_ttl_seconds").default(300),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertEsimAuthConfigSchema = createInsertSchema(esimAuthConfig).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type EsimAuthConfig = typeof esimAuthConfig.$inferSelect;
export type InsertEsimAuthConfig = z.infer<typeof insertEsimAuthConfigSchema>;

export const esimAuthNonces = pgTable("esim_auth_nonces", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }).notNull(),
  nonce: varchar("nonce").notNull(),
  userId: varchar("user_id").notNull(),
  used: boolean("used").default(false),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export type EsimAuthNonce = typeof esimAuthNonces.$inferSelect;

// ======================================
// Subscription Lifecycle State Machine
// ======================================
export const SUBSCRIPTION_STATES = [
  "created",
  "pending_activation",
  "active",
  "suspended",
  "grace_period",
  "expired",
  "cancelled",
  "terminated",
] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

export const VALID_STATE_TRANSITIONS: Record<SubscriptionState, SubscriptionState[]> = {
  created: ["pending_activation", "active", "cancelled"],
  pending_activation: ["active", "cancelled"],
  active: ["suspended", "grace_period", "expired", "cancelled"],
  suspended: ["active", "cancelled", "terminated"],
  grace_period: ["active", "expired", "cancelled"],
  expired: ["active", "terminated"],
  cancelled: ["terminated"],
  terminated: [],
};

// ======================================
// Subscription Events (audit log)
// ======================================
export const subscriptionEvents = pgTable("subscription_events", {
  id: serial("id").primaryKey(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "cascade" }).notNull(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  eventType: text("event_type").notNull(),
  fromState: text("from_state"),
  toState: text("to_state"),
  actorId: varchar("actor_id").references(() => users.id),
  actorRole: text("actor_role"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertSubscriptionEventSchema = createInsertSchema(subscriptionEvents).omit({
  id: true,
  createdAt: true,
});
export type SubscriptionEvent = typeof subscriptionEvents.$inferSelect;
export type InsertSubscriptionEvent = z.infer<typeof insertSubscriptionEventSchema>;

// ======================================
// Subscription Snapshots (configuration checkpoints)
// ======================================
export const subscriptionSnapshots = pgTable("subscription_snapshots", {
  id: serial("id").primaryKey(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "cascade" }).notNull(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  name: text("name").notNull(),
  description: text("description"),
  snapshotData: jsonb("snapshot_data").notNull(),
  createdBy: varchar("created_by").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertSubscriptionSnapshotSchema = createInsertSchema(subscriptionSnapshots).omit({
  id: true,
  createdAt: true,
});
export type SubscriptionSnapshot = typeof subscriptionSnapshots.$inferSelect;
export type InsertSubscriptionSnapshot = z.infer<typeof insertSubscriptionSnapshotSchema>;

// ======================================
// Scheduled Outbound Calls (subscriber Advanced Routing)
// ======================================
export const scheduledOutboundCalls = pgTable("scheduled_outbound_calls", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  recipient: text("recipient").notNull(), // phone number or SIP address
  scheduledAt: timestamp("scheduled_at").notNull(),
  purpose: text("purpose"), // purpose / call script
  recurrence: text("recurrence").notNull().default("none"), // "none" | "daily" | "weekly" | "monthly"
  status: text("status").notNull().default("scheduled"), // "scheduled" | "completed" | "cancelled"
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertScheduledOutboundCallSchema = createInsertSchema(scheduledOutboundCalls).omit({
  id: true,
  createdAt: true,
});
export type ScheduledOutboundCall = typeof scheduledOutboundCalls.$inferSelect;
export type InsertScheduledOutboundCall = z.infer<typeof insertScheduledOutboundCallSchema>;

// ======================================
// Contextual Connectivity Events (subscriber My Network)
// ======================================
// These are user-declared intents/windows. Settings events are planned/
// simulated until a future location-aware enforcement service exists.
export const connectivityEvents = pgTable("connectivity_events", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  kind: text("kind").notNull(), // scheduled_call | data_priority | network_preference | call_handling
  triggerType: text("trigger_type").notNull(), // time | location | both
  scheduleMode: text("schedule_mode").notNull(), // one_time | recurring | until_target
  title: text("title").notNull(),
  scheduleStart: timestamp("schedule_start"),
  scheduleEnd: timestamp("schedule_end"),
  recurrence: text("recurrence"), // daily | weekly | monthly
  locationLabel: text("location_label"),
  targetDefinition: jsonb("target_definition"),
  targetProgress: integer("target_progress").notNull().default(0),
  status: text("status").notNull().default("upcoming"), // upcoming | active | completed | cancelled
  origin: text("origin").notNull().default("manual"), // agent | manual
  scheduledCallId: integer("scheduled_call_id").references(() => scheduledOutboundCalls.id, { onDelete: "set null" }),
  acrRuleKey: text("acr_rule_key"),
  details: jsonb("details"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertConnectivityEventSchema = createInsertSchema(connectivityEvents).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type ConnectivityEvent = typeof connectivityEvents.$inferSelect;
export type InsertConnectivityEvent = z.infer<typeof insertConnectivityEventSchema>;

// ======================================
// Invoice Reminders (per-user reminder preferences)
// ======================================
export const invoiceReminders = pgTable("invoice_reminders", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull().unique(),
  daysBeforeDue: integer("days_before_due").notNull().default(3),
  channel: text("channel").notNull().default("email"),
  enabled: boolean("enabled").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertInvoiceReminderSchema = createInsertSchema(invoiceReminders).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InvoiceReminder = typeof invoiceReminders.$inferSelect;
export type InsertInvoiceReminder = z.infer<typeof insertInvoiceReminderSchema>;

// ======================================
// Orders (lifecycle action tracking)
// ======================================
export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  orderNumber: text("order_number").notNull().unique(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id),
  planId: varchar("plan_id").references(() => plans.id),
  orderType: text("order_type").notNull(),
  status: text("status").notNull().default("pending"),
  source: text("source").notNull().default("self_service"),
  actorId: varchar("actor_id").references(() => users.id),
  actorRole: text("actor_role"),
  paymentMode: text("payment_mode").notNull().default("live"), // live | test
  settlementStatus: text("settlement_status").notNull().default("settled"), // pending | settled | failed | simulated
  previousState: text("previous_state"),
  newState: text("new_state"),
  previousPlanId: varchar("previous_plan_id"),
  newPlanId: varchar("new_plan_id"),
  metadata: jsonb("metadata"),
  notes: text("notes"),
  completedAt: timestamp("completed_at"),
  failedAt: timestamp("failed_at"),
  failureReason: text("failure_reason"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOrderSchema = createInsertSchema(orders).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  paymentMode: z.enum(["live", "test"]).optional(),
  settlementStatus: z.enum(["pending", "settled", "failed", "simulated"]).optional(),
});
export type Order = typeof orders.$inferSelect;
export type InsertOrder = z.infer<typeof insertOrderSchema>;

export const brandNetworkConfigs = pgTable("brand_network_configs", {
  id: serial("id").primaryKey(),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }).notNull(),
  configType: text("config_type").notNull(),
  name: text("name").notNull(),
  config: jsonb("config").notNull().default({}),
  status: text("status").default("active"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBrandNetworkConfigSchema = createInsertSchema(brandNetworkConfigs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type BrandNetworkConfig = typeof brandNetworkConfigs.$inferSelect;
export type InsertBrandNetworkConfig = z.infer<typeof insertBrandNetworkConfigSchema>;

export const maintenanceOperations = pgTable("maintenance_operations", {
  id: serial("id").primaryKey(),
  mopNumber: text("mop_number").notNull().unique(),
  title: text("title").notNull(),
  description: text("description"),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  changeType: text("change_type").notNull(),
  status: text("status").notNull().default("draft"),
  changes: jsonb("changes").notNull().default({}),
  rollbackPlan: text("rollback_plan"),
  scheduledAt: timestamp("scheduled_at"),
  babysitterEnabled: boolean("babysitter_enabled").default(false),
  babysitterDurationHours: integer("babysitter_duration_hours").default(12),
  babysitterIntervalMinutes: integer("babysitter_interval_minutes").default(30),
  initiatedBy: varchar("initiated_by").references(() => users.id, { onDelete: "set null" }),
  initiatedAt: timestamp("initiated_at").defaultNow(),
  approvedBy: varchar("approved_by").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at"),
  executedAt: timestamp("executed_at"),
  completedAt: timestamp("completed_at"),
  rejectedAt: timestamp("rejected_at"),
  rejectionReason: text("rejection_reason"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertMaintenanceOperationSchema = createInsertSchema(maintenanceOperations).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type MaintenanceOperation = typeof maintenanceOperations.$inferSelect;
export type InsertMaintenanceOperation = z.infer<typeof insertMaintenanceOperationSchema>;

// ======================================
// Operations Retrospectives & Eureka Log
// ======================================
export const RETROSPECTIVE_SOURCE_TYPES = ["mop", "ticket", "network_alert", "manual"] as const;
export type RetrospectiveSourceType = (typeof RETROSPECTIVE_SOURCE_TYPES)[number];

export const retrospectives = pgTable("retrospectives", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sourceType: text("source_type").notNull(), // mop | ticket | network_alert | manual
  sourceId: text("source_id"), // FK identifier as text (mop/ticket are int, alerts are uuid)
  sourceLabel: text("source_label"), // human-friendly: e.g. "MOP-00042" / "TKT-00123"
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  whatHappened: text("what_happened").notNull(),
  rootCause: text("root_cause"),
  fix: text("fix"),
  eli10: text("eli10"), // explain like I'm 10
  eureka: text("eureka"), // one-line "aha" takeaway
  tags: text("tags").array().default(sql`ARRAY[]::text[]`),
  occurredAt: timestamp("occurred_at"),
  authorUserId: varchar("author_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertRetrospectiveSchema = createInsertSchema(retrospectives).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  sourceType: z.enum(RETROSPECTIVE_SOURCE_TYPES),
  title: z.string().min(3).max(300),
  whatHappened: z.string().min(5),
  tags: z.array(z.string()).optional(),
});

export type Retrospective = typeof retrospectives.$inferSelect;
export type InsertRetrospective = z.infer<typeof insertRetrospectiveSchema>;

// ======================================
// Incident Investigation Workbench (Task #169)
// ======================================
export const INVESTIGATION_STATUSES = [
  "open",
  "investigating",
  "awaiting_verification",
  "closed",
] as const;
export type InvestigationStatus = (typeof INVESTIGATION_STATUSES)[number];

export const INVESTIGATION_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type InvestigationSeverity = (typeof INVESTIGATION_SEVERITIES)[number];

export const INVESTIGATION_RESOLUTIONS = [
  "fixed",
  "cannot_reproduce",
  "duplicate",
  "wont_fix",
] as const;
export type InvestigationResolution = (typeof INVESTIGATION_RESOLUTIONS)[number];

export const INVESTIGATION_SNAPSHOT_KINDS = ["initial", "recheck"] as const;
export type InvestigationSnapshotKind = (typeof INVESTIGATION_SNAPSHOT_KINDS)[number];

export const INVESTIGATION_ACTIVITY_KINDS = [
  "created",
  "status_change",
  "note",
  "snapshot",
  "recheck",
  "repro_added",
  "repro_removed",
  "closed",
  "reopened",
  "retrospective_linked",
  "attachment_added",
  "attachment_removed",
] as const;
export type InvestigationActivityKind = (typeof INVESTIGATION_ACTIVITY_KINDS)[number];

export const investigations = pgTable("investigations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  title: text("title").notNull(),
  status: text("status").notNull().default("open"),
  severity: text("severity").notNull().default("medium"),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  ownerUserId: varchar("owner_user_id").references(() => users.id, { onDelete: "set null" }),
  subscriberId: varchar("subscriber_id").references(() => users.id, { onDelete: "set null" }),
  subscriberLabel: text("subscriber_label"),
  ticketId: integer("ticket_id").references(() => supportTickets.id, { onDelete: "set null" }),
  ticketLabel: text("ticket_label"),
  tags: text("tags").array().default(sql`ARRAY[]::text[]`),
  summary: text("summary"),
  expectedBehavior: text("expected_behavior"),
  actualBehavior: text("actual_behavior"),
  environment: text("environment"),
  resolution: text("resolution"),
  resolutionNotes: text("resolution_notes"),
  retrospectiveId: varchar("retrospective_id").references(() => retrospectives.id, { onDelete: "set null" }),
  createdByUserId: varchar("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  closedAt: timestamp("closed_at"),
  closedByUserId: varchar("closed_by_user_id").references(() => users.id, { onDelete: "set null" }),
  lastActivityAt: timestamp("last_activity_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertInvestigationSchema = createInsertSchema(investigations).omit({
  id: true,
  closedAt: true,
  closedByUserId: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  title: z.string().min(3).max(300),
  status: z.enum(INVESTIGATION_STATUSES).optional(),
  severity: z.enum(INVESTIGATION_SEVERITIES).optional(),
  tags: z.array(z.string()).optional(),
});

export type Investigation = typeof investigations.$inferSelect;
export type InsertInvestigation = z.infer<typeof insertInvestigationSchema>;

export const investigationSnapshots = pgTable("investigation_snapshots", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  investigationId: varchar("investigation_id").notNull().references(() => investigations.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().default("initial"),
  capturedAt: timestamp("captured_at").defaultNow(),
  capturedByUserId: varchar("captured_by_user_id").references(() => users.id, { onDelete: "set null" }),
  payload: jsonb("payload").notNull(),
  summary: text("summary"),
});

export const insertInvestigationSnapshotSchema = createInsertSchema(investigationSnapshots).omit({
  id: true,
  capturedAt: true,
});
export type InvestigationSnapshot = typeof investigationSnapshots.$inferSelect;
export type InsertInvestigationSnapshot = z.infer<typeof insertInvestigationSnapshotSchema>;

export const investigationReproSteps = pgTable("investigation_repro_steps", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  investigationId: varchar("investigation_id").notNull().references(() => investigations.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
  description: text("description").notNull(),
  expectedResult: text("expected_result"),
  actualResult: text("actual_result"),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertInvestigationReproStepSchema = createInsertSchema(investigationReproSteps).omit({
  id: true,
  createdAt: true,
}).extend({
  description: z.string().min(1).max(2000),
  expectedResult: z.string().max(2000).optional().nullable(),
  actualResult: z.string().max(2000).optional().nullable(),
});
export type InvestigationReproStep = typeof investigationReproSteps.$inferSelect;
export type InsertInvestigationReproStep = z.infer<typeof insertInvestigationReproStepSchema>;

export const investigationActivity = pgTable("investigation_activity", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  investigationId: varchar("investigation_id").notNull().references(() => investigations.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  message: text("message"),
  actorUserId: varchar("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  payload: jsonb("payload"),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertInvestigationActivitySchema = createInsertSchema(investigationActivity).omit({
  id: true,
  createdAt: true,
});
export type InvestigationActivity = typeof investigationActivity.$inferSelect;
export type InsertInvestigationActivity = z.infer<typeof insertInvestigationActivitySchema>;

// SLA budgets per severity (Task #205). Each open investigation must transition
// to a terminal state within `budgetMinutes` of creation; otherwise the
// scheduled SLA checker emits a notification and flags the row in the list.
export const investigationSlaConfigs = pgTable("investigation_sla_configs", {
  severity: text("severity").primaryKey(),
  budgetMinutes: integer("budget_minutes").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertInvestigationSlaConfigSchema = createInsertSchema(investigationSlaConfigs)
  .omit({ updatedAt: true })
  .extend({
    severity: z.enum(INVESTIGATION_SEVERITIES),
    budgetMinutes: z.number().int().min(1).max(60 * 24 * 90),
    enabled: z.boolean().optional(),
  });
export type InvestigationSlaConfig = typeof investigationSlaConfigs.$inferSelect;
export type InsertInvestigationSlaConfig = z.infer<typeof insertInvestigationSlaConfigSchema>;

// Attachments for investigations (Task #207). Files are stored on disk under
// /uploads/investigations and a sidecar bytea copy in
// investigation_attachment_blobs guarantees durability across redeploys.
export const investigationAttachments = pgTable("investigation_attachments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  investigationId: varchar("investigation_id").notNull().references(() => investigations.id, { onDelete: "cascade" }),
  activityId: varchar("activity_id").references(() => investigationActivity.id, { onDelete: "set null" }),
  filename: text("filename").notNull(),
  originalName: text("original_name").notNull(),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  url: text("url").notNull(),
  description: text("description"),
  uploadedByUserId: varchar("uploaded_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertInvestigationAttachmentSchema = createInsertSchema(investigationAttachments).omit({
  id: true,
  createdAt: true,
});
export type InvestigationAttachment = typeof investigationAttachments.$inferSelect;
export type InsertInvestigationAttachment = z.infer<typeof insertInvestigationAttachmentSchema>;

export const investigationAttachmentBlobs = pgTable("investigation_attachment_blobs", {
  attachmentId: varchar("attachment_id")
    .primaryKey()
    .references(() => investigationAttachments.id, { onDelete: "cascade" }),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  content: customType<{ data: Buffer; notNull: true; default: false }>({
    dataType() { return "bytea"; },
  })("content").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

// ======================================
// Lifecycle Configurations
// ======================================
export const LIFECYCLE_TRIGGER_EVENTS = [
  "activation",
  "plan_change",
  "roaming_entry",
  "roaming_exit",
  "suspension",
  "reactivation",
  "grace_period_start",
  "grace_period_end",
  "payment_failure",
  "usage_threshold",
  "expiry",
  "termination",
] as const;
export type LifecycleTriggerEvent = (typeof LIFECYCLE_TRIGGER_EVENTS)[number];

export const LIFECYCLE_ACTIONS = [
  "ota_push",
  "notification",
  "plan_downgrade",
  "suspension",
  "network_policy_change",
] as const;
export type LifecycleAction = (typeof LIFECYCLE_ACTIONS)[number];

export const lifecycleConfigurations = pgTable("lifecycle_configurations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  triggerEvent: text("trigger_event").notNull(),
  conditions: jsonb("conditions"),
  actions: jsonb("actions"),
  priority: integer("priority").default(0),
  isActive: boolean("is_active").default(true),
  planId: varchar("plan_id").references(() => plans.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertLifecycleConfigurationSchema = createInsertSchema(lifecycleConfigurations).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type LifecycleConfiguration = typeof lifecycleConfigurations.$inferSelect;
export type InsertLifecycleConfiguration = z.infer<typeof insertLifecycleConfigurationSchema>;

// ======================================
// Risk Management
// ======================================
export const riskEvents = pgTable("risk_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  category: text("category").notNull(), // fraud | high_usage | credit_abuse | auth_anomaly | restricted_destination | lifecycle_anomaly | network_event
  severity: text("severity").notNull(), // low | medium | high | critical
  status: text("status").notNull().default("open"), // open | investigating | mitigated | dismissed
  title: text("title").notNull(),
  description: text("description"),
  financialImpactUsd: decimal("financial_impact_usd", { precision: 12, scale: 2 }).notNull().default("0"),
  subjectType: text("subject_type"), // subscriber | plan | ip | destination | session
  subjectId: text("subject_id"),
  subjectLabel: text("subject_label"),
  planId: varchar("plan_id"),
  country: text("country"),
  region: text("region"),
  isp: text("isp"),
  ipAddress: text("ip_address"),
  ruleId: varchar("rule_id"),
  ruleName: text("rule_name"),
  context: jsonb("context"),
  assignedTo: varchar("assigned_to"),
  detectedAt: timestamp("detected_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertRiskEventSchema = createInsertSchema(riskEvents).omit({ id: true, detectedAt: true, updatedAt: true });
export type RiskEvent = typeof riskEvents.$inferSelect;
export type InsertRiskEvent = z.infer<typeof insertRiskEventSchema>;

export const riskRules = pgTable("risk_rules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  category: text("category").notNull(),
  severity: text("severity").notNull().default("medium"),
  definition: jsonb("definition"), // { metric, operator, threshold, windowMinutes }
  action: text("action").notNull().default("notify"), // notify | throttle | suspend
  financialImpactPerEvent: decimal("financial_impact_per_event", { precision: 12, scale: 2 }).notNull().default("0"),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertRiskRuleSchema = createInsertSchema(riskRules).omit({ id: true, createdAt: true, updatedAt: true });
export type RiskRule = typeof riskRules.$inferSelect;
export type InsertRiskRule = z.infer<typeof insertRiskRuleSchema>;

export const riskWatchlistEntries = pgTable("risk_watchlist_entries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  type: text("type").notNull(), // subscriber | plan | ip | destination
  value: text("value").notNull(),
  label: text("label"),
  reason: text("reason"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertRiskWatchlistEntrySchema = createInsertSchema(riskWatchlistEntries).omit({ id: true, createdAt: true });
export type RiskWatchlistEntry = typeof riskWatchlistEntries.$inferSelect;
export type InsertRiskWatchlistEntry = z.infer<typeof insertRiskWatchlistEntrySchema>;

export const riskEventNotes = pgTable("risk_event_notes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  eventId: varchar("event_id").references(() => riskEvents.id, { onDelete: "cascade" }).notNull(),
  authorId: varchar("author_id"),
  authorName: text("author_name"),
  body: text("body").notNull(),
  action: text("action"), // optional action label like "suspended_subscriber"
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertRiskEventNoteSchema = createInsertSchema(riskEventNotes).omit({ id: true, createdAt: true });
export type RiskEventNote = typeof riskEventNotes.$inferSelect;
export type InsertRiskEventNote = z.infer<typeof insertRiskEventNoteSchema>;

// ==================== Media & Content Studio ====================

export const MEDIA_ASSET_TYPES = ["audio", "video", "presentation", "flashcards", "image"] as const;
export type MediaAssetType = (typeof MEDIA_ASSET_TYPES)[number];

export const MEDIA_ASSET_STATUSES = ["generating", "ready", "failed", "expired"] as const;
export type MediaAssetStatus = (typeof MEDIA_ASSET_STATUSES)[number];

export const mediaAssets = pgTable("media_assets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  title: text("title").notNull(),
  description: text("description"),
  prompt: text("prompt").notNull(),
  mediaType: text("media_type").notNull(), // "audio" | "video" (extensible)
  provider: text("provider").notNull(), // e.g. "gemini-flash-tts", "gemini-veo"
  storageKey: text("storage_key"), // path under uploads/media/{assetId}/...
  mimeType: text("mime_type"),
  thumbnailKey: text("thumbnail_key"),
  durationSeconds: integer("duration_seconds"),
  sizeBytes: integer("size_bytes"),
  status: text("status").notNull().default("generating"), // generating | ready | failed | expired
  errorMessage: text("error_message"),
  jobId: text("job_id"), // transient long-running job id (e.g. Veo operation name)
  generationParams: jsonb("generation_params"), // voice, language, aspect ratio, etc.
  isPublished: boolean("is_published").notNull().default(false),
  createdByUserId: varchar("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  publishedAt: timestamp("published_at"),
  expiresAt: timestamp("expires_at"),
});

export const insertMediaAssetSchema = createInsertSchema(mediaAssets).omit({
  id: true,
  createdAt: true,
  publishedAt: true,
});

export type InsertMediaAsset = z.infer<typeof insertMediaAssetSchema>;
export type MediaAsset = typeof mediaAssets.$inferSelect;

export const mediaBlobs = pgTable("media_blobs", {
  assetId: varchar("asset_id").notNull().references(() => mediaAssets.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // "file" | "thumbnail"
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  content: customType<{ data: Buffer; notNull: true; default: false }>({
    dataType() { return "bytea"; },
  })("content").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  pk: primaryKey({ columns: [table.assetId, table.kind] }),
}));

export type MediaBlob = typeof mediaBlobs.$inferSelect;

/** Private, revision-bound StandUps audio; no public media-assets projection. */
export const platformDigestAudio = pgTable("platform_digest_audio", {
  id: text("id").primaryKey(),
  digestId: text("digest_id").notNull(),
  revision: text("revision").notNull(),
  voiceId: text("voice_id").notNull(),
  voiceName: text("voice_name").notNull(),
  status: text("status").notNull(),
  chunks: jsonb("chunks").notNull(),
  nextChunk: integer("next_chunk").notNull().default(0),
  audio: customType<{ data: Buffer }>({ dataType() { return "bytea"; } })("audio").notNull().default(sql`''::bytea`),
  error: text("error"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => ({
  revisionVoice: unique("platform_digest_audio_digest_id_revision_voice_id_key").on(table.digestId, table.revision, table.voiceId),
}));

/** One ordered step inside a walkthrough scenario. */
export const walkthroughStepSchema = z.object({
  label: z.string().min(1).max(120),
  /** In-app route to navigate to, e.g. "/admin/service-templates". */
  path: z.string().min(1).max(300).regex(/^\//, "must start with /"),
  /** Caption shown next to this step's screenshot in KB articles. */
  caption: z.string().min(1).max(500),
  /** Minimum time spent on the page (ms), including interactions. */
  dwellMs: z.number().int().min(500).max(30_000).optional(),
  /** Wheel-scroll distance in px (negative scrolls up); done in small steps. */
  scroll: z.number().int().min(-4000).max(8000).optional(),
  /** CSS selectors to hover, first visible wins. */
  hoverSelectors: z.array(z.string().min(1).max(200)).max(8).optional(),
});
export const riskAlertConfigs = pgTable("risk_alert_configs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  category: text("category").notNull().unique(), // matches riskEvents.category, or '*' for catch-all
  enabled: boolean("enabled").notNull().default(true),
  minSeverity: text("min_severity").notNull().default("critical"), // low | medium | high | critical
  spikeCount: integer("spike_count").notNull().default(5), // count over window
  spikeWindowMinutes: integer("spike_window_minutes").notNull().default(15),
  financialThresholdUsd: decimal("financial_threshold_usd", { precision: 12, scale: 2 }).notNull().default("1000"),
  channels: text("channels").array().notNull().default(sql`ARRAY['inapp']::text[]`), // inapp | email | slack
  emailRecipients: text("email_recipients").array(),
  slackWebhookUrl: text("slack_webhook_url"),
  cooldownMinutes: integer("cooldown_minutes").notNull().default(30),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertRiskAlertConfigSchema = createInsertSchema(riskAlertConfigs).omit({ id: true, updatedAt: true });
export type RiskAlertConfig = typeof riskAlertConfigs.$inferSelect;
export type InsertRiskAlertConfig = z.infer<typeof insertRiskAlertConfigSchema>;

export const riskAlertDispatches = pgTable("risk_alert_dispatches", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  category: text("category").notNull(),
  trigger: text("trigger").notNull(), // critical_event | spike | financial_threshold
  severity: text("severity"),
  channel: text("channel").notNull(), // inapp | email | slack
  status: text("status").notNull().default("sent"), // sent | failed | skipped
  eventId: varchar("event_id"),
  message: text("message").notNull(),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertRiskAlertDispatchSchema = createInsertSchema(riskAlertDispatches).omit({ id: true, createdAt: true });
export type RiskAlertDispatch = typeof riskAlertDispatches.$inferSelect;
export type InsertRiskAlertDispatch = z.infer<typeof insertRiskAlertDispatchSchema>;

// ============================================================================
// Service Profiles (Task #131)
// ============================================================================
// A Service Profile is the OXIO-facing provisioning template attached to every
// Plan. Brands declare which Service Profiles they're allowed to offer
// (constrained by their Wholesale Contracts). When a subscriber's plan is
// changed but the Service Profile stays the same, OXIO reprovisioning is
// skipped — the SIM doesn't need a new profile push.
export const serviceProfiles = pgTable("service_profiles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  code: text("code").notNull().unique(), // stable machine code, e.g. "consumer_mobile_usa"
  name: text("name").notNull(),          // display name
  description: text("description"),
  country: text("country").notNull(),    // "USA" | "Mexico" | "Global"
  category: text("category").notNull().default("consumer"), // "consumer" | "data_only" | "m2m_iot" | "b2b_voice"
  enabledServices: jsonb("enabled_services").notNull().default(sql`'[]'::jsonb`),   // string[] of OXIO services
  optionalServices: jsonb("optional_services").notNull().default(sql`'[]'::jsonb`), // string[]
  connectivity: jsonb("connectivity").notNull().default(sql`'[]'::jsonb`),          // ["LTE","5G",...]
  simType: text("sim_type").notNull().default("eSIM"), // "SIM" | "eSIM" | "Both"
  isActive: boolean("is_active").default(true),
  isSystem: boolean("is_system").default(false),       // true for default seeded profiles
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertServiceProfileSchema = createInsertSchema(serviceProfiles)
  .omit({ id: true, createdAt: true, updatedAt: true })
  .extend({
    enabledServices: z.array(z.string()).default([]),
    optionalServices: z.array(z.string()).default([]),
    connectivity: z.array(z.string()).default([]),
  });
export type ServiceProfile = typeof serviceProfiles.$inferSelect;
export type InsertServiceProfile = z.infer<typeof insertServiceProfileSchema>;

// Brands declare which Service Profiles are allowed for their plans.
export const brandServiceProfiles = pgTable("brand_service_profiles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }).notNull(),
  serviceProfileId: varchar("service_profile_id").references(() => serviceProfiles.id, { onDelete: "cascade" }).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertBrandServiceProfileSchema = createInsertSchema(brandServiceProfiles).omit({ id: true, createdAt: true });
export type BrandServiceProfile = typeof brandServiceProfiles.$inferSelect;
export type InsertBrandServiceProfile = z.infer<typeof insertBrandServiceProfileSchema>;

// Wholesale Contracts list which Service Profiles the supplier permits the
// brand to use. The brand's allowed profiles must be a subset of the union of
// all profiles permitted by its contracts.
export const contractServiceProfiles = pgTable("contract_service_profiles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  contractId: varchar("contract_id").references(() => wholesaleContracts.id, { onDelete: "cascade" }).notNull(),
  serviceProfileId: varchar("service_profile_id").references(() => serviceProfiles.id, { onDelete: "cascade" }).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertContractServiceProfileSchema = createInsertSchema(contractServiceProfiles).omit({ id: true, createdAt: true });
export type ContractServiceProfile = typeof contractServiceProfiles.$inferSelect;
export type InsertContractServiceProfile = z.infer<typeof insertContractServiceProfileSchema>;

// ======================================
// Codex Index — internal pattern catalog (Task #170)
// ======================================
// Searchable catalog of every component, schema table, API route, MCP tool,
// integration, and env var the platform exposes. Regenerated nightly and on
// demand by the codex-indexer; the AI Assistant queries it via the
// codex_search tool so it answers "do we already have X?" before suggesting
// new code.
export const codexIndex = pgTable("codex_index", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  kind: text("kind").notNull(), // "component" | "schema" | "api" | "mcp" | "integration" | "env"
  name: text("name").notNull(),
  path: text("path").notNull(),
  payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
  generatedAt: timestamp("generated_at").defaultNow(),
});

export const insertCodexIndexSchema = createInsertSchema(codexIndex).omit({
  id: true,
  generatedAt: true,
});
export type CodexIndexEntry = typeof codexIndex.$inferSelect;
export type InsertCodexIndexEntry = z.infer<typeof insertCodexIndexSchema>;
export const CODEX_KINDS = ["component", "schema", "api", "mcp", "integration", "env"] as const;
export type CodexKind = (typeof CODEX_KINDS)[number];

// ============================================================================
// Decision Log (Task 171)
// Captures the human "why" behind curated high-impact admin actions: a
// required one-sentence ELI10 rationale and an optional completeness self-
// score (3 / 7 / 10 — Puddle / Lake / Ocean) plus the before/after diff.
// ============================================================================
export const decisionLog = pgTable("decision_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  actionKind: text("action_kind").notNull(),
  targetKind: text("target_kind").notNull(),
  targetId: text("target_id"),
  targetLabel: text("target_label"),
  actorUserId: varchar("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  rationale: text("rationale").notNull(),
  completenessScore: integer("completeness_score"),
  diff: jsonb("diff"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});
export const insertDecisionLogSchema = createInsertSchema(decisionLog).omit({ id: true, createdAt: true });
export type DecisionLogEntry = typeof decisionLog.$inferSelect;
export type InsertDecisionLog = z.infer<typeof insertDecisionLogSchema>;

// Body-level schema for the rationale that clients must include alongside
// the action's payload, e.g. `{ ...payload, decision: { rationale, completeness } }`.
export const decisionRationaleSchema = z.object({
  rationale: z.string().trim().min(8, "Add a one-sentence reason (at least 8 characters)").max(500, "Keep the rationale under 500 characters"),
  completeness: z.union([z.literal(3), z.literal(7), z.literal(10)]).optional(),
});
export type DecisionRationaleInput = z.infer<typeof decisionRationaleSchema>;

// ============================================================================
// Network Slices, APN/DNN Catalog, QoS Profiles & Bindings (Task #184)
// Catalog & bindings only — no core-network push (Matrixx/MTEL).
// Brand-scoped throughout. Existing free-text plans.network_slice column is
// preserved for backward compatibility; new plans.network_slice_id FK takes
// precedence when set.
// ============================================================================

// QoS Profiles — reusable bandwidth + latency + 5QI templates.
export const qosProfiles = pgTable("qos_profiles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  // 3GPP 5QI standard values: 1-9 (GBR/Non-GBR), 65-67, 69-70, 75, 79-80, 82-85
  fiveQi: integer("five_qi").notNull().default(9),
  // Allocation & Retention Priority (1 = highest, 15 = lowest)
  arp: integer("arp").default(8),
  // Guaranteed bit rates (kbps); null = non-GBR
  gbrUlKbps: integer("gbr_ul_kbps"),
  gbrDlKbps: integer("gbr_dl_kbps"),
  // Maximum bit rates (kbps)
  mbrUlKbps: integer("mbr_ul_kbps"),
  mbrDlKbps: integer("mbr_dl_kbps"),
  // Target latency (milliseconds)
  latencyMs: integer("latency_ms"),
  // Packet error loss rate (e.g. "10^-6")
  packetErrorRate: text("packet_error_rate"),
  status: text("status").notNull().default("active"), // "active" | "inactive"
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertQosProfileSchema = createInsertSchema(qosProfiles, {
  fiveQi: z.number().int().min(1).max(85),
  arp: z.number().int().min(1).max(15).optional().nullable(),
  gbrUlKbps: z.number().int().min(0).optional().nullable(),
  gbrDlKbps: z.number().int().min(0).optional().nullable(),
  mbrUlKbps: z.number().int().min(0).optional().nullable(),
  mbrDlKbps: z.number().int().min(0).optional().nullable(),
  latencyMs: z.number().int().min(0).optional().nullable(),
  status: z.enum(["active", "inactive"]).optional(),
}).omit({ id: true, createdAt: true, updatedAt: true });
export type QosProfile = typeof qosProfiles.$inferSelect;
export type InsertQosProfile = z.infer<typeof insertQosProfileSchema>;

// APN / DNN Catalog — defines named APN/DNN with auth, IP routing, etc.
export const apnCatalog = pgTable("apn_catalog", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }),
  // Name (DNN/APN string, e.g. "internet", "corp.acme")
  apnName: text("apn_name").notNull(),
  displayName: text("display_name"),
  description: text("description"),
  // PDP / PDU session type: IPv4 | IPv6 | IPv4v6 | NonIP | Ethernet
  pdpType: text("pdp_type").notNull().default("IPv4v6"),
  // Authentication: none | PAP | CHAP
  authType: text("auth_type").default("none"),
  username: text("username"),
  // Note: secrets live in environment-secrets, not in DB. This is a label only.
  passwordRef: text("password_ref"),
  // Routing — JSON containing route tables, NAT, firewall hints (catalog only).
  routingPolicy: jsonb("routing_policy").default(sql`'{}'::jsonb`),
  // True when APN is private/enterprise (vs. public internet)
  isPrivate: boolean("is_private").notNull().default(false),
  // MTU in bytes (optional override)
  mtu: integer("mtu"),
  status: text("status").notNull().default("active"), // "active" | "inactive"
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertApnCatalogSchema = createInsertSchema(apnCatalog, {
  apnName: z.string().min(1).max(100),
  pdpType: z.enum(["IPv4", "IPv6", "IPv4v6", "NonIP", "Ethernet"]).optional(),
  authType: z.enum(["none", "PAP", "CHAP"]).optional().nullable(),
  mtu: z.number().int().min(576).max(9000).optional().nullable(),
  status: z.enum(["active", "inactive"]).optional(),
}).omit({ id: true, createdAt: true, updatedAt: true });
export type ApnCatalogEntry = typeof apnCatalog.$inferSelect;
export type InsertApnCatalogEntry = z.infer<typeof insertApnCatalogSchema>;

// Network Slices — S-NSSAI catalog (SST + optional SD).
export const networkSlices = pgTable("network_slices", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }),
  // Human-friendly slug used by URLs and as a dropdown value
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  // Slice/Service Type — 8-bit (0-255). Standard values:
  //   1 = eMBB, 2 = URLLC, 3 = mMTC (massive MTC), 4 = V2X
  sst: integer("sst").notNull(),
  // Slice Differentiator — 24-bit hex string (6 chars) or null for "default"
  sd: text("sd"),
  // Service category label (mostly for UI grouping)
  category: text("category").notNull().default("eMBB"),
  // Optional default QoS profile applied when no per-binding override exists
  defaultQosProfileId: varchar("default_qos_profile_id").references(() => qosProfiles.id, { onDelete: "set null" }),
  // SLA targets (catalog reference values used by the WNOC monitor card)
  slaLatencyMs: integer("sla_latency_ms"),
  slaJitterMs: integer("sla_jitter_ms"),
  slaPacketLossPct: decimal("sla_packet_loss_pct", { precision: 5, scale: 3 }),
  slaUptimePct: decimal("sla_uptime_pct", { precision: 5, scale: 3 }),
  status: text("status").notNull().default("active"), // "active" | "inactive"
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertNetworkSliceSchema = createInsertSchema(networkSlices, {
  slug: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/, "Slug must be lowercase alphanumeric, dashes or underscores"),
  sst: z.number().int().min(0).max(255),
  sd: z.string().regex(/^[0-9a-fA-F]{6}$/, "SD must be a 6-character hex string").optional().nullable(),
  category: z.enum(["eMBB", "URLLC", "mMTC", "V2X", "custom"]).optional(),
  status: z.enum(["active", "inactive"]).optional(),
}).omit({ id: true, createdAt: true, updatedAt: true });
export type NetworkSlice = typeof networkSlices.$inferSelect;
export type InsertNetworkSlice = z.infer<typeof insertNetworkSliceSchema>;

// Slice ↔ APN bindings (a slice can carry multiple APNs/DNNs)
export const sliceApnBindings = pgTable("slice_apn_bindings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sliceId: varchar("slice_id").references(() => networkSlices.id, { onDelete: "cascade" }).notNull(),
  apnId: varchar("apn_id").references(() => apnCatalog.id, { onDelete: "cascade" }).notNull(),
  // Optional QoS override per binding (falls back to slice default)
  qosProfileId: varchar("qos_profile_id").references(() => qosProfiles.id, { onDelete: "set null" }),
  isDefaultApn: boolean("is_default_apn").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertSliceApnBindingSchema = createInsertSchema(sliceApnBindings).omit({ id: true, createdAt: true });
export type SliceApnBinding = typeof sliceApnBindings.$inferSelect;
export type InsertSliceApnBinding = z.infer<typeof insertSliceApnBindingSchema>;

// Slice ↔ Group bindings — restricts plans on a slice to assigned groups.
// When a slice has at least one group binding, only users in those groups
// may be subscribed to plans referencing that slice.
export const sliceGroupBindings = pgTable("slice_group_bindings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sliceId: varchar("slice_id").references(() => networkSlices.id, { onDelete: "cascade" }).notNull(),
  groupId: varchar("group_id").references(() => groups.id, { onDelete: "cascade" }).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertSliceGroupBindingSchema = createInsertSchema(sliceGroupBindings).omit({ id: true, createdAt: true });
export type SliceGroupBinding = typeof sliceGroupBindings.$inferSelect;
export type InsertSliceGroupBinding = z.infer<typeof insertSliceGroupBindingSchema>;

// ======================================
// CDR Explorer & Revenue Assurance (Task 183)
// ======================================
// Normalized Call Detail Records covering voice/sms/data sessions.
// Source channels include matrixx (charging), mcp (intelligence stream),
// and manual upload. occurredAt is the start of the session (UTC).
export const cdrs = pgTable("cdrs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  externalId: text("external_id"), // upstream record id (matrixx CDR id, etc.)
  sourceChannel: text("source_channel").notNull().default("matrixx"), // matrixx | mcp | manual
  cdrType: text("cdr_type").notNull(), // voice | sms | data
  direction: text("direction"), // mo | mt
  occurredAt: timestamp("occurred_at").notNull(),
  endedAt: timestamp("ended_at"),
  durationSeconds: integer("duration_seconds"),
  bytesUp: decimal("bytes_up", { precision: 20, scale: 0 }),
  bytesDown: decimal("bytes_down", { precision: 20, scale: 0 }),
  msisdn: text("msisdn"),
  imsi: text("imsi"),
  iccid: text("iccid"),
  imei: text("imei"),
  bPartyMsisdn: text("b_party_msisdn"),
  countryCode: text("country_code"),
  mccMnc: text("mcc_mnc"),
  ratType: text("rat_type"), // 4G | 5G | LTE | NR | WIFI
  apn: text("apn"),
  serviceProfileId: varchar("service_profile_id"),
  brandId: varchar("brand_id"),
  userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "set null" }),
  ratedAmount: decimal("rated_amount", { precision: 12, scale: 4 }),
  invoicedAmount: decimal("invoiced_amount", { precision: 12, scale: 4 }),
  invoiceId: integer("invoice_id"),
  currency: text("currency").default("USD"),
  status: text("status").notNull().default("rated"), // rated | unrated | suspect | failed
  rawPayload: jsonb("raw_payload"),
  ingestedAt: timestamp("ingested_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCdrSchema = createInsertSchema(cdrs).omit({
  id: true,
  ingestedAt: true,
  createdAt: true,
});
export type Cdr = typeof cdrs.$inferSelect;
export type InsertCdr = z.infer<typeof insertCdrSchema>;

// Revenue assurance findings produced by the nightly leakage detector and
// reconciliation jobs. Deduped by fingerprint (sha256(type+key) sliced).
export const revenueAssuranceFindings = pgTable("revenue_assurance_findings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  fingerprint: text("fingerprint").notNull().unique(),
  findingType: text("finding_type").notNull(), // unrated_cdrs | unbilled_usage | duplicate_charge | rate_mismatch | orphan_session | suspense_overflow
  severity: text("severity").notNull().default("medium"), // critical | high | medium | low
  status: text("status").notNull().default("open"), // open | investigating | resolved | dismissed
  title: text("title").notNull(),
  description: text("description"),
  brandId: varchar("brand_id"),
  serviceProfileId: varchar("service_profile_id"),
  msisdn: text("msisdn"),
  cdrCount: integer("cdr_count").default(0),
  amountAtRisk: decimal("amount_at_risk", { precision: 14, scale: 4 }).default("0"),
  currency: text("currency").default("USD"),
  windowStart: timestamp("window_start"),
  windowEnd: timestamp("window_end"),
  detectedAt: timestamp("detected_at").defaultNow(),
  firstSeenAt: timestamp("first_seen_at").defaultNow(),
  lastSeenAt: timestamp("last_seen_at").defaultNow(),
  recurrenceCount: integer("recurrence_count").notNull().default(1),
  assignedTo: varchar("assigned_to").references(() => users.id, { onDelete: "set null" }),
  resolvedBy: varchar("resolved_by").references(() => users.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at"),
  resolutionNotes: text("resolution_notes"),
  evidence: jsonb("evidence"), // sample CDR ids, computed metrics
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertRevenueAssuranceFindingSchema = createInsertSchema(revenueAssuranceFindings).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type RevenueAssuranceFinding = typeof revenueAssuranceFindings.$inferSelect;
export type InsertRevenueAssuranceFinding = z.infer<typeof insertRevenueAssuranceFindingSchema>;

// Comments / activity log on a finding (assign / comment / resolve workflow)
export const revenueAssuranceFindingComments = pgTable("revenue_assurance_finding_comments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  findingId: varchar("finding_id").notNull().references(() => revenueAssuranceFindings.id, { onDelete: "cascade" }),
  authorId: varchar("author_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull().default("comment"), // comment | assign | status_change | resolve | reopen
  body: text("body"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertRevenueAssuranceFindingCommentSchema = createInsertSchema(revenueAssuranceFindingComments).omit({
  id: true,
  createdAt: true,
});
export type RevenueAssuranceFindingComment = typeof revenueAssuranceFindingComments.$inferSelect;
export type InsertRevenueAssuranceFindingComment = z.infer<typeof insertRevenueAssuranceFindingCommentSchema>;

// ============================================================================
// Market Research News Portal (Task #210)
// ----------------------------------------------------------------------------
// Admin-only news-portal style section that curates short article-style
// research items across telecom topics (Wireless Plans, Devices, Accessories,
// Terrestrial Connectivity, Satellite, Telecom Industry overview, AI). Each
// article carries per-market US/Mexico relevance scores (0-5) so admins can
// gauge regional applicability at a glance. Articles can be created manually
// or AI-drafted; AI-drafted items land as `draft` for admin review before
// publish. A daily auto-curation job tops up new drafts.
// ============================================================================
export const MARKET_RESEARCH_CATEGORIES = [
  "wireless_plans",
  "devices",
  "accessories",
  "terrestrial",
  "satellite",
  "telecom_overview",
  "ai",
] as const;
export type MarketResearchCategory = (typeof MARKET_RESEARCH_CATEGORIES)[number];

export const MARKET_RESEARCH_STATUSES = ["draft", "published"] as const;
export type MarketResearchStatus = (typeof MARKET_RESEARCH_STATUSES)[number];

export const marketResearchArticles = pgTable("market_research_articles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  title: text("title").notNull(),
  slug: text("slug").notNull().unique(),
  snippet: text("snippet").notNull(),
  body: text("body").notNull(),
  coverImageUrl: text("cover_image_url"),
  sourceUrl: text("source_url"),
  sourceName: text("source_name"),
  category: text("category").notNull(), // MarketResearchCategory
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
  usRelevance: integer("us_relevance").notNull().default(0), // 0-5
  mxRelevance: integer("mx_relevance").notNull().default(0), // 0-5
  status: text("status").notNull().default("draft"), // MarketResearchStatus
  generatedByAi: boolean("generated_by_ai").notNull().default(false),
  publishedAt: timestamp("published_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertMarketResearchArticleSchema = createInsertSchema(marketResearchArticles, {
  title: (s) => s.min(1).max(300),
  slug: (s) => s.min(1).max(300).regex(/^[a-z0-9-]+$/),
  snippet: (s) => s.min(1).max(600),
  body: (s) => s.min(1),
  category: z.enum(MARKET_RESEARCH_CATEGORIES),
  status: z.enum(MARKET_RESEARCH_STATUSES).optional(),
  tags: z.array(z.string()).optional(),
  usRelevance: z.number().int().min(0).max(5).optional(),
  mxRelevance: z.number().int().min(0).max(5).optional(),
  coverImageUrl: z.string().url().optional().nullable(),
  sourceUrl: z.string().url().optional().nullable(),
  sourceName: z.string().max(200).optional().nullable(),
}).omit({
  id: true,
  createdAt: true,
  publishedAt: true,
  generatedByAi: true,
});

export type InsertMarketResearchArticle = z.infer<typeof insertMarketResearchArticleSchema>;
export type MarketResearchArticle = typeof marketResearchArticles.$inferSelect;

// ======================================
// CSAT / NPS Responses (Task #211 — Business KPIs)
// ======================================
// Customer satisfaction (CSAT) and Net Promoter Score (NPS) responses keyed
// per brand. These feed the Activity Dashboard's Business KPIs section so
// admins can see sentiment alongside MRR / churn / ARPU. The full survey
// experience is out of scope; for now we expose minimal admin ingestion
// endpoints that staff can use to record sample data.
export const csatResponses = pgTable("csat_responses", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }),
  // 1..5 (CSAT scale). Stored as integer; the UI scales to 0-100 if needed.
  score: integer("score").notNull(),
  comment: text("comment"),
  respondentId: varchar("respondent_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCsatResponseSchema = createInsertSchema(csatResponses)
  .omit({ id: true, createdAt: true })
  .extend({
    score: z.number().int().min(1).max(5),
    comment: z.string().max(2000).nullable().optional(),
    respondentId: z.string().nullable().optional(),
    brandId: z.string().nullable().optional(),
  });
export type InsertCsatResponse = z.infer<typeof insertCsatResponseSchema>;
export type CsatResponse = typeof csatResponses.$inferSelect;

export const npsResponses = pgTable("nps_responses", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }),
  // 0..10 standard NPS scale. 0-6 detractor, 7-8 passive, 9-10 promoter.
  score: integer("score").notNull(),
  comment: text("comment"),
  respondentId: varchar("respondent_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertNpsResponseSchema = createInsertSchema(npsResponses)
  .omit({ id: true, createdAt: true })
  .extend({
    score: z.number().int().min(0).max(10),
    comment: z.string().max(2000).nullable().optional(),
    respondentId: z.string().nullable().optional(),
    brandId: z.string().nullable().optional(),
  });
export type InsertNpsResponse = z.infer<typeof insertNpsResponseSchema>;
export type NpsResponse = typeof npsResponses.$inferSelect;

// ======================================
// Home Internet (Broadband) — Task #230
//
// Broadband is a separate value-added service alongside wireless. The
// `serviceType` discriminator on `plans` and `user_subscriptions` defaults
// to "wireless" so existing rows are unchanged. New tables capture
// availability checks, install timeline, the home gateway device, and its
// configuration. Provisioning is stubbed (see server/services/broadband-
// provider.ts) so a real fiber/cable vendor can be slotted in later.
// ======================================

// Service type enum used by both plans and user_subscriptions.
export const SERVICE_TYPES = ["wireless", "broadband"] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

// NOTE: The actual Postgres columns `plans.service_type` and
// `user_subscriptions.service_type` are added at boot via
// runStartupMigrations() in server/index.ts so that this schema change
// does not require a manual `npm run db:push`.

export const broadbandAvailabilityChecks = pgTable("broadband_availability_checks", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  addressId: integer("address_id").references(() => userAddresses.id, { onDelete: "cascade" }),
  status: text("status").notNull(), // "available" | "not_available" | "pending"
  maxDownMbps: integer("max_down_mbps"),
  maxUpMbps: integer("max_up_mbps"),
  providerRef: text("provider_ref"),
  checkedAt: timestamp("checked_at").defaultNow(),
});

export const insertBroadbandAvailabilityCheckSchema = createInsertSchema(broadbandAvailabilityChecks).omit({
  id: true,
  checkedAt: true,
});
export type BroadbandAvailabilityCheck = typeof broadbandAvailabilityChecks.$inferSelect;
export type InsertBroadbandAvailabilityCheck = z.infer<typeof insertBroadbandAvailabilityCheckSchema>;

export const BROADBAND_INSTALL_STATUSES = [
  "pending",
  "scheduled",
  "shipped",
  "installed",
  "active",
] as const;
export type BroadbandInstallStatus = (typeof BROADBAND_INSTALL_STATUSES)[number];

export const broadbandSubscriptions = pgTable("broadband_subscriptions", {
  id: serial("id").primaryKey(),
  subscriptionId: integer("subscription_id")
    .references(() => userSubscriptions.id, { onDelete: "cascade" })
    .notNull()
    .unique(),
  addressId: integer("address_id").references(() => userAddresses.id, { onDelete: "set null" }),
  contractTermMonths: integer("contract_term_months").notNull().default(0), // 0 = month-to-month
  contractStartDate: timestamp("contract_start_date").defaultNow(),
  installStatus: text("install_status").notNull().default("pending"),
  installScheduledAt: timestamp("install_scheduled_at"),
  installCompletedAt: timestamp("install_completed_at"),
  installationNotes: text("installation_notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBroadbandSubscriptionSchema = createInsertSchema(broadbandSubscriptions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type BroadbandSubscription = typeof broadbandSubscriptions.$inferSelect;
export type InsertBroadbandSubscription = z.infer<typeof insertBroadbandSubscriptionSchema>;

export const broadbandDevices = pgTable("broadband_devices", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  subscriptionId: integer("subscription_id")
    .references(() => broadbandSubscriptions.id, { onDelete: "cascade" })
    .notNull(),
  model: text("model").notNull().default("OXIO Home Gateway G1"),
  macAddress: text("mac_address"),
  serialNumber: text("serial_number"),
  status: text("status").notNull().default("offline"), // online|offline|low_power
  lowPowerMode: boolean("low_power_mode").default(false),
  firmwareVersion: text("firmware_version"),
  lastSeenAt: timestamp("last_seen_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBroadbandDeviceSchema = createInsertSchema(broadbandDevices).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type BroadbandDevice = typeof broadbandDevices.$inferSelect;
export type InsertBroadbandDevice = z.infer<typeof insertBroadbandDeviceSchema>;

export const broadbandDeviceConfigs = pgTable("broadband_device_configs", {
  id: serial("id").primaryKey(),
  deviceId: varchar("device_id")
    .references(() => broadbandDevices.id, { onDelete: "cascade" })
    .notNull()
    .unique(),
  ssid: text("ssid").notNull().default("OXIO-Home"),
  encryptedWifiPassword: text("encrypted_wifi_password"),
  guestNetworkEnabled: boolean("guest_network_enabled").default(false),
  parentalControls: jsonb("parental_controls"),
  qosProfile: text("qos_profile").default("balanced"), // "balanced" | "gaming" | "streaming" | "work"
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBroadbandDeviceConfigSchema = createInsertSchema(broadbandDeviceConfigs).omit({
  id: true,
  updatedAt: true,
});
export const updateBroadbandDeviceConfigSchema = z.object({
  ssid: z.string().min(1).max(32).optional(),
  wifiPassword: z.string().min(8).max(64).optional(),
  guestNetworkEnabled: z.boolean().optional(),
  parentalControls: z.any().optional(),
  qosProfile: z.enum(["balanced", "gaming", "streaming", "work"]).optional(),
});
export type BroadbandDeviceConfig = typeof broadbandDeviceConfigs.$inferSelect;
export type InsertBroadbandDeviceConfig = z.infer<typeof insertBroadbandDeviceConfigSchema>;

// Subscribe payload validated by the API.
export const broadbandSubscribePayloadSchema = z.object({
  planId: z.string(),
  addressId: z.number().int().positive(),
  contractTermMonths: z.number().int().min(0).max(36).default(0),
});

// ======================================
// Home Internet (Broadband) Coverage — Task #231
//
// Admins upload a list of postal-code/city tuples that have served
// broadband. The provider's availability lookup consults this table
// first; only when no matching row exists does it fall back to the
// deterministic stub (so demos still answer "Available" for new
// addresses without manual setup). Each row carries a max down/up
// speed cap so different neighborhoods can advertise different speeds.
// ======================================

export const broadbandCoverageAreas = pgTable("broadband_coverage_areas", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  country: varchar("country", { length: 4 }).notNull().default("US"),
  postalCode: text("postal_code").notNull(),
  city: text("city"),
  region: text("region"),
  maxDownMbps: integer("max_down_mbps").notNull().default(1000),
  maxUpMbps: integer("max_up_mbps").notNull().default(1000),
  isActive: boolean("is_active").notNull().default(true),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBroadbandCoverageAreaSchema = createInsertSchema(
  broadbandCoverageAreas,
).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type BroadbandCoverageArea = typeof broadbandCoverageAreas.$inferSelect;

// ======================================
// Agent Action Events
// Tracks every BVNO agent action so the Network Dashboard can surface
// per-action KPIs. The catalog of supported actions lives in
// `shared/agent-actions.ts` and `docs/agent-actions-catalog.md`.
// ======================================

export const agentActionEvents = pgTable("agent_action_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  actionId: text("action_id").notNull(),
  category: text("category").notNull(),
  actorUserId: varchar("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  targetUserId: varchar("target_user_id").references(() => users.id, { onDelete: "set null" }),
  brandId: varchar("brand_id"),
  status: text("status").notNull().default("succeeded"), // "succeeded" | "failed"
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertAgentActionEventSchema = createInsertSchema(agentActionEvents).omit({
  id: true,
  createdAt: true,
});
export type AgentActionEvent = typeof agentActionEvents.$inferSelect;
export type InsertAgentActionEvent = z.infer<typeof insertAgentActionEventSchema>;
export type InsertBroadbandCoverageArea = z.infer<typeof insertBroadbandCoverageAreaSchema>;

// ============================================================
// Task #300 — Admin RFI/RFQ Workspace
// ============================================================
export const TENDER_STATUSES = ["draft", "in_review", "approved", "rejected", "submitted"] as const;
export type TenderStatus = (typeof TENDER_STATUSES)[number];

export const TENDER_QUESTION_STATUSES = ["draft", "needs_review", "approved"] as const;
export type TenderQuestionStatus = (typeof TENDER_QUESTION_STATUSES)[number];

export const TENDER_ARTIFACT_KINDS = ["answer_doc", "chart", "slide_deck", "demo_script", "walkthrough"] as const;
export type TenderArtifactKind = (typeof TENDER_ARTIFACT_KINDS)[number];

export const TENDER_AUDIT_EVENTS = [
  "tender_created", "tender_updated", "document_uploaded", "document_deleted",
  "questions_extracted", "extraction_failed",
  "answer_generated", "answer_edited", "answer_status_changed",
  "artifact_generated", "artifact_deleted",
  "chat_message", "status_changed", "exported", "submitted",
] as const;
export type TenderAuditEvent = (typeof TENDER_AUDIT_EVENTS)[number];

export const TENDER_TONES = ["executive", "technical", "consultative", "compliance", "persuasive", "concise"] as const;
export type TenderTone = (typeof TENDER_TONES)[number];

export const TENDER_OPTIMIZATION_OBJECTIVES = ["compliance", "differentiation", "brevity", "technical_depth", "persuasion", "speed"] as const;
export type TenderOptimizationObjective = (typeof TENDER_OPTIMIZATION_OBJECTIVES)[number];

export const TENDER_LINK_KINDS = ["business_case", "opportunity", "brand", "market_research"] as const;
export type TenderLinkKind = (typeof TENDER_LINK_KINDS)[number];

export const tenders = pgTable("tenders", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  title: text("title").notNull(),
  customer: text("customer").notNull(),
  dueDate: timestamp("due_date"),
  status: text("status").notNull().default("draft"),
  description: text("description"),
  // Tenant/org scope. NULL = platform-internal tender (no partner org).
  // Every cross-tender read (priors, chat context, reuse, history search)
  // must filter to tenders that share this organizationId — see
  // server/routes-tenders.ts loadScopedTender + sameOrgClause.
  organizationId: varchar("organization_id"),
  ownerUserId: varchar("owner_user_id").references(() => users.id, { onDelete: "set null" }),
  createdByUserId: varchar("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  extractionStatus: text("extraction_status").notNull().default("pending"), // pending|running|done|failed
  extractionError: text("extraction_error"),
  submittedAt: timestamp("submitted_at"),
  outcome: text("outcome"), // won|lost|no_decision (manual)
  // Task #304: per-tender strategic context that the RFI/RFQ skill
  // expects (the "Minimum Context Set"). All optional; missing context
  // simply falls through to the customer/tenant defaults in
  // tender_customer_defaults.
  strategicGoal: text("strategic_goal"),
  dealSize: text("deal_size"),
  buyerPersona: text("buyer_persona"),
  competitors: text("competitors").array(),
  differentiators: text("differentiators").array(),
  constraints: text("constraints").array(),
  tone: text("tone"),
  optimizationObjective: text("optimization_objective"),
  successCriteria: text("success_criteria"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertTenderSchema = createInsertSchema(tenders).omit({
  id: true, createdAt: true, updatedAt: true, submittedAt: true, extractionStatus: true, extractionError: true,
}).extend({
  title: z.string().min(2).max(300),
  customer: z.string().min(1).max(200),
  dueDate: z.coerce.date().optional().nullable(),
  status: z.enum(TENDER_STATUSES).optional(),
});
export type Tender = typeof tenders.$inferSelect;
export type InsertTender = z.infer<typeof insertTenderSchema>;

export const tenderDocuments = pgTable("tender_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenderId: varchar("tender_id").notNull().references(() => tenders.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  originalName: text("original_name").notNull(),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  storageKey: text("storage_key").notNull(),
  uploadedByUserId: varchar("uploaded_by_user_id").references(() => users.id, { onDelete: "set null" }),
  extractedText: text("extracted_text"),
  createdAt: timestamp("created_at").defaultNow(),
});
export type TenderDocument = typeof tenderDocuments.$inferSelect;

export const tenderDocumentBlobs = pgTable("tender_document_blobs", {
  documentId: varchar("document_id").primaryKey().references(() => tenderDocuments.id, { onDelete: "cascade" }),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  content: customType<{ data: Buffer; notNull: true; default: false }>({
    dataType() { return "bytea"; },
  })("content").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const tenderQuestions = pgTable("tender_questions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenderId: varchar("tender_id").notNull().references(() => tenders.id, { onDelete: "cascade" }),
  documentId: varchar("document_id").references(() => tenderDocuments.id, { onDelete: "set null" }),
  position: integer("position").notNull().default(0),
  section: text("section"),
  question: text("question").notNull(),
  answer: text("answer"),
  citations: jsonb("citations"), // array of {source, snippet}
  // Task #342: the original answer extracted from the uploaded tender document,
  // preserved separately from the working `answer` so it is shown first by
  // default and can be reverted to at any time. Immutable once captured by
  // ingestion (only refreshed by re-ingestion of the source document).
  sourceAnswer: text("source_answer"),
  sourceCitations: jsonb("source_citations"), // citations that came with the source answer, if any
  status: text("status").notNull().default("draft"),
  ownerUserId: varchar("owner_user_id").references(() => users.id, { onDelete: "set null" }),
  model: text("model"),
  promptHash: text("prompt_hash"),
  // Task #309: per-question manual category override. When set, wins over the
  // deterministic mapper in shared/rfi-rfq-categories.ts. Stored as a canonical
  // slug or `custom:<slugified>` token.
  categoryOverride: text("category_override"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertTenderQuestionSchema = createInsertSchema(tenderQuestions).omit({
  id: true, createdAt: true, updatedAt: true,
});
export type TenderQuestion = typeof tenderQuestions.$inferSelect;
export type InsertTenderQuestion = z.infer<typeof insertTenderQuestionSchema>;

export const tenderAnswerVersions = pgTable("tender_answer_versions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  questionId: varchar("question_id").notNull().references(() => tenderQuestions.id, { onDelete: "cascade" }),
  answer: text("answer").notNull(),
  citations: jsonb("citations"),
  source: text("source").notNull().default("ai"), // ai|edit|reused
  model: text("model"),
  promptHash: text("prompt_hash"),
  authorUserId: varchar("author_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});
export type TenderAnswerVersion = typeof tenderAnswerVersions.$inferSelect;

export const tenderArtifacts = pgTable("tender_artifacts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenderId: varchar("tender_id").notNull().references(() => tenders.id, { onDelete: "cascade" }),
  questionId: varchar("question_id").references(() => tenderQuestions.id, { onDelete: "set null" }),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  content: jsonb("content").notNull(), // text/JSON spec depending on kind
  model: text("model"),
  promptHash: text("prompt_hash"),
  createdByUserId: varchar("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});
export type TenderArtifact = typeof tenderArtifacts.$inferSelect;

export const tenderChatMessages = pgTable("tender_chat_messages", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenderId: varchar("tender_id").notNull().references(() => tenders.id, { onDelete: "cascade" }),
  role: text("role").notNull(), // user|assistant
  content: text("content").notNull(),
  citations: jsonb("citations"),
  model: text("model"),
  authorUserId: varchar("author_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});
export type TenderChatMessage = typeof tenderChatMessages.$inferSelect;

export const tenderApprovals = pgTable("tender_approvals", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenderId: varchar("tender_id").notNull().references(() => tenders.id, { onDelete: "cascade" }),
  fromStatus: text("from_status").notNull(),
  toStatus: text("to_status").notNull(),
  decision: text("decision"), // approve|reject|submit|reset
  notes: text("notes"),
  actorUserId: varchar("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});
export type TenderApproval = typeof tenderApprovals.$inferSelect;

export const tenderAuditLog = pgTable("tender_audit_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenderId: varchar("tender_id").notNull().references(() => tenders.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  message: text("message"),
  actorUserId: varchar("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  payload: jsonb("payload"),
  createdAt: timestamp("created_at").defaultNow(),
});
export type TenderAuditLogEntry = typeof tenderAuditLog.$inferSelect;

// Task #304: associations between a tender and other workspace entities
// (business cases, opportunities, brands, market-research notes). Used by
// the AI prompts to inject [BC] / [OPP] etc. context blocks.
export const tenderLinks = pgTable("tender_links", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenderId: varchar("tender_id").notNull().references(() => tenders.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // business_case|opportunity|brand|market_research
  refId: varchar("ref_id").notNull(),
  label: text("label"),
  summary: text("summary"),
  createdByUserId: varchar("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});
export type TenderLink = typeof tenderLinks.$inferSelect;

// Task #304: post-tender win/loss survey, one row per tender. Owner-only
// write; the answers feed the doctrine §10 "metadata around prior winning
// responses" loop.
export const tenderSurveys = pgTable("tender_surveys", {
  tenderId: varchar("tender_id").primaryKey().references(() => tenders.id, { onDelete: "cascade" }),
  outcome: text("outcome"), // won|lost|no_decision
  winLossReason: text("win_loss_reason"),
  whatWorked: text("what_worked"),
  whatDidnt: text("what_didnt"),
  evaluatorFeedback: text("evaluator_feedback"),
  lessonsLearned: text("lessons_learned"),
  scoreReceived: text("score_received"),
  dealSizeReported: text("deal_size_reported"),
  lostToCompetitor: text("lost_to_competitor"),
  attachments: jsonb("attachments").$type<Array<{ name: string; url: string; mimeType?: string; sizeBytes?: number }>>().default(sql`'[]'::jsonb`),
  completedByUserId: varchar("completed_by_user_id").references(() => users.id, { onDelete: "set null" }),
  completedAt: timestamp("completed_at"),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export type TenderSurvey = typeof tenderSurveys.$inferSelect;

// Task #304: per-customer (within an org) default tone, optimization
// objective, and positioning. Used to pre-fill a new tender's context so
// the team doesn't have to re-enter the same values for every RFI from
// the same buyer.
export const tenderCustomerDefaults = pgTable("tender_customer_defaults", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id"),
  customer: text("customer").notNull(),
  tone: text("tone"),
  optimizationObjective: text("optimization_objective"),
  differentiators: text("differentiators").array(),
  preferredNarrative: text("preferred_narrative"),
  updatedByUserId: varchar("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export type TenderCustomerDefaults = typeof tenderCustomerDefaults.$inferSelect;

// Task #325: per-tender knowledge-source selection for RFI/RFQ answer
// generation. The default set = every document currently marked
// "Active (Feeding AI)" on the CMS Docs panel (activeKnowledgeDocs). We do
// NOT pre-materialise rows for those defaults: an active doc is implicitly
// included unless a row exists with kind='active_doc' + included=false.
// Added rows capture extra attached_assets documents (kind='asset_doc') and
// free-form external URLs (kind='url') specific to the tender.
export const TENDER_KNOWLEDGE_SOURCE_KINDS = ["active_doc", "asset_doc", "url"] as const;
export type TenderKnowledgeSourceKind = (typeof TENDER_KNOWLEDGE_SOURCE_KINDS)[number];

export const tenderKnowledgeSources = pgTable("tender_knowledge_sources", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenderId: varchar("tender_id").notNull().references(() => tenders.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // active_doc | asset_doc | url
  ref: text("ref").notNull(), // filename for docs, URL for links
  label: text("label"),
  included: boolean("included").notNull().default(true),
  createdByUserId: varchar("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export type TenderKnowledgeSource = typeof tenderKnowledgeSources.$inferSelect;

// ===========================================================================
// Partner Billing (Task #442) — wholesale B2B billing data model (Phase 1).
//
// Distinct from the per-subscriber (B2C) billing surface. Partner Billing
// operates one level up: per Brand/Organization, monthly, contract-driven,
// dual-approved, immutable once committed. All monetary amounts are stored
// as integer cents (no floats); spec/metric/snapshot payloads are jsonb.
// ===========================================================================

// Billing role assignments drive the dual-approval separation (finance vs
// revenue assurance must be distinct approvers). Existing platform roles
// (owner/admin/agent/partner/user/curp) are unchanged; this is an additive
// capability layer managed by admins/owners.
export const BILLING_ROLES = ["ops_admin", "finance", "rev_assurance", "engineering"] as const;
export type BillingRole = (typeof BILLING_ROLES)[number];

export const billingRoleAssignments = pgTable("billing_role_assignments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  billingRole: text("billing_role").notNull(), // ops_admin | finance | rev_assurance | engineering
  assignedByUserId: varchar("assigned_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBillingRoleAssignmentSchema = createInsertSchema(billingRoleAssignments, {
  billingRole: z.enum(BILLING_ROLES),
}).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertBillingRoleAssignment = z.infer<typeof insertBillingRoleAssignmentSchema>;
export type BillingRoleAssignment = typeof billingRoleAssignments.$inferSelect;

// Billing model registry (M01–M11 + custom). Seeded on startup; editable in
// later phases. `handlerRef` points at the engine handler that computes this
// model (null in Phase 1 until the engine ships).
export const BILLING_MODEL_CATEGORIES = [
  "recurring",
  "one_time",
  "usage",
  "commitment",
  "professional_services",
  "composite",
] as const;

export const billingModels = pgTable("billing_models", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  code: text("code").notNull().unique(), // "M01".."M11" or "custom-*"
  name: text("name").notNull(),
  category: text("category").notNull(), // see BILLING_MODEL_CATEGORIES
  description: text("description"),
  requiredInputs: jsonb("required_inputs").notNull().default(sql`'[]'::jsonb`), // string[]
  prorationStrategy: text("proration_strategy").notNull().default("none"), // none | daily | monthly
  overageBehavior: text("overage_behavior").notNull().default("none"), // none | tiered | flat_rate | block
  validationRules: jsonb("validation_rules").notNull().default(sql`'{}'::jsonb`),
  handlerRef: text("handler_ref"), // engine handler key, null until Phase 2
  version: integer("version").notNull().default(1),
  status: text("status").notNull().default("active"), // active | deprecated
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBillingModelSchema = createInsertSchema(billingModels).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertBillingModel = z.infer<typeof insertBillingModelSchema>;
export type BillingModel = typeof billingModels.$inferSelect;

// Per brand/contract canonical billing spec. New version on amendment; prior
// versions are never mutated (parentSpecId links the lineage).
export const billingSpecs = pgTable("billing_specs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }),
  contractId: varchar("contract_id").references(() => wholesaleContracts.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  // Canonical spec JSON: { components[], delivery_contacts[], commitments }.
  spec: jsonb("spec").notNull().default(sql`'{}'::jsonb`),
  amendmentPolicy: text("amendment_policy").notNull().default("next_cycle"), // next_cycle | prorated_daily | manual
  effectiveFrom: text("effective_from"),
  effectiveTo: text("effective_to"),
  status: text("status").notNull().default("draft"), // draft | pending_review | approved | rejected
  version: integer("version").notNull().default(1),
  parentSpecId: varchar("parent_spec_id"), // prior version in the amendment lineage
  aiConfidence: jsonb("ai_confidence"), // per-component confidence scores (spec builder, Phase 3)
  aiCitations: jsonb("ai_citations"), // source citations from the contract PDF (Phase 3)
  approvedByUserId: varchar("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBillingSpecSchema = createInsertSchema(billingSpecs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertBillingSpec = z.infer<typeof insertBillingSpecSchema>;
export type BillingSpec = typeof billingSpecs.$inferSelect;

// International zone/country rate tables for M07 (intl long-distance) and M08
// (intl roaming). Versioned and owned separately from contracts; specs
// reference a rate table by id.
export const rateTables = pgTable("rate_tables", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  tableType: text("table_type").notNull(), // zone | country
  currency: text("currency").notNull().default("USD"),
  // rates: [{ key: "ZONE_1" | "MX", description, rateCents, unit }]
  rates: jsonb("rates").notNull().default(sql`'[]'::jsonb`),
  version: integer("version").notNull().default(1),
  status: text("status").notNull().default("draft"), // draft | active | archived
  effectiveFrom: text("effective_from"),
  effectiveTo: text("effective_to"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertRateTableSchema = createInsertSchema(rateTables).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertRateTable = z.infer<typeof insertRateTableSchema>;
export type RateTable = typeof rateTables.$inferSelect;

// Immutable run record. `dryRun` flags a simulator run sharing the exact
// engine code; `parentRunId` links a recalculation to its predecessor.
export const billingRuns = pgTable("billing_runs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  billingPeriod: text("billing_period").notNull(), // "YYYY-MM"
  snapshotAt: timestamp("snapshot_at"),
  status: text("status").notNull().default("queued"), // queued | gating | calculating | completed | failed | cancelled
  parentRunId: varchar("parent_run_id"), // recalculation lineage
  dryRun: boolean("dry_run").notNull().default(false),
  triggeredByUserId: varchar("triggered_by_user_id").references(() => users.id, { onDelete: "set null" }),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBillingRunSchema = createInsertSchema(billingRuns).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertBillingRun = z.infer<typeof insertBillingRunSchema>;
export type BillingRun = typeof billingRuns.$inferSelect;

// One job per brand per run. Captures the data-readiness gate result and the
// locked usage snapshot the calculator ran against.
export const billingRunJobs = pgTable("billing_run_jobs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  runId: varchar("run_id").references(() => billingRuns.id, { onDelete: "cascade" }).notNull(),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  status: text("status").notNull().default("pending"), // pending | held | calculating | draft | failed
  gateResult: jsonb("gate_result"), // data-readiness gate detail
  holdReason: text("hold_reason"),
  usageSnapshot: jsonb("usage_snapshot"), // locked usage aggregate for this brand/period
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBillingRunJobSchema = createInsertSchema(billingRunJobs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertBillingRunJob = z.infer<typeof insertBillingRunJobSchema>;
export type BillingRunJob = typeof billingRunJobs.$inferSelect;

// Wholesale invoice. State machine:
//   DRAFT -> REV_ASSURANCE_REVIEW -> FINANCE_REVIEW -> APPROVED
//         -> COMMITTED -> DELIVERED -> RECONCILED (+ REJECTED)
// Immutable after commit; corrections via credit-memo adjustments only.
export const wholesaleInvoices = pgTable("wholesale_invoices", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  runId: varchar("run_id").references(() => billingRuns.id, { onDelete: "set null" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  billingPeriod: text("billing_period").notNull(), // "YYYY-MM"
  status: text("status").notNull().default("DRAFT"),
  currency: text("currency").notNull().default("USD"),
  subtotalCents: integer("subtotal_cents").notNull().default(0),
  adjustmentsCents: integer("adjustments_cents").notNull().default(0),
  totalCents: integer("total_cents").notNull().default(0),
  invoiceNumber: text("invoice_number"),
  externalRef: text("external_ref"), // NetSuite / external accounting reference
  pdfUrl: text("pdf_url"),
  committedAt: timestamp("committed_at"),
  deliveredAt: timestamp("delivered_at"),
  reconciledAt: timestamp("reconciled_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertWholesaleInvoiceSchema = createInsertSchema(wholesaleInvoices).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertWholesaleInvoice = z.infer<typeof insertWholesaleInvoiceSchema>;
export type WholesaleInvoice = typeof wholesaleInvoices.$inferSelect;

export const wholesaleInvoiceLineItems = pgTable("wholesale_invoice_line_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  invoiceId: varchar("invoice_id").references(() => wholesaleInvoices.id, { onDelete: "cascade" }).notNull(),
  modelCode: text("model_code"), // M01..M11
  description: text("description").notNull(),
  quantity: decimal("quantity", { precision: 18, scale: 6 }).notNull().default("0"),
  unit: text("unit"), // line | gb | minute | sms | eSIM | service
  unitRateCents: integer("unit_rate_cents").notNull().default(0),
  subtotalCents: integer("subtotal_cents").notNull().default(0),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertWholesaleInvoiceLineItemSchema = createInsertSchema(wholesaleInvoiceLineItems).omit({
  id: true,
  createdAt: true,
});

export type InsertWholesaleInvoiceLineItem = z.infer<typeof insertWholesaleInvoiceLineItemSchema>;
export type WholesaleInvoiceLineItem = typeof wholesaleInvoiceLineItems.$inferSelect;

// Credit / promotion / manual override applied to an invoice. Dual-approval
// flag drives whether two approvers are required above a threshold.
export const billingAdjustments = pgTable("billing_adjustments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  invoiceId: varchar("invoice_id").references(() => wholesaleInvoices.id, { onDelete: "cascade" }).notNull(),
  adjustmentType: text("adjustment_type").notNull(), // credit | promotion | manual_override
  reasonCode: text("reason_code").notNull(),
  amountCents: integer("amount_cents").notNull().default(0), // signed: negative = credit
  note: text("note"),
  requiresDualApproval: boolean("requires_dual_approval").notNull().default(false),
  // pending (awaiting second approver) | applied (counted toward invoice total) | rejected
  status: text("status").notNull().default("applied"),
  appliedByUserId: varchar("applied_by_user_id").references(() => users.id, { onDelete: "set null" }),
  approvedByUserId: varchar("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at"),
  appliedAt: timestamp("applied_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBillingAdjustmentSchema = createInsertSchema(billingAdjustments).omit({
  id: true,
  appliedAt: true,
  createdAt: true,
});

export type InsertBillingAdjustment = z.infer<typeof insertBillingAdjustmentSchema>;
export type BillingAdjustment = typeof billingAdjustments.$inferSelect;

// Append-only dual approval. Finance and revenue assurance review in parallel
// and neither sees the other's decision until both submit.
export const billingInvoiceApprovals = pgTable("billing_invoice_approvals", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  invoiceId: varchar("invoice_id").references(() => wholesaleInvoices.id, { onDelete: "cascade" }).notNull(),
  reviewerRole: text("reviewer_role").notNull(), // finance | rev_assurance
  reviewerUserId: varchar("reviewer_user_id").references(() => users.id, { onDelete: "set null" }),
  decision: text("decision").notNull(), // approved | rejected
  reason: text("reason"),
  decidedAt: timestamp("decided_at").defaultNow(),
});

export const insertBillingInvoiceApprovalSchema = createInsertSchema(billingInvoiceApprovals).omit({
  id: true,
  decidedAt: true,
});

export type InsertBillingInvoiceApproval = z.infer<typeof insertBillingInvoiceApprovalSchema>;
export type BillingInvoiceApproval = typeof billingInvoiceApprovals.$inferSelect;

export const billingAnomalyFlags = pgTable("billing_anomaly_flags", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  invoiceId: varchar("invoice_id").references(() => wholesaleInvoices.id, { onDelete: "cascade" }).notNull(),
  flagType: text("flag_type").notNull(), // mom_swing | near_zero | missing_commitment | model_inconsistency
  severity: text("severity").notNull().default("info"), // info | warning | critical
  metric: jsonb("metric"), // { current, prior, deltaPct, ... }
  resolved: boolean("resolved").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBillingAnomalyFlagSchema = createInsertSchema(billingAnomalyFlags).omit({
  id: true,
  createdAt: true,
});

export type InsertBillingAnomalyFlag = z.infer<typeof insertBillingAnomalyFlagSchema>;
export type BillingAnomalyFlag = typeof billingAnomalyFlags.$inferSelect;

export const billingDisputes = pgTable("billing_disputes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  invoiceId: varchar("invoice_id").references(() => wholesaleInvoices.id, { onDelete: "cascade" }).notNull(),
  lineItemId: varchar("line_item_id").references(() => wholesaleInvoiceLineItems.id, { onDelete: "set null" }),
  amountCents: integer("amount_cents").notNull().default(0),
  reasonCategory: text("reason_category").notNull(), // usage_dispute | rate_dispute | adjustment_request | other
  description: text("description"),
  status: text("status").notNull().default("OPEN"), // OPEN | IN_REVIEW | RESOLVED | CLOSED
  assignedAmUserId: varchar("assigned_am_user_id").references(() => users.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBillingDisputeSchema = createInsertSchema(billingDisputes).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertBillingDispute = z.infer<typeof insertBillingDisputeSchema>;
export type BillingDispute = typeof billingDisputes.$inferSelect;

// Append-only audit trail. Every privileged billing action writes here; the
// trail is exportable.
export const billingAuditEvents = pgTable("billing_audit_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  actorUserId: varchar("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  actorRole: text("actor_role"), // effective platform role at the time
  billingRole: text("billing_role"), // billing role used, if any
  eventType: text("event_type").notNull(),
  entityType: text("entity_type"), // run | invoice | spec | adjustment | role_assignment | ...
  entityId: varchar("entity_id"),
  detail: jsonb("detail"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBillingAuditEventSchema = createInsertSchema(billingAuditEvents).omit({
  id: true,
  createdAt: true,
});

export type InsertBillingAuditEvent = z.infer<typeof insertBillingAuditEventSchema>;
export type BillingAuditEvent = typeof billingAuditEvents.$inferSelect;

export const billingDeliveryLog = pgTable("billing_delivery_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  invoiceId: varchar("invoice_id").references(() => wholesaleInvoices.id, { onDelete: "cascade" }).notNull(),
  channel: text("channel").notNull(), // email | portal | webhook
  status: text("status").notNull().default("pending"), // pending | sent | failed
  recipient: text("recipient"),
  failureReason: text("failure_reason"),
  retryCount: integer("retry_count").notNull().default(0),
  deliveredAt: timestamp("delivered_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBillingDeliveryLogSchema = createInsertSchema(billingDeliveryLog).omit({
  id: true,
  createdAt: true,
});

export type InsertBillingDeliveryLog = z.infer<typeof insertBillingDeliveryLogSchema>;
export type BillingDeliveryLog = typeof billingDeliveryLog.$inferSelect;

// ======================================
// Task #547: Consented Data Monetization & Value Exchange
// ======================================

// Per-user, per-category consent registry. One row per (user, category);
// full grant/revoke history lives in dataConsentEvents. Nothing is shared
// by default — a missing row means "revoked / never granted".
export const dataConsents = pgTable("data_consents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  category: text("category").notNull(), // see shared/consent-categories.ts
  status: text("status").notNull().default("revoked"), // "granted" | "revoked"
  // The exact purpose text shown to the user at grant time (kept for audit).
  purposeText: text("purpose_text"),
  grantedAt: timestamp("granted_at"),
  revokedAt: timestamp("revoked_at"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDataConsentSchema = createInsertSchema(dataConsents).omit({
  id: true,
  updatedAt: true,
});
export type DataConsent = typeof dataConsents.$inferSelect;
export type InsertDataConsent = z.infer<typeof insertDataConsentSchema>;

// Append-only audit trail of every consent change.
export const dataConsentEvents = pgTable("data_consent_events", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  category: text("category").notNull(),
  action: text("action").notNull(), // "granted" | "revoked"
  purposeText: text("purpose_text"),
  actorUserId: varchar("actor_user_id"), // who performed the change (self)
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertDataConsentEventSchema = createInsertSchema(dataConsentEvents).omit({
  id: true,
  createdAt: true,
});
export type DataConsentEvent = typeof dataConsentEvents.$inferSelect;
export type InsertDataConsentEvent = z.infer<typeof insertDataConsentEventSchema>;

// Admin-managed upsell/value offers catalog. eligiblePlanIds is JSON-encoded
// text (not text[]) to dodge neon-http array parsing; empty array = any plan.
export const valueOffers = pgTable("value_offers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "cascade" }), // null = all brands
  title: text("title").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull().default("perk"), // "insurance" | "fintech" | "perk" | "plan_addon" | "other"
  requiredConsentCategory: text("required_consent_category"), // null = no consent requirement
  eligiblePlanIds: text("eligible_plan_ids").notNull().default("[]"),
  status: text("status").notNull().default("active"), // "active" | "paused" | "archived"
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertValueOfferSchema = createInsertSchema(valueOffers).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type ValueOffer = typeof valueOffers.$inferSelect;
export type InsertValueOffer = z.infer<typeof insertValueOfferSchema>;

// Subscriber responses to offers (intent only — no billing in this task).
export const valueOfferResponses = pgTable("value_offer_responses", {
  id: serial("id").primaryKey(),
  offerId: varchar("offer_id").references(() => valueOffers.id, { onDelete: "cascade" }).notNull(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  response: text("response").notNull(), // "interested" | "accepted" | "dismissed"
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertValueOfferResponseSchema = createInsertSchema(valueOfferResponses).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type ValueOfferResponse = typeof valueOfferResponses.$inferSelect;
export type InsertValueOfferResponse = z.infer<typeof insertValueOfferResponseSchema>;

export type WalkthroughStep = z.infer<typeof walkthroughStepSchema>;

export const DIGEST_PERIOD_TYPES = ["weekly", "monthly"] as const;

export const platformChangeDigests = pgTable(
  "platform_change_digests",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    periodType: text("period_type").notNull(), // weekly | monthly
    periodStart: text("period_start").notNull(), // ISO UTC instant of period start (00:00 ET)
    periodEnd: text("period_end").notNull(), // exclusive ISO UTC instant of period end
    periodLabel: text("period_label").notNull(), // e.g. "Week of Aug 17 – Aug 23, 2026"
    status: text("status").notNull().default("complete"), // complete | failed
    headline: jsonb("headline").notNull().default({}), // { deployCount, commitCount, mopCount, retroCount, alertCount }
    sourceData: jsonb("source_data").notNull().default({}), // structured snapshot (commits, deploys, mops, retros, alerts)
    narrative: text("narrative"), // readable markdown narrative (AI or structured fallback)
    aiGenerated: boolean("ai_generated").notNull().default(false),
    generatedBy: text("generated_by").notNull().default("scheduler"), // scheduler | manual | backfill
    generatedAt: text("generated_at").notNull(), // ISO timestamp
    createdAt: timestamp("created_at").defaultNow(),
  },
  (t) => [unique("uq_digest_period").on(t.periodType, t.periodStart)],
);

export const insertPlatformChangeDigestSchema = createInsertSchema(platformChangeDigests).omit({
  id: true,
  createdAt: true,
});

export type DigestPeriodType = (typeof DIGEST_PERIOD_TYPES)[number];

export type PlatformChangeDigest = typeof platformChangeDigests.$inferSelect;

export type InsertPlatformChangeDigest = z.infer<typeof insertPlatformChangeDigestSchema>;

export type WalkthroughScenario = typeof walkthroughScenarios.$inferSelect;

export type WalkthroughRun = typeof walkthroughRuns.$inferSelect;

export type WalkthroughScenarioInput = z.infer<typeof walkthroughScenarioValidationSchema>;

export const walkthroughScenarios = pgTable("walkthrough_scenarios", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  description: text("description"),
  /** Effective role footage is captured as: "owner" | "admin" | "user". */
  role: text("role").notNull().default("owner"),
  featureArea: text("feature_area").notNull().default("general"),
  steps: jsonb("steps").notNull(), // WalkthroughStep[]
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdByUserId: varchar("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const walkthroughRuns = pgTable("walkthrough_runs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  scenarioId: varchar("scenario_id").notNull()
    .references(() => walkthroughScenarios.id, { onDelete: "cascade" }),
  /** Monotonic per-scenario capture version (1, 2, ...). */
  version: integer("version").notNull().default(1),
  status: text("status").notNull().default("queued"), // WalkthroughRunStatus
  errorMessage: text("error_message"),
  /** True once a newer ready run for the same scenario exists. */
  superseded: boolean("superseded").notNull().default(false),
  videoAssetId: varchar("video_asset_id").references(() => mediaAssets.id, { onDelete: "set null" }),
  /** media_assets ids of the per-step screenshots, in step order. */
  screenshotAssetIds: jsonb("screenshot_asset_ids"), // string[]
  /** cms_assets ids registered for this run (video + screenshots). */
  cmsAssetIds: jsonb("cms_asset_ids"), // string[]
  /** Routes touched, captured for KB metadata. */
  routes: jsonb("routes"), // string[]
  appVersion: text("app_version"),
  demoEmail: text("demo_email"),
  requestedByUserId: varchar("requested_by_user_id").references(() => users.id, { onDelete: "set null" }),
  scenarioSnapshot: jsonb("scenario_snapshot"),
  requestKey: text("request_key"),
  claimId: uuid("claim_id"),
  leaseUntil: timestamp("lease_until", {withTimezone:true}),
  recorderRevision: text("recorder_revision"),
  startedAt: timestamp("started_at"),
  finishedAt: timestamp("finished_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const walkthroughRecorderPresence = pgTable("walkthrough_recorder_presence", {
  revision: text("revision").primaryKey(),
  seenAt: timestamp("seen_at", {withTimezone:true}).notNull(),
});

export const walkthroughScenarioValidationSchema = z.object({
  slug: z.string().min(1).max(80).regex(/^[a-z0-9-]+$/),
  title: z.string().min(1).max(200),
  description: z.string().max(1000).nullable().optional(),
  role: z.enum(["owner", "admin", "user", "tester"]).default("owner"),
  featureArea: z.string().min(1).max(80).default("general"),
  steps: z.array(walkthroughStepSchema).min(1).max(20),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

export type WalkthroughRunStatus = (typeof WALKTHROUGH_RUN_STATUSES)[number];

export const WALKTHROUGH_RUN_STATUSES = [
  "queued",
  "recording",
  "transcoding",
  "ready",
  "failed",
] as const;

// Task #780: durable state for the internal, payment-free eSIM checkout pilot.
// Only a SHA-256 digest of the one-time resume secret is persisted.  In
// particular, neither this model nor its insert/select types contain payment
// fields or the opaque token itself.
export const FREE_ESIM_CHECKOUT_STATUSES = [
  "draft",
  "quoted",
  "awaiting_identity",
  "awaiting_confirmation",
  "confirmed",
  "subscription_creating",
  "line_provisioning",
  "esim_ready",
  "completed",
  "failed",
  "cancelled",
] as const;

export const freeEsimCheckouts = pgTable(
  "free_esim_checkouts",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    apiVersion: text("api_version").notNull().default("v1"),
    userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("draft"),
    createIdempotencyKey: text("create_idempotency_key").notNull(),
    resumeTokenHash: text("resume_token_hash").notNull().unique(),
    planId: varchar("plan_id"),
    countryCode: varchar("country_code", { length: 4 }).notNull().default("US"),
    preferredAreaCode: varchar("preferred_area_code", { length: 3 }),
    quoteSubtotalCents: integer("quote_subtotal_cents").notNull().default(0),
    quoteTaxCents: integer("quote_tax_cents").notNull().default(0),
    quoteTotalCents: integer("quote_total_cents").notNull().default(0),
    quoteCurrency: varchar("quote_currency", { length: 3 }).notNull().default("USD"),
    subscriptionId: integer("subscription_id"),
    lineId: text("line_id"),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    confirmedAt: timestamp("confirmed_at"),
    completedAt: timestamp("completed_at"),
    cancelledAt: timestamp("cancelled_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("free_esim_checkout_user_create_key_uniq").on(t.userId, t.createIdempotencyKey),
    check("free_esim_checkout_zero_quote_chk", sql`
      ${t.quoteSubtotalCents} = 0 AND ${t.quoteTaxCents} = 0 AND ${t.quoteTotalCents} = 0
    `),
    check("free_esim_checkout_status_chk", sql`
      ${t.status} IN ('draft','quoted','awaiting_identity','awaiting_confirmation','confirmed',
        'subscription_creating','line_provisioning','esim_ready','completed','failed','cancelled')
    `),
  ],
);

export const freeEsimCheckoutOperations = pgTable(
  "free_esim_checkout_operations",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    checkoutId: varchar("checkout_id").notNull()
      .references(() => freeEsimCheckouts.id, { onDelete: "cascade" }),
    userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    operation: text("operation").notNull(),
    resultingStatus: text("resulting_status").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("free_esim_checkout_user_operation_key_uniq").on(t.userId, t.idempotencyKey),
  ],
);

export type FreeEsimCheckoutStatus = (typeof FREE_ESIM_CHECKOUT_STATUSES)[number];
export type FreeEsimCheckout = typeof freeEsimCheckouts.$inferSelect;

export const BOSS_ENVIRONMENTS = ["staging", "production"] as const;

export type InsertBossBrandConfig = typeof bossBrandConfigs.$inferInsert;

export const bossServiceOrders = pgTable(
  "boss_service_orders",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "restrict" }),
    environment: text("environment").notNull().default("production"),
    userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    profileAssignmentId: varchar("profile_assignment_id")
      .references(() => userServiceTemplateAssignments.id, { onDelete: "set null" }),
    profileRevision: integer("profile_revision"),
    idempotencyKey: text("idempotency_key").notNull(),
    orderType: text("order_type").notNull().default("provision"),
    status: text("status").notNull().default("simulated"),
    requestedByUserId: varchar("requested_by_user_id")
      .references(() => users.id, { onDelete: "set null" }),
    correlationId: text("correlation_id"),
    externalId: text("external_id"),
    transactionId: text("transaction_id"),
    externalOrderId: text("external_order_id"),
    requestedCharacteristics: jsonb("requested_characteristics").notNull().default(sql`'{}'::jsonb`),
    supportingResources: jsonb("supporting_resources").notNull().default(sql`'[]'::jsonb`),
    requestedState: jsonb("requested_state").notNull().default(sql`'{}'::jsonb`),
    confirmedState: jsonb("confirmed_state").notNull().default(sql`'{}'::jsonb`),
    requestPayload: jsonb("request_payload").notNull().default(sql`'{}'::jsonb`),
    responsePayload: jsonb("response_payload").notNull().default(sql`'{}'::jsonb`),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    submittedAt: timestamp("submitted_at"),
    completedAt: timestamp("completed_at"),
    lastPolledAt: timestamp("last_polled_at"),
    pollAttemptCount: integer("poll_attempt_count").notNull().default(0),
    nextPollAt: timestamp("next_poll_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_service_orders_idempotency_uniq").on(t.brandId, t.environment, t.idempotencyKey),
    unique("boss_service_orders_external_id_uniq").on(t.brandId, t.environment, t.externalId),
    unique("boss_service_orders_transaction_id_uniq").on(t.brandId, t.environment, t.transactionId),
    check("boss_service_orders_environment_chk", sql`${t.environment} IN ('staging','production')`),
    check("boss_service_orders_status_chk",
      sql`${t.status} IN ('simulated','pending','in_progress','confirmed','failed','partial')`),
    check("boss_service_orders_profile_revision_chk",
      sql`${t.profileRevision} IS NULL OR ${t.profileRevision} > 0`),
    check("boss_service_orders_poll_attempt_count_chk", sql`${t.pollAttemptCount} >= 0`),
    index("boss_service_orders_user_idx").on(t.userId, t.createdAt),
    index("boss_service_orders_status_idx").on(t.brandId, t.environment, t.status, t.updatedAt),
  ],
);

export const bossCatalogOfferings = pgTable(
  "boss_catalog_offerings",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    environment: text("environment").notNull().default("production"),
    externalOfferingId: text("external_offering_id").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    offeringType: text("offering_type").notNull().default("service"),
    lifecycleStatus: text("lifecycle_status").notNull().default("active"),
    sourceState: text("source_state").notNull().default("unavailable"),
    version: text("version"),
    serviceProfileId: varchar("service_profile_id")
      .references(() => serviceProfiles.id, { onDelete: "set null" }),
    rawPayload: jsonb("raw_payload").notNull().default(sql`'{}'::jsonb`),
    sourceUpdatedAt: timestamp("source_updated_at"),
    syncedAt: timestamp("synced_at").notNull().defaultNow(),
    freshUntil: timestamp("fresh_until"),
    contentHash: text("content_hash"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_catalog_offerings_external_uniq").on(t.brandId, t.environment, t.externalOfferingId),
    unique("boss_catalog_offerings_code_uniq").on(t.brandId, t.environment, t.code),
    check("boss_catalog_offerings_environment_chk", sql`${t.environment} IN ('staging','production')`),
    check("boss_catalog_offerings_source_state_chk",
      sql`${t.sourceState} IN ('live','stale','unavailable','simulated')`),
    index("boss_catalog_offerings_status_idx").on(t.brandId, t.environment, t.lifecycleStatus),
    index("boss_catalog_offerings_freshness_idx").on(t.freshUntil),
  ],
);

export type InsertBossCatalogOffering = typeof bossCatalogOfferings.$inferInsert;

export type InsertBossServiceOrderStatusHistory =
  typeof bossServiceOrderStatusHistory.$inferInsert;

export type InsertUserServiceTemplateAssignmentHistory =
  typeof userServiceTemplateAssignmentHistory.$inferInsert;

export type InsertBossServiceOrderExternalRef = typeof bossServiceOrderExternalRefs.$inferInsert;

export type BossServiceOrder = typeof bossServiceOrders.$inferSelect;

export const BOSS_ROLLOUT_STAGES = [
  "simulation", "staging_readonly", "shadow", "staging_writes", "beta", "cutover", "killed",
] as const;

export const bossReconciliationObservations = pgTable(
  "boss_reconciliation_observations",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "restrict" }),
    runId: varchar("run_id").references(() => bossReconciliationRuns.id, { onDelete: "set null" }),
    environment: text("environment").notNull().default("production"),
    source: text("source").notNull().default("boss"),
    observationKey: text("observation_key").notNull(),
    entityType: text("entity_type").notNull(),
    internalEntityId: text("internal_entity_id"),
    externalEntityId: text("external_entity_id"),
    observationType: text("observation_type").notNull().default("reconciliation"),
    driftType: text("drift_type").notNull(),
    severity: text("severity").notNull().default("warning"),
    status: text("status").notNull().default("open"),
    internalSnapshot: jsonb("internal_snapshot").notNull().default(sql`'{}'::jsonb`),
    externalSnapshot: jsonb("external_snapshot").notNull().default(sql`'{}'::jsonb`),
    details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
    firstObservedAt: timestamp("first_observed_at").notNull().defaultNow(),
    lastObservedAt: timestamp("last_observed_at").notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_reconciliation_observations_key_uniq")
      .on(t.brandId, t.environment, t.observationKey),
    check("boss_reconciliation_observations_environment_chk",
      sql`${t.environment} IN ('staging','production')`),
    check("boss_reconciliation_observations_type_chk",
      sql`${t.observationType} IN ('reconciliation','legacy_drift')`),
    check("boss_reconciliation_observations_severity_chk",
      sql`${t.severity} IN ('info','warning','error','critical')`),
    check("boss_reconciliation_observations_status_chk",
      sql`${t.status} IN ('open','acknowledged','resolved','ignored')`),
    index("boss_reconciliation_observations_open_idx")
      .on(t.brandId, t.environment, t.status, t.severity, t.lastObservedAt),
  ],
);

export type BossOrderStatus = (typeof BOSS_ORDER_STATUSES)[number];

export const userServiceTemplateAssignmentHistory = pgTable(
  "user_service_template_assignment_history",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    assignmentId: varchar("assignment_id").notNull()
      .references(() => userServiceTemplateAssignments.id, { onDelete: "cascade" }),
    userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    serviceProfileId: varchar("service_profile_id").notNull()
      .references(() => serviceProfiles.id, { onDelete: "restrict" }),
    previousServiceProfileId: varchar("previous_service_profile_id")
      .references(() => serviceProfiles.id, { onDelete: "restrict" }),
    revision: integer("revision").notNull(),
    action: text("action").notNull().default("assigned"),
    source: text("source").notNull().default("system"),
    reason: text("reason"),
    externalTemplateId: text("external_template_id"),
    templateVersion: text("template_version"),
    configurationSnapshot: jsonb("configuration_snapshot").notNull().default(sql`'{}'::jsonb`),
    changedByUserId: varchar("changed_by_user_id")
      .references(() => users.id, { onDelete: "set null" }),
    effectiveAt: timestamp("effective_at").notNull().defaultNow(),
    metadata: jsonb("metadata").notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("user_service_template_assignment_history_revision_uniq").on(t.assignmentId, t.revision),
    check("user_service_template_assignment_history_revision_chk", sql`${t.revision} > 0`),
    index("user_service_template_assignment_history_user_idx").on(t.userId, t.createdAt),
  ],
);

export const bossResourceHolds = pgTable(
  "boss_resource_holds",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    resourceId: varchar("resource_id").notNull()
      .references(() => bossResourceInventory.id, { onDelete: "cascade" }),
    brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "restrict" }),
    environment: text("environment").notNull().default("production"),
    userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
    orderId: varchar("order_id")
      .references(() => bossServiceOrders.id, { onDelete: "set null" }),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").notNull().default("HELD"),
    heldUntil: timestamp("held_until").notNull(),
    releasedAt: timestamp("released_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_resource_holds_idempotency_uniq").on(t.brandId, t.environment, t.idempotencyKey),
    check("boss_resource_holds_environment_chk", sql`${t.environment} IN ('staging','production')`),
    check("boss_resource_holds_status_chk", sql`${t.status} IN ('HELD','CONSUMED','RELEASED','EXPIRED')`),
    uniqueIndex("boss_resource_holds_one_active_idx").on(t.resourceId)
      .where(sql`${t.status} = 'HELD'`),
    index("boss_resource_holds_expiry_idx").on(t.status, t.heldUntil),
  ],
);

export type UserServiceTemplateAssignment = typeof userServiceTemplateAssignments.$inferSelect;

export type UserServiceTemplateAssignmentHistory = typeof userServiceTemplateAssignmentHistory.$inferSelect;

export type BossResourceInventory = typeof bossResourceInventory.$inferSelect;

export type BossResourceHold = typeof bossResourceHolds.$inferSelect;

export type BossServiceOrderStatusHistory = typeof bossServiceOrderStatusHistory.$inferSelect;

export const BOSS_ORDER_STATUSES = [
  "simulated", "pending", "in_progress", "confirmed", "failed", "partial",
] as const;

export const userServiceTemplateAssignments = pgTable(
  "user_service_template_assignments",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    serviceProfileId: varchar("service_profile_id").notNull()
      .references(() => serviceProfiles.id, { onDelete: "restrict" }),
    source: text("source").notNull().default("system"),
    reason: text("reason"),
    externalTemplateId: text("external_template_id"),
    templateVersion: text("template_version"),
    configurationSnapshot: jsonb("configuration_snapshot").notNull().default(sql`'{}'::jsonb`),
    revision: integer("revision").notNull().default(1),
    effectiveAt: timestamp("effective_at").notNull().defaultNow(),
    assignedByUserId: varchar("assigned_by_user_id")
      .references(() => users.id, { onDelete: "set null" }),
    metadata: jsonb("metadata").notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("user_service_template_assignments_user_uniq").on(t.userId),
    check("user_service_template_assignments_revision_chk", sql`${t.revision} > 0`),
    index("user_service_template_assignments_profile_idx").on(t.serviceProfileId),
  ],
);

export const bossServiceOrderStatusHistory = pgTable(
  "boss_service_order_status_history",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    orderId: varchar("order_id").notNull()
      .references(() => bossServiceOrders.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    source: text("source").notNull().default("internal"),
    externalEventId: text("external_event_id"),
    message: text("message"),
    details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
    occurredAt: timestamp("occurred_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_service_order_status_history_event_uniq").on(t.orderId, t.externalEventId),
    check("boss_service_order_status_history_status_chk",
      sql`${t.status} IN ('simulated','pending','in_progress','confirmed','failed','partial')`),
    index("boss_service_order_status_history_order_idx").on(t.orderId, t.occurredAt),
  ],
);

export type InsertUserServiceTemplateAssignment = typeof userServiceTemplateAssignments.$inferInsert;

export const bossResourceInventory = pgTable(
  "boss_resource_inventory",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "restrict" }),
    environment: text("environment").notNull().default("production"),
    resourceType: text("resource_type").notNull(),
    externalResourceId: text("external_resource_id").notNull(),
    status: text("status").notNull().default("AVAILABLE"),
    attributes: jsonb("attributes").notNull().default(sql`'{}'::jsonb`),
    sourceUpdatedAt: timestamp("source_updated_at"),
    syncedAt: timestamp("synced_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_resource_inventory_owner_resource_uniq")
      .on(t.brandId, t.environment, t.resourceType, t.externalResourceId),
    check("boss_resource_inventory_environment_chk", sql`${t.environment} IN ('staging','production')`),
    check("boss_resource_inventory_status_chk",
      sql`${t.status} IN ('AVAILABLE','RESERVED','ASSIGNED','QUARANTINED','RETIRED')`),
    unique("boss_resource_inventory_owner_identity_uniq").on(t.id, t.brandId, t.environment),
    index("boss_resource_inventory_availability_idx")
      .on(t.brandId, t.environment, t.resourceType, t.status),
  ],
);

export type BossServiceOrderExternalRef = typeof bossServiceOrderExternalRefs.$inferSelect;

export type InsertBossServiceOrder = typeof bossServiceOrders.$inferInsert;

export type InsertBossServiceOrderItem = typeof bossServiceOrderItems.$inferInsert;

export type InsertBossResourceInventory = typeof bossResourceInventory.$inferInsert;

export type BossCallbackEvent = typeof bossCallbackEvents.$inferSelect;

export type InsertBossCallbackEvent = typeof bossCallbackEvents.$inferInsert;

export type BossEnvironment = (typeof BOSS_ENVIRONMENTS)[number];

export const bossServiceOrderItems = pgTable(
  "boss_service_order_items",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    orderId: varchar("order_id").notNull()
      .references(() => bossServiceOrders.id, { onDelete: "cascade" }),
    lineNumber: integer("line_number").notNull(),
    externalItemId: text("external_item_id"),
    action: text("action").notNull().default("add"),
    offeringId: varchar("offering_id")
      .references(() => bossCatalogOfferings.id, { onDelete: "set null" }),
    serviceProfileId: varchar("service_profile_id")
      .references(() => serviceProfiles.id, { onDelete: "set null" }),
    status: text("status").notNull().default("pending"),
    quantity: integer("quantity").notNull().default(1),
    characteristics: jsonb("characteristics").notNull().default(sql`'{}'::jsonb`),
    supportingResources: jsonb("supporting_resources").notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_service_order_items_line_uniq").on(t.orderId, t.lineNumber),
    unique("boss_service_order_items_external_item_uniq").on(t.orderId, t.externalItemId),
    check("boss_service_order_items_line_chk", sql`${t.lineNumber} > 0`),
    check("boss_service_order_items_quantity_chk", sql`${t.quantity} > 0`),
    check("boss_service_order_items_status_chk",
      sql`${t.status} IN ('simulated','pending','in_progress','confirmed','failed','partial')`),
  ],
);

export type InsertBossReconciliationObservation =
  typeof bossReconciliationObservations.$inferInsert;

export type InsertBossReconciliationRun = typeof bossReconciliationRuns.$inferInsert;

export const bossReconciliationRuns = pgTable(
  "boss_reconciliation_runs",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "restrict" }),
    environment: text("environment").notNull().default("production"),
    source: text("source").notNull().default("scheduled"),
    status: text("status").notNull().default("pending"),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    scannedCount: integer("scanned_count").notNull().default(0),
    driftCount: integer("drift_count").notNull().default(0),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("boss_reconciliation_runs_environment_chk",
      sql`${t.environment} IN ('staging','production')`),
    check("boss_reconciliation_runs_status_chk",
      sql`${t.status} IN ('pending','running','completed','failed','partial')`),
    check("boss_reconciliation_runs_counts_chk",
      sql`${t.scannedCount} >= 0 AND ${t.driftCount} >= 0`),
    index("boss_reconciliation_runs_status_idx")
      .on(t.brandId, t.environment, t.status, t.createdAt),
  ],
);

export type BossRolloutStage = (typeof BOSS_ROLLOUT_STAGES)[number];

export const bossBrandConfigs = pgTable(
  "boss_brand_configs",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    environment: text("environment").notNull().default("production"),
    rolloutStage: text("rollout_stage").notNull().default("simulation"),
    externalBrandId: text("external_brand_id"),
    catalogSyncEnabled: boolean("catalog_sync_enabled").notNull().default(false),
    orderSubmissionEnabled: boolean("order_submission_enabled").notNull().default(false),
    callbackProcessingEnabled: boolean("callback_processing_enabled").notNull().default(false),
    reconciliationEnabled: boolean("reconciliation_enabled").notNull().default(false),
    config: jsonb("config").notNull().default(sql`'{}'::jsonb`),
    lastCatalogSyncAt: timestamp("last_catalog_sync_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_brand_configs_brand_environment_uniq").on(t.brandId, t.environment),
    check("boss_brand_configs_environment_chk", sql`${t.environment} IN ('staging','production')`),
    check("boss_brand_configs_rollout_stage_chk",
      sql`${t.rolloutStage} IN ('simulation','staging_readonly','shadow','staging_writes','beta','cutover','killed')`),
  ],
);

export type BossCatalogOfferingCharacteristic = typeof bossCatalogOfferingCharacteristics.$inferSelect;

export type InsertBossResourceHold = typeof bossResourceHolds.$inferInsert;

export type BossReconciliationObservation = typeof bossReconciliationObservations.$inferSelect;

export type InsertBossCatalogOfferingCharacteristic =
  typeof bossCatalogOfferingCharacteristics.$inferInsert;

export type BossServiceOrderItem = typeof bossServiceOrderItems.$inferSelect;

export const bossCatalogOfferingCharacteristics = pgTable(
  "boss_catalog_offering_characteristics",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    offeringId: varchar("offering_id").notNull()
      .references(() => bossCatalogOfferings.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    valueType: text("value_type").notNull().default("string"),
    value: jsonb("value").notNull().default(sql`'null'::jsonb`),
    unit: text("unit"),
    isRequired: boolean("is_required").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    sourceUpdatedAt: timestamp("source_updated_at"),
    syncedAt: timestamp("synced_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_catalog_offering_characteristics_name_uniq").on(t.offeringId, t.name),
    check("boss_catalog_offering_characteristics_sort_chk", sql`${t.sortOrder} >= 0`),
  ],
);

export const bossServiceOrderExternalRefs = pgTable(
  "boss_service_order_external_refs",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    orderId: varchar("order_id").notNull()
      .references(() => bossServiceOrders.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("boss"),
    referenceType: text("reference_type").notNull().default("order"),
    externalId: text("external_id").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_service_order_external_refs_provider_uniq")
      .on(t.provider, t.referenceType, t.externalId),
    unique("boss_service_order_external_refs_order_uniq")
      .on(t.orderId, t.provider, t.referenceType),
  ],
);

export const bossCallbackEvents = pgTable(
  "boss_callback_events",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "restrict" }),
    environment: text("environment").notNull().default("production"),
    provider: text("provider").notNull().default("boss"),
    externalEventId: text("external_event_id").notNull(),
    eventType: text("event_type").notNull(),
    correlationId: text("correlation_id"),
    transactionId: text("transaction_id"),
    externalOrderId: text("external_order_id"),
    userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
    orderId: varchar("order_id").references(() => bossServiceOrders.id, { onDelete: "set null" }),
    profileRevision: integer("profile_revision"),
    safePayload: jsonb("safe_payload").notNull().default(sql`'{}'::jsonb`),
    payloadHash: text("payload_hash"),
    status: text("status").notNull().default("received"),
    attemptCount: integer("attempt_count").notNull().default(0),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    occurredAt: timestamp("occurred_at"),
    receivedAt: timestamp("received_at").notNull().defaultNow(),
    processedAt: timestamp("processed_at"),
    nextAttemptAt: timestamp("next_attempt_at"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("boss_callback_events_dedup_uniq")
      .on(t.brandId, t.environment, t.provider, t.externalEventId),
    check("boss_callback_events_environment_chk", sql`${t.environment} IN ('staging','production')`),
    check("boss_callback_events_attempt_count_chk", sql`${t.attemptCount} >= 0`),
    check("boss_callback_events_duplicate_count_chk", sql`${t.duplicateCount} >= 0`),
    check("boss_callback_events_profile_revision_chk",
      sql`${t.profileRevision} IS NULL OR ${t.profileRevision} > 0`),
    check("boss_callback_events_status_chk",
      sql`${t.status} IN ('received','processing','processed','failed','ignored')`),
    index("boss_callback_events_processing_idx").on(t.status, t.nextAttemptAt),
  ],
);

export const catalogCommercialTemplates = pgTable("catalog_commercial_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  stableKey: text("stable_key").notNull().unique(),
  legacyTemplateId: integer("legacy_template_id").references(() => templates.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  lifecycleStatus: text("lifecycle_status").notNull().default("draft"),
  createdByUserId: varchar("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  check("catalog_commercial_templates_lifecycle_chk",
    sql`${t.lifecycleStatus} IN ('draft','active','retired','quarantined')`),
]);
export type BossBrandConfig = typeof bossBrandConfigs.$inferSelect;

export type BossCatalogOffering = typeof bossCatalogOfferings.$inferSelect;

export type BossReconciliationRun = typeof bossReconciliationRuns.$inferSelect;

export const acpInvitationRequests = pgTable("acp_invitation_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  acpApiKeyId: varchar("acp_api_key_id").references(() => acpApiKeys.id, { onDelete: "set null" }),
  environment: text("environment").notNull(),
  targetDigest: text("target_digest").notNull(),
  outcome: text("outcome").notNull(),
  organizationId: varchar("organization_id"),
  brandId: varchar("brand_id"),
  deliveryState: text("delivery_state").notNull().default("not_attempted"),
  latencyMs: integer("latency_ms"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  check("acp_invitation_request_outcome_chk", sql`
    ${t.outcome} IN ('accepted','reused','denied','throttled')
  `),
  check("acp_invitation_request_delivery_chk", sql`
    ${t.deliveryState} IN ('not_attempted','queued','sent','failed','skipped','throttled')
  `),
]);

export const catalogAssignments = pgTable("catalog_assignments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "cascade" }),
  serviceInstanceKey: text("service_instance_key").notNull(),
  userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
  planId: varchar("plan_id").references(() => plans.id, { onDelete: "set null" }),
  lineKey: text("line_key"),
  serviceKind: text("service_kind").notNull().default("primary"),
  addOnKey: text("add_on_key"),
  originatingOrderId: integer("originating_order_id").references(() => orders.id, { onDelete: "set null" }),
  externalServiceId: text("external_service_id"),
  commercialRevisionId: varchar("commercial_revision_id").notNull()
    .references(() => catalogCommercialTemplateRevisions.id, { onDelete: "restrict" }),
  technicalRevisionId: varchar("technical_revision_id").notNull()
    .references(() => catalogTechnicalTemplateRevisions.id, { onDelete: "restrict" }),
  compatibilityMappingId: varchar("compatibility_mapping_id").notNull()
    .references(() => catalogCompatibilityMappings.id, { onDelete: "restrict" }),
  revision: integer("revision").notNull().default(1),
  snapshot: jsonb("snapshot").notNull(),
  status: text("status").notNull().default("active"),
  effectiveFrom: timestamp("effective_from").notNull().defaultNow(),
  effectiveTo: timestamp("effective_to"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_assignments_instance_uniq").on(t.serviceInstanceKey),
  check("catalog_assignments_scope_chk", sql`${t.subscriptionId} IS NOT NULL OR length(${t.serviceInstanceKey}) > 0`),
  check("catalog_assignments_revision_chk", sql`${t.revision} > 0`),
  check("catalog_assignments_status_chk",
    sql`${t.status} IN ('active','suspended','ended','quarantined')`),
  check("catalog_assignments_effective_chk",
    sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`),
]);

export type CatalogCommercialTemplate = typeof catalogCommercialTemplates.$inferSelect;

export const catalogCompatibilityMappings = pgTable("catalog_compatibility_mappings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  commercialRevisionId: varchar("commercial_revision_id").notNull()
    .references(() => catalogCommercialTemplateRevisions.id, { onDelete: "restrict" }),
  technicalRevisionId: varchar("technical_revision_id").notNull()
    .references(() => catalogTechnicalTemplateRevisions.id, { onDelete: "restrict" }),
  compatibilityVersion: integer("compatibility_version").notNull().default(1),
  mappingKind: text("mapping_kind").notNull().default("PRIMARY"),
  isPrimary: boolean("is_primary").notNull().default(false),
  status: text("status").notNull().default("active"),
  constraints: jsonb("constraints").notNull().default(sql`'{}'::jsonb`),
  effectiveFrom: timestamp("effective_from").notNull().defaultNow(),
  effectiveTo: timestamp("effective_to"),
  reviewedByUserId: varchar("reviewed_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_compatibility_mapping_version_uniq")
    .on(t.commercialRevisionId, t.technicalRevisionId, t.compatibilityVersion),
  check("catalog_compatibility_mapping_version_chk", sql`${t.compatibilityVersion} > 0`),
  check("catalog_compatibility_mapping_status_chk",
    sql`${t.status} IN ('active','deprecated','blocked','quarantined')`),
  check("catalog_compatibility_mapping_kind_chk",
    sql`${t.mappingKind} IN ('PRIMARY','FALLBACK','EXCEPTION')`),
  uniqueIndex("catalog_compatibility_mapping_one_primary_idx")
    .on(t.commercialRevisionId)
    .where(sql`${t.isPrimary} = true AND ${t.status} = 'active'`),
]);

export const catalogSettingTargets = pgTable("catalog_setting_targets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  technicalRevisionId: varchar("technical_revision_id").notNull()
    .references(() => catalogTechnicalTemplateRevisions.id, { onDelete: "restrict" }),
  settingKey: text("setting_key").notNull(),
  ownerTarget: text("owner_target").notNull(),
  deliveryMode: text("delivery_mode").notNull(),
  required: boolean("required").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_setting_targets_key_uniq").on(t.technicalRevisionId, t.settingKey),
  check("catalog_setting_targets_owner_chk",
    sql`${t.ownerTarget} IN ('technical_catalog','boss','direct_ocs','direct_hss','direct_other')`),
  check("catalog_setting_targets_delivery_chk",
    sql`${t.deliveryMode} IN ('internal_snapshot','boss_characteristic','direct_api','unbound')`),
]);

export type CatalogTechnicalTemplateRevision = typeof catalogTechnicalTemplateRevisions.$inferSelect;

export const catalogTechnicalTemplates = pgTable("catalog_technical_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  stableKey: text("stable_key").notNull().unique(),
  legacyServiceProfileId: varchar("legacy_service_profile_id")
    .references(() => serviceProfiles.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  lifecycleStatus: text("lifecycle_status").notNull().default("draft"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  check("catalog_technical_templates_lifecycle_chk",
    sql`${t.lifecycleStatus} IN ('draft','active','retired','quarantined')`),
]);

export const catalogSettingDependencies = pgTable("catalog_setting_dependencies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  settingTargetId: varchar("setting_target_id").notNull()
    .references(() => catalogSettingTargets.id, { onDelete: "cascade" }),
  dependsOnSettingTargetId: varchar("depends_on_setting_target_id").notNull()
    .references(() => catalogSettingTargets.id, { onDelete: "restrict" }),
  dependencyType: text("dependency_type").notNull().default("delivery"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_setting_dependencies_edge_uniq").on(t.settingTargetId, t.dependsOnSettingTargetId),
  check("catalog_setting_dependencies_self_chk", sql`${t.settingTargetId} <> ${t.dependsOnSettingTargetId}`),
]);

// Task #836: parent/child durable fulfillment identities. These rows pin the
// catalog aggregate used to make the request; they are not a second carrier
// inventory and never make BOSS shadow data canonical.
export const serviceFulfillmentOrders = pgTable("service_fulfillment_orders", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  subscriptionId: integer("subscription_id").references(() => userSubscriptions.id, { onDelete: "set null" }),
  localOrderId: integer("local_order_id").references(() => orders.id, { onDelete: "set null" }),
  catalogAssignmentId: varchar("catalog_assignment_id").references(() => catalogAssignments.id, { onDelete: "set null" }),
  planId: varchar("plan_id").references(() => plans.id, { onDelete: "set null" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "set null" }),
  environment: text("environment").notNull(),
  correlationId: text("correlation_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  orderKind: text("order_kind").notNull().default("base_plan"),
  status: text("status").notNull().default("acknowledged"),
  commercialRevisionId: varchar("commercial_revision_id").notNull()
    .references(() => catalogCommercialTemplateRevisions.id, { onDelete: "restrict" }),
  technicalRevisionId: varchar("technical_revision_id").notNull()
    .references(() => catalogTechnicalTemplateRevisions.id, { onDelete: "restrict" }),
  compatibilityMappingId: varchar("compatibility_mapping_id").notNull()
    .references(() => catalogCompatibilityMappings.id, { onDelete: "restrict" }),
  intentSnapshot: jsonb("intent_snapshot").notNull(),
  requestedResources: jsonb("requested_resources").notNull().default(sql`'{}'::jsonb`),
  confirmedResources: jsonb("confirmed_resources").notNull().default(sql`'{}'::jsonb`),
  remediationCode: text("remediation_code"),
  remediationMessage: text("remediation_message"),
  acknowledgedAt: timestamp("acknowledged_at").notNull().defaultNow(),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  unique("service_fulfillment_orders_correlation_uniq").on(t.correlationId),
  unique("service_fulfillment_orders_idempotency_uniq").on(t.userId, t.idempotencyKey),
  check("service_fulfillment_orders_environment_chk", sql`${t.environment} IN ('staging','production')`),
  check("service_fulfillment_orders_status_chk", sql`${t.status} IN ('acknowledged','in_progress','confirmed','partial','failed','cancelled','remediation_required','simulated')`),
  index("service_fulfillment_orders_subscription_idx").on(t.subscriptionId, t.createdAt),
]);

export const serviceFulfillmentOperations = pgTable("service_fulfillment_operations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  fulfillmentOrderId: varchar("fulfillment_order_id").notNull()
    .references(() => serviceFulfillmentOrders.id, { onDelete: "cascade" }),
  operationKey: text("operation_key").notNull(),
  target: text("target").notNull(),
  status: text("status").notNull().default("acknowledged"),
  dependencyKeys: jsonb("dependency_keys").notNull().default(sql`'[]'::jsonb`),
  settingKeys: jsonb("setting_keys").notNull().default(sql`'[]'::jsonb`),
  contractVersion: text("contract_version"),
  externalBindingId: varchar("external_binding_id").references(() => catalogExternalBindings.id, { onDelete: "set null" }),
  externalOperationId: text("external_operation_id"),
  idempotencyKey: text("idempotency_key").notNull(),
  requestSnapshot: jsonb("request_snapshot").notNull().default(sql`'{}'::jsonb`),
  confirmedSnapshot: jsonb("confirmed_snapshot").notNull().default(sql`'{}'::jsonb`),
  failureCode: text("failure_code"),
  failureMessage: text("failure_message"),
  submittedAt: timestamp("submitted_at"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  unique("service_fulfillment_operations_key_uniq").on(t.fulfillmentOrderId, t.operationKey),
  unique("service_fulfillment_operations_idempotency_uniq").on(t.fulfillmentOrderId, t.idempotencyKey),
  check("service_fulfillment_operations_target_chk", sql`${t.target} IN ('boss','direct_ocs','direct_hss','oxio')`),
  check("service_fulfillment_operations_status_chk", sql`${t.status} IN ('acknowledged','in_progress','confirmed','partial','failed','cancelled','remediation_required','simulated')`),
  index("service_fulfillment_operations_external_idx").on(t.target, t.externalOperationId),
]);

export type ServiceFulfillmentOrder = typeof serviceFulfillmentOrders.$inferSelect;
export type ServiceFulfillmentOperation = typeof serviceFulfillmentOperations.$inferSelect;

/**
 * Immutable commercial intent for a subscription plan change.  The active
 * subscription and canonical assignment deliberately do not point at
 * newPlanId while this row is pending; the fulfillment outcome transaction is
 * the only writer that can advance it to confirmed.
 */
export const subscriptionPlanChangeIntents = pgTable("subscription_plan_change_intents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  subscriptionId: integer("subscription_id").notNull()
    .references(() => userSubscriptions.id, { onDelete: "restrict" }),
  localOrderId: integer("local_order_id").notNull()
    .references(() => orders.id, { onDelete: "restrict" }),
  fulfillmentOrderId: varchar("fulfillment_order_id")
    .references(() => serviceFulfillmentOrders.id, { onDelete: "set null" }),
  previousPlanId: varchar("previous_plan_id").notNull()
    .references(() => plans.id, { onDelete: "restrict" }),
  newPlanId: varchar("new_plan_id").notNull()
    .references(() => plans.id, { onDelete: "restrict" }),
  requestIntentHash: text("request_intent_hash").notNull(),
  actorId: varchar("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorRole: text("actor_role").notNull(),
  status: text("status").notNull().default("pending"),
  failureCode: text("failure_code"),
  failureMessage: text("failure_message"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  unique("subscription_plan_change_intents_order_uniq").on(t.localOrderId),
  check("subscription_plan_change_intents_status_chk",
    sql`${t.status} IN ('pending','confirmed','partial','failed','cancelled')`),
]);
export type SubscriptionPlanChangeIntent = typeof subscriptionPlanChangeIntents.$inferSelect;

export type CatalogCompatibilityMapping = typeof catalogCompatibilityMappings.$inferSelect;

export const catalogMigrationReviews = pgTable("catalog_migration_reviews", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sourceTable: text("source_table").notNull(),
  sourceId: text("source_id").notNull(),
  reasonCode: text("reason_code").notNull(),
  details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
  status: text("status").notNull().default("pending"),
  orderable: boolean("orderable").notNull().default(false),
  reviewedByUserId: varchar("reviewed_by_user_id").references(() => users.id, { onDelete: "set null" }),
  reviewedAt: timestamp("reviewed_at"),
  resolution: text("resolution"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_migration_reviews_source_uniq").on(t.sourceTable, t.sourceId, t.reasonCode),
  check("catalog_migration_reviews_status_chk",
    sql`${t.status} IN ('pending','approved','rejected','resolved')`),
]);

export type CatalogCommercialTemplateRevision = typeof catalogCommercialTemplateRevisions.$inferSelect;

export type CatalogAssignment = typeof catalogAssignments.$inferSelect;

export const catalogCommercialTemplateRevisions = pgTable("catalog_commercial_template_revisions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  templateId: varchar("template_id").notNull().references(() => catalogCommercialTemplates.id, { onDelete: "restrict" }),
  revision: integer("revision").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  contentHash: text("content_hash").notNull(),
  lifecycleStatus: text("lifecycle_status").notNull().default("draft"),
  orderable: boolean("orderable").notNull().default(false),
  effectiveFrom: timestamp("effective_from").notNull().defaultNow(),
  effectiveTo: timestamp("effective_to"),
  supersedesRevisionId: varchar("supersedes_revision_id")
    .references((): AnyPgColumn => catalogCommercialTemplateRevisions.id, { onDelete: "restrict" }),
  createdByUserId: varchar("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_commercial_template_revisions_number_uniq").on(t.templateId, t.revision),
  unique("catalog_commercial_template_revisions_hash_uniq").on(t.templateId, t.contentHash),
  check("catalog_commercial_template_revisions_revision_chk", sql`${t.revision} > 0`),
  check("catalog_commercial_template_revisions_lifecycle_chk",
    sql`${t.lifecycleStatus} IN ('draft','active','retired','quarantined')`),
  check("catalog_commercial_template_revisions_effective_chk",
    sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`),
]);

export const catalogTechnicalTemplateRevisions = pgTable("catalog_technical_template_revisions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  templateId: varchar("template_id").notNull().references(() => catalogTechnicalTemplates.id, { onDelete: "restrict" }),
  revision: integer("revision").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  contentHash: text("content_hash").notNull(),
  lifecycleStatus: text("lifecycle_status").notNull().default("draft"),
  effectiveFrom: timestamp("effective_from").notNull().defaultNow(),
  effectiveTo: timestamp("effective_to"),
  definitionSealedAt: timestamp("definition_sealed_at"),
  supersedesRevisionId: varchar("supersedes_revision_id")
    .references((): AnyPgColumn => catalogTechnicalTemplateRevisions.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_technical_template_revisions_number_uniq").on(t.templateId, t.revision),
  unique("catalog_technical_template_revisions_hash_uniq").on(t.templateId, t.contentHash),
  check("catalog_technical_template_revisions_revision_chk", sql`${t.revision} > 0`),
  check("catalog_technical_template_revisions_lifecycle_chk",
    sql`${t.lifecycleStatus} IN ('draft','active','retired','quarantined')`),
  check("catalog_technical_template_revisions_effective_chk",
    sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`),
]);

export const catalogExternalBindings = pgTable("catalog_external_bindings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  technicalRevisionId: varchar("technical_revision_id").notNull()
    .references(() => catalogTechnicalTemplateRevisions.id, { onDelete: "restrict" }),
  brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "restrict" }),
  environment: text("environment").notNull(),
  target: text("target").notNull(), // boss | direct_ocs | direct_hss | direct_other
  externalTemplateId: text("external_template_id").notNull(),
  externalVersion: text("external_version"),
  status: text("status").notNull().default("unverified"),
  effectiveFrom: timestamp("effective_from").notNull().defaultNow(),
  effectiveTo: timestamp("effective_to"),
  metadata: jsonb("metadata").notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_external_bindings_owner_uniq")
    .on(t.technicalRevisionId, t.brandId, t.environment, t.target, t.externalTemplateId),
  check("catalog_external_bindings_environment_chk",
    sql`${t.environment} IN ('staging','production','legacy_unknown')`),
  check("catalog_external_bindings_target_chk",
    sql`${t.target} IN ('boss','direct_ocs','direct_hss','direct_other')`),
  check("catalog_external_bindings_status_chk",
    sql`${t.status} IN ('unverified','active','stale','retired','quarantined')`),
]);

export const catalogAssignmentHistory = pgTable("catalog_assignment_history", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  assignmentId: varchar("assignment_id").notNull().references(() => catalogAssignments.id, { onDelete: "restrict" }),
  revision: integer("revision").notNull(),
  action: text("action").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  effectiveAt: timestamp("effective_at").notNull().defaultNow(),
  changedByUserId: varchar("changed_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_assignment_history_revision_uniq").on(t.assignmentId, t.revision),
  check("catalog_assignment_history_revision_chk", sql`${t.revision} > 0`),
]);

export type CatalogTechnicalTemplate = typeof catalogTechnicalTemplates.$inferSelect;

export const catalogTechnicalComponents = pgTable("catalog_technical_components", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  technicalRevisionId: varchar("technical_revision_id").notNull()
    .references(() => catalogTechnicalTemplateRevisions.id, { onDelete: "restrict" }),
  componentKey: text("component_key").notNull(),
  configuration: jsonb("configuration").notNull(),
  ownerTarget: text("owner_target").notNull(),
  deliveryMode: text("delivery_mode").notNull(),
  externalBindingId: varchar("external_binding_id")
    .references(() => catalogExternalBindings.id, { onDelete: "restrict" }),
  contentHash: text("content_hash").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_technical_components_key_uniq").on(t.technicalRevisionId, t.componentKey),
  unique("catalog_technical_components_writer_uniq")
    .on(t.technicalRevisionId, t.componentKey, t.ownerTarget, t.deliveryMode),
  check("catalog_technical_components_owner_chk",
    sql`${t.ownerTarget} IN ('technical_catalog','boss','direct_ocs','direct_hss','direct_other')`),
  check("catalog_technical_components_delivery_chk",
    sql`${t.deliveryMode} IN ('internal_snapshot','boss_characteristic','direct_api','unbound')`),
]);

export const catalogPlanLineage = pgTable("catalog_plan_lineage", {
  planId: varchar("plan_id").primaryKey().references(() => plans.id, { onDelete: "cascade" }),
  commercialRevisionId: varchar("commercial_revision_id").notNull()
    .references(() => catalogCommercialTemplateRevisions.id, { onDelete: "restrict" }),
  technicalRevisionId: varchar("technical_revision_id").notNull()
    .references(() => catalogTechnicalTemplateRevisions.id, { onDelete: "restrict" }),
  compatibilityMappingId: varchar("compatibility_mapping_id").notNull()
    .references(() => catalogCompatibilityMappings.id, { onDelete: "restrict" }),
  parentPlanId: varchar("parent_plan_id").references(() => plans.id, { onDelete: "restrict" }),
  rootPlanId: varchar("root_plan_id").notNull().references(() => plans.id, { onDelete: "restrict" }),
  lineageDepth: integer("lineage_depth").notNull().default(0),
  forkReason: text("fork_reason"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  check("catalog_plan_lineage_depth_chk", sql`${t.lineageDepth} >= 0`),
]);

export const captivePortalSettingsAudit = pgTable("captive_portal_settings_audit", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  settingsId: varchar("settings_id").references(() => captivePortalSettings.id, { onDelete: "set null" }),
  brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
  environment: text("environment").notNull(),
  version: integer("version").notNull(),
  action: text("action").notNull().default("update"),
  snapshot: jsonb("snapshot").$type<CaptivePortalPolicy>().notNull(),
  changedByUserId: varchar("changed_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => [
  index("captive_portal_settings_audit_scope_idx").on(table.brandId, table.environment, table.createdAt),
  unique("captive_portal_settings_audit_version_uniq").on(table.brandId, table.environment, table.version),
  check("captive_portal_settings_audit_environment_chk", sql`${table.environment} IN ('staging','production')`),
  check("captive_portal_settings_audit_version_chk", sql`${table.version} > 0`),
  check("captive_portal_settings_audit_action_chk", sql`${table.action} IN ('create','update')`),
]);

export const catalogFulfillmentIntegrityCheckpoints = pgTable("catalog_fulfillment_integrity_checkpoints", {
  brandId: varchar("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
  environment: text("environment").notNull(),
  cursorCommercialRevisionId: varchar("cursor_commercial_revision_id")
    .references(() => catalogCommercialTemplateRevisions.id, { onDelete: "set null" }),
  generation: integer("generation").notNull().default(0),
  lastCompletedAt: timestamp("last_completed_at"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  unique("catalog_fulfillment_integrity_checkpoint_uniq").on(t.brandId, t.environment),
  check("catalog_fulfillment_integrity_checkpoint_environment_chk",
    sql`${t.environment} IN ('staging','production')`),
  check("catalog_fulfillment_integrity_checkpoint_generation_chk", sql`${t.generation} >= 0`),
]);

export type CatalogFulfillmentIntegrityCheckpoint =
  typeof catalogFulfillmentIntegrityCheckpoints.$inferSelect;

export const observabilityEvidenceSnapshots = pgTable("observability_evidence_snapshots", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  evidenceVersion: text("evidence_version").notNull(),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "restrict" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "restrict" }),
  payload: jsonb("payload").notNull(),
  restrictedConsumerContext: boolean("restricted_consumer_context").notNull().default(false),
  membershipSnapshotId: text("membership_snapshot_id"),
  membershipSourceId: varchar("membership_source_id").references(() => dataSources.id, { onDelete: "restrict" }),
  membershipCapturedAt: timestamp("membership_captured_at", { withTimezone: true }),
  createdByUserId: varchar("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertCaptivePortalSettingsSchema = createInsertSchema(captivePortalSettings).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
} as any);

export type InsertCaptivePortalSettingsAudit = z.infer<typeof insertCaptivePortalSettingsAuditSchema>;

export type CaptivePortalSettingsAudit = typeof captivePortalSettingsAudit.$inferSelect;

export type InsertCaptivePortalSettings = z.infer<typeof insertCaptivePortalSettingsSchema>;

export type CaptivePortalSettingsRow = typeof captivePortalSettings.$inferSelect;

export const insertCaptivePortalSettingsAuditSchema = createInsertSchema(captivePortalSettingsAudit).omit({
  id: true,
  createdAt: true,
} as any);

export const observabilityReports = pgTable("observability_reports", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  reportType: text("report_type").notNull(),
  definition: jsonb("definition").notNull(),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "restrict" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "restrict" }),
  createdByUserId: varchar("created_by_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const observabilitySegments = pgTable("observability_segments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "restrict" }),
  brandId: varchar("brand_id").references(() => brands.id, { onDelete: "restrict" }),
  environment: text("environment"),
  filters: jsonb("filters").notNull(),
  createdByUserId: varchar("created_by_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const observabilityIdentityCrosswalks = pgTable("observability_identity_crosswalks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sourceId: varchar("source_id").notNull().references(() => dataSources.id, { onDelete: "restrict" }),
  sourceSubjectReference: text("source_subject_reference").notNull(),
  sourceAuthorizerId: text("source_authorizer_id").notNull(),
  canonicalAccountId: varchar("canonical_account_id").notNull().references(() => organizations.id, { onDelete: "restrict" }),
  canonicalUserId: varchar("canonical_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  canonicalLineAssignmentId: varchar("canonical_line_assignment_id").notNull(),
  canonicalSubscriptionId: integer("canonical_subscription_id").notNull(),
  canonicalBrandId: varchar("canonical_brand_id").notNull().references(() => brands.id, { onDelete: "restrict" }),
  environment: text("environment").notNull(),
  attributionStatus: text("attribution_status").notNull().default("verified"),
  provenance: text("provenance").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
  validUntil: timestamp("valid_until", { withTimezone: true }).notNull(),
  lastObservedAt: timestamp("last_observed_at", { withTimezone: true }),
  registeredByUserId: varchar("registered_by_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  sourceSubject: uniqueIndex("observability_identity_crosswalk_source_subject_uniq").on(table.sourceId, table.sourceSubjectReference),
  scope: index("observability_identity_crosswalk_scope_idx").on(table.sourceId, table.canonicalAccountId, table.canonicalBrandId, table.environment, table.validUntil),
}));

export const observabilityIdentitySourceAuthorizers = pgTable("observability_identity_source_authorizers", {
  sourceId: varchar("source_id").primaryKey().references(() => dataSources.id, { onDelete: "restrict" }),
  sourceAuthorizerId: text("source_authorizer_id").notNull(),
  provenance: text("provenance").notNull(),
  registeredByUserId: varchar("registered_by_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  registeredAt: timestamp("registered_at", { withTimezone: true }).notNull().defaultNow(),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
});

// Task #881. Managed schema source; migrations/0031_auto_reload.sql provides
// the matching development migration. There is deliberately no startup DDL.
export const autoReloadPolicies = pgTable("auto_reload_policies", {
  userId: varchar("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  version: integer("version").notNull().default(1),
  enabled: boolean("enabled").notNull().default(true),
  thresholdPercent: integer("threshold_percent").notNull().default(20),
  maxReloads: integer("max_reloads"),
  maxSpendMinor: integer("max_spend_minor"),
  resetPeriod: text("reset_period").notNull().default("month"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  versionCheck: check("auto_reload_policies_version_check", sql`${table.version} > 0`),
  thresholdCheck: check("auto_reload_policies_threshold_percent_check", sql`${table.thresholdPercent} IN (10,20,30)`),
  reloadsCheck: check("auto_reload_policies_max_reloads_check", sql`${table.maxReloads} > 0`),
  spendCheck: check("auto_reload_policies_max_spend_minor_check", sql`${table.maxSpendMinor} > 0`),
  periodCheck: check("auto_reload_policies_reset_period_check", sql`${table.resetPeriod} IN ('day','month')`),
}));

export const autoReloadPolicyAudit = pgTable("auto_reload_policy_audit", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  actorId: varchar("actor_id").notNull().references(() => users.id),
  change: jsonb("change").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  revision: unique("auto_reload_policy_audit_user_id_version_key").on(table.userId, table.version),
}));

export const autoReloadFixtureBalances = pgTable("auto_reload_fixture_balances", {
  lineKey: varchar("line_key").primaryKey().references(() => oxioLines.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  environment: text("environment").notNull(),
  brandId: text("brand_id").notNull(),
  sequence: bigint("sequence", { mode: "number" }).notNull(),
  allocationKey: text("allocation_key").notNull(),
  remainingPercent: decimal("remaining_percent").notNull(),
  usable: boolean("usable").notNull(),
  observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  environmentCheck: check("auto_reload_fixture_balances_environment_check", sql`${table.environment} IN ('staging','production')`),
  sequenceCheck: check("auto_reload_fixture_balances_sequence_check", sql`${table.sequence} > 0`),
  remainingCheck: check("auto_reload_fixture_balances_remaining_percent_check", sql`${table.remainingPercent} BETWEEN 0 AND 100`),
}));

export const autoReloadInbox = pgTable("auto_reload_inbox", {
  id: uuid("id").primaryKey(),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  lineKey: varchar("line_key").notNull().references(() => oxioLines.id, { onDelete: "cascade" }),
  environment: text("environment").notNull(),
  brandId: text("brand_id").notNull(),
  deliveryKey: text("delivery_key").notNull(),
  payloadHash: text("payload_hash").notNull(),
  sequence: bigint("sequence", { mode: "number" }).notNull(),
  status: text("status").notNull().default("queued"),
  reason: text("reason"),
  attempts: integer("attempts").notNull().default(0),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  delivery: unique("auto_reload_inbox_environment_brand_id_delivery_key_key").on(table.environment, table.brandId, table.deliveryKey),
  queue: index("auto_reload_inbox_queue_idx").on(table.status, table.availableAt),
  statusCheck: check("auto_reload_inbox_status_check", sql`${table.status} IN ('queued','processing','processed','failed')`),
}));

export const autoReloadEpisodes = pgTable("auto_reload_episodes", {
  lineKey: varchar("line_key").primaryKey().references(() => oxioLines.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  generation: integer("generation").notNull().default(1),
  armed: boolean("armed").notNull().default(true),
  allocationKey: text("allocation_key"),
  lastSequence: bigint("last_sequence", { mode: "number" }).notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const autoReloadIntents = pgTable("auto_reload_intents", {
  id: uuid("id").primaryKey(),
  inboxId: uuid("inbox_id").notNull().references(() => autoReloadInbox.id),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  lineKey: varchar("line_key").notNull().references(() => oxioLines.id, { onDelete: "cascade" }),
  planId: varchar("plan_id").notNull().references(() => plans.id),
  generation: integer("generation").notNull(),
  policyVersion: integer("policy_version").notNull(),
  status: text("status").notNull(),
  reason: text("reason"),
  priceMinor: integer("price_minor").notNull(),
  currency: text("currency").notNull(),
  paymentMode: text("payment_mode").notNull().default("test"),
  carrierMode: text("carrier_mode").notNull().default("simulated"),
  subscriptionId: integer("subscription_id"),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  episode: unique("auto_reload_intents_line_key_generation_key").on(table.lineKey, table.generation),
  owner: index("auto_reload_intents_owner_idx").on(table.userId, table.createdAt.desc()),
  statusCheck: check("auto_reload_intents_status_check", sql`${table.status} IN ('reserved','submitted','simulated','pending_reconciliation','failed','paused','limit_reached')`),
  priceCheck: check("auto_reload_intents_price_minor_check", sql`${table.priceMinor} >= 0`),
  paymentCheck: check("auto_reload_intents_payment_mode_check", sql`${table.paymentMode} = 'test'`),
  carrierCheck: check("auto_reload_intents_carrier_mode_check", sql`${table.carrierMode} = 'simulated'`),
}));

export const autoReloadFixtureFulfillments = pgTable("auto_reload_fixture_fulfillments", {
  intentId: uuid("intent_id").primaryKey().references(() => autoReloadIntents.id, { onDelete: "cascade" }),
  submitted: boolean("submitted").notNull().default(false),
  confirmed: boolean("confirmed").notNull().default(false),
  reloadGB: integer("reload_gb").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  reloadCheck: check("auto_reload_fixture_fulfillments_reload_gb_check", sql`${table.reloadGB} = 1`),
}));

// Live carrier authorization is isolated from every simulated reload ledger.
export const autoReloadLiveRuns = pgTable("auto_reload_live_runs", {
  slot: integer("slot").primaryKey().default(1),
  testKey: uuid("test_key").notNull().unique(),
  brandId: text("brand_id").notNull(),
  triggerId: text("trigger_id").notNull(),
  usageTriggerId: text("usage_trigger_id").notNull(),
  authorizationSource: text("authorization_source").notNull().default("deployment_owner_explicit"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  startupEvaluatedAt: timestamp("startup_evaluated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => ({
  slotCheck: check("auto_reload_live_runs_slot_check", sql`${t.slot}>0`),
  sourceCheck: check("auto_reload_live_runs_authorization_source_check", sql`${t.authorizationSource}='deployment_owner_explicit'`),
}));
export const autoReloadBrandSettings = pgTable("auto_reload_brand_settings", {
  scopeId: text("scope_id").primaryKey(),
  localBrandId: varchar("local_brand_id").references(() => brands.id, { onDelete: "restrict" }),
  environment: text("environment").notNull().default("production"),
  enabled: boolean("enabled").notNull().default(true),
  version: integer("version").notNull().default(1),
  carrierBrandId: text("carrier_brand_id"),
  triggerId: text("trigger_id"),
  usageTriggerId: text("usage_trigger_id"),
  runKey: uuid("run_key").notNull().defaultRandom().unique(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: varchar("updated_by").references(() => users.id),
}, t => ({
  environmentCheck: check("auto_reload_brand_settings_environment_check", sql`${t.environment} IN ('staging','production')`),
  versionCheck: check("auto_reload_brand_settings_version_check", sql`${t.version}>0`),
}));
export const autoReloadLiveItems = pgTable("auto_reload_live_items", {
  id: uuid("id").primaryKey(),
  testKey: uuid("test_key").notNull().references(() => autoReloadLiveRuns.testKey),
  lineId: varchar("line_id").notNull(),
  userId: varchar("user_id").notNull(),
  carrierLineId: text("carrier_line_id").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  state: text("state").notNull().default("eligible"),
  reason: text("reason"),
  episode: integer("episode").notNull().default(1),
  armed: boolean("armed").notNull().default(true),
  requestedSeq: integer("requested_seq").notNull().default(0),
  processedSeq: integer("processed_seq").notNull().default(0),
  lastSource: text("last_source"),
  lastCallbackAt: timestamp("last_callback_at", { withTimezone: true }),
  lastEvaluationAt: timestamp("last_evaluation_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => ({
  scopedLine: unique("auto_reload_live_items_test_key_line_id_key").on(t.testKey, t.lineId),
  episodeCheck: check("auto_reload_live_items_episode_check", sql`${t.episode}>0`),
}));
export const autoReloadLiveAttempts = pgTable("auto_reload_live_attempts", {
  id: uuid("id").primaryKey(),
  itemId: uuid("item_id").notNull().references(() => autoReloadLiveItems.id),
  episode: integer("episode").notNull(),
  intentId: text("intent_id").notNull().unique(),
  state: text("state").notNull().default("helper_started"),
  helperStartedAt: timestamp("helper_started_at", { withTimezone: true }).notNull().defaultNow(),
  source: text("source").notNull(),
  beforeIds: jsonb("before_ids").notNull(),
  purchasedIds: jsonb("purchased_ids").notNull().default(sql`'[]'::jsonb`),
  amount: text("amount").notNull(),
  currency: text("currency").notNull(),
  subscriptionId: integer("subscription_id"),
  orderId: integer("order_id"),
  notificationConfirmed: boolean("notification_confirmed").notNull().default(false),
  nextReconcileAt: timestamp("next_reconcile_at", { withTimezone: true }).notNull().defaultNow(),
}, t => ({
  episode: unique("auto_reload_live_attempts_item_id_episode_key").on(t.itemId, t.episode),
  episodeCheck: check("auto_reload_live_attempts_episode_check", sql`${t.episode}>0`),
  stateCheck: check("auto_reload_live_attempts_state_check", sql`${t.state} IN ('helper_started','pending_reconciliation','completed','not_submitted')`),
  sourceCheck: check("auto_reload_live_attempts_source_check", sql`${t.source} IN ('startup','manual','callback')`),
}));
export const autoReloadLiveWakeups = pgTable("auto_reload_live_wakeups", {
  itemId: uuid("item_id").notNull().references(() => autoReloadLiveItems.id),
  eventHash: text("event_hash").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
}, t => ({ pk: primaryKey({ columns: [t.itemId, t.eventHash] }) }));

// ---------------------------------------------------------------------------
// Managed Clerk identity mapping (authentication migration).
//
// Clerk authenticates people; the application authorizes them. A Clerk user
// (`subject`) is bound to exactly one stable local `users.id` per identity
// store (`issuer` — Development and Production are separate Clerk instances).
// Nothing in a session token, an email change or client metadata may move an
// established binding: the (issuer, subject) pair is unique and a local user
// has at most one active binding per issuer. Revoked bindings are retained as
// audit history (revoked_at) and never reused for authentication.
// ---------------------------------------------------------------------------
export const authIdentities = pgTable("auth_identities", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  provider: text("provider").notNull().default("clerk"),
  issuer: text("issuer").notNull(),
  subject: text("subject").notNull(),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // Verified primary email observed from the identity provider at bind time
  // (informational — never used to re-resolve the binding).
  verifiedEmail: text("verified_email"),
  // How the binding was established: "first_login" (verified sign-in matched an
  // eligible legacy account), "invite" (application invitation accepted),
  // "owner_relink" (unrestricted Owner approved a protected relink),
  // "migration" (operator-driven reconciliation).
  linkedVia: text("linked_via").notNull(),
  linkedByUserId: varchar("linked_by_user_id"),
  linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedReason: text("revoked_reason"),
}, (t) => ({
  issuerSubject: unique("auth_identities_issuer_subject_key").on(t.issuer, t.subject),
  userIdx: index("auth_identities_user_id_idx").on(t.userId),
  linkedViaCheck: check(
    "auth_identities_linked_via_check",
    sql`${t.linkedVia} IN ('first_login','invite','owner_relink','migration')`,
  ),
}));
export type AuthIdentity = typeof authIdentities.$inferSelect;

// Explicit legacy population eligible to claim their existing account on first
// verified Clerk sign-in. Populated by the operator-run reconciliation CLI
// (scripts/clerk-identity-migration.ts), never inferred at request time: an
// account that is not in the cohort (or whose cohort entry was consumed or
// withdrawn) cannot be claimed through an email match alone.
export const authSigninCohort = pgTable("auth_signin_cohort", {
  issuer: text("issuer").notNull(),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // Lower-cased email snapshot at enrolment time; the claim requires the
  // verified provider email to equal this value exactly.
  emailLower: text("email_lower").notNull(),
  enrolledAt: timestamp("enrolled_at", { withTimezone: true }).notNull().defaultNow(),
  enrolledBy: text("enrolled_by").notNull(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  withdrawnReason: text("withdrawn_reason"),
}, (t) => ({
  pk: primaryKey({ columns: [t.issuer, t.userId] }),
  emailIdx: index("auth_signin_cohort_email_idx").on(t.issuer, t.emailLower),
}));
export type AuthSigninCohortEntry = typeof authSigninCohort.$inferSelect;

// Subscriber identity is not a wholesale or administrative permission.
export const subscriberPortalBrands = pgTable('subscriber_portal_brands', {
  brandId: varchar('brand_id').primaryKey().references(() => brands.id, {onDelete:'restrict'}),
  organizationId: varchar('organization_id').references(() => organizations.id, {onDelete:'restrict'}),
  builtin: text('builtin').unique(), launched: boolean('launched').notNull().default(false),
  features: jsonb('features').notNull().default({network:true,user360:true}),
  templateIds: text('template_ids').array(), checkoutMode: text('checkout_mode').notNull().default('off'),
}, t => [check('portal_builtin', sql`${t.builtin} IN ('oxio','dot')`), check('portal_mode', sql`${t.checkoutMode} IN ('off','test','live')`),check('portal_dot_prelaunch', sql`${t.builtin} IS DISTINCT FROM 'dot' OR (NOT ${t.launched} AND ${t.checkoutMode} <> 'live')`)]);
export const subscriberPortalAliases = pgTable('subscriber_portal_aliases', {
  brandId: varchar('brand_id').primaryKey().references(() => brands.id,{onDelete:'restrict'}),
  canonicalId: varchar('canonical_id').notNull().references(() => subscriberPortalBrands.brandId,{onDelete:'restrict'}),
  organizationId: varchar('organization_id').notNull().references(() => organizations.id,{onDelete:'restrict'}),
});
export const subscriberPortalAccounts = pgTable('subscriber_portal_accounts', {
  userId: varchar('user_id').primaryKey().references(() => users.id,{onDelete:'cascade'}),
  brandId: varchar('brand_id').notNull().references(() => brands.id,{onDelete:'restrict'}),
});

export const SYSTEM_BRANDING_SLOTS = ["full_light", "full_dark", "icon_light", "icon_dark"] as const;
export type SystemBrandingSlot = (typeof SYSTEM_BRANDING_SLOTS)[number];

export const systemBrandingLogos = pgTable(
  "system_branding_logos",
  {
    slot: text("slot").primaryKey(),
    mimeType: text("mime_type").notNull(),
    originalFilename: text("original_filename").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    content: customType<{ data: Buffer; notNull: true; default: false }>({
      dataType() {
        return "bytea";
      },
    })("content").notNull(),
    sha256: text("sha256").notNull(),
    updatedBy: varchar("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("system_branding_slot_check", sql`${t.slot} IN ('full_light', 'full_dark', 'icon_light', 'icon_dark')`),
    check("system_branding_size_check", sql`${t.sizeBytes} > 0`),
  ],
);
export type SystemBrandingLogo = typeof systemBrandingLogos.$inferSelect;

