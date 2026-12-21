CREATE TABLE "api_call_logs" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar,
	"organization_id" varchar,
	"brand_id" varchar,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"status_code" integer NOT NULL,
	"duration" integer NOT NULL,
	"is_success" boolean NOT NULL,
	"error_type" text,
	"error_message" text,
	"request_body" jsonb,
	"response_body" jsonb,
	"ip_address" text,
	"country" text,
	"country_code" text,
	"city" text,
	"region" text,
	"latitude" numeric(10, 6),
	"longitude" numeric(10, 6),
	"user_agent" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "brands" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_uid" varchar DEFAULT gen_random_uuid(),
	"organization_id" varchar,
	"name" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'active',
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "cms_article_versions" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"article_id" varchar NOT NULL,
	"version_number" integer NOT NULL,
	"title" text NOT NULL,
	"summary" text,
	"content" text NOT NULL,
	"audience_role" text NOT NULL,
	"category" text NOT NULL,
	"tags" text[],
	"change_summary" text,
	"gcp_doc_snapshot_path" text,
	"notebook_lm_asset_id" varchar,
	"created_by" varchar NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "cms_articles" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"summary" text,
	"content" text NOT NULL,
	"audience_role" text NOT NULL,
	"category" text NOT NULL,
	"tags" text[],
	"status" text DEFAULT 'draft' NOT NULL,
	"current_version" integer DEFAULT 1,
	"published_at" timestamp,
	"published_by" varchar,
	"gcp_doc_id" text,
	"gcp_storage_path" text,
	"created_by" varchar NOT NULL,
	"updated_by" varchar,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "cms_assets" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"article_id" varchar,
	"name" text NOT NULL,
	"description" text,
	"type" text NOT NULL,
	"mime_type" text NOT NULL,
	"file_size" integer,
	"gcp_storage_uri" text NOT NULL,
	"gcp_signed_url" text,
	"signed_url_expiry" timestamp,
	"checksum" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"uploaded_by" varchar NOT NULL,
	"approved_by" varchar,
	"approved_at" timestamp,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "cms_audit_log" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" varchar NOT NULL,
	"action" text NOT NULL,
	"actor_id" varchar NOT NULL,
	"actor_name" text,
	"actor_role" text,
	"changes_before" jsonb,
	"changes_after" jsonb,
	"metadata" jsonb,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "cms_workflows" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"article_id" varchar NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"assigned_to" varchar,
	"submitted_at" timestamp,
	"reviewed_at" timestamp,
	"due_date" timestamp,
	"submission_notes" text,
	"review_notes" text,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "data_source_logs" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"data_source_id" varchar NOT NULL,
	"status" text NOT NULL,
	"records_processed" integer DEFAULT 0,
	"records_failed" integer DEFAULT 0,
	"error_message" text,
	"execution_time" integer,
	"payload" jsonb,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "data_sources" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"source_type" text NOT NULL,
	"organization_id" varchar,
	"endpoint" text,
	"auth_type" text,
	"auth_config" jsonb,
	"data_format" text DEFAULT 'json',
	"data_mapping" jsonb,
	"polling_interval" integer,
	"last_polled_at" timestamp,
	"status" text DEFAULT 'active',
	"is_enabled" boolean DEFAULT true,
	"last_sync_at" timestamp,
	"last_error" text,
	"error_count" integer DEFAULT 0,
	"success_count" integer DEFAULT 0,
	"tags" jsonb,
	"metadata" jsonb,
	"created_by" varchar,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "demo_users" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" integer NOT NULL,
	"user_id" varchar,
	"demo_user_name" text NOT NULL,
	"demo_user_email" text,
	"phone_number" text,
	"status" text DEFAULT 'active',
	"usage_data" jsonb,
	"notes" text,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "matrixx_service_configs" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" integer NOT NULL,
	"config_name" text NOT NULL,
	"config_data" jsonb NOT NULL,
	"status" text DEFAULT 'setup' NOT NULL,
	"setup_notes" text,
	"test_results" jsonb,
	"step1_config" jsonb,
	"step1_status" text DEFAULT 'pending',
	"step1_response" jsonb,
	"step2_config" jsonb,
	"step2_status" text DEFAULT 'pending',
	"step2_response" jsonb,
	"step3_config" jsonb,
	"step3_status" text DEFAULT 'pending',
	"step3_response" jsonb,
	"deployed_at" timestamp,
	"deployed_by" varchar,
	"created_by" varchar,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "network_sessions" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" varchar,
	"brand_id" varchar,
	"user_id" varchar,
	"data_source_id" varchar,
	"session_id" text NOT NULL,
	"network_type" text NOT NULL,
	"network_operator" text,
	"start_time" timestamp NOT NULL,
	"end_time" timestamp,
	"duration" integer,
	"data_used" numeric(15, 6),
	"average_speed" numeric(10, 2),
	"peak_speed" numeric(10, 2),
	"average_latency" numeric(10, 2),
	"packet_loss" numeric(5, 2),
	"signal_strength" integer,
	"is_available" boolean DEFAULT true,
	"disconnection_count" integer DEFAULT 0,
	"location" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "organization_stats" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" varchar NOT NULL,
	"period_start" timestamp NOT NULL,
	"period_end" timestamp NOT NULL,
	"total_active_users" integer DEFAULT 0,
	"new_users" integer DEFAULT 0,
	"churned_users" integer DEFAULT 0,
	"churn_rate" numeric(5, 2),
	"average_network_speed" numeric(10, 2),
	"average_latency" numeric(10, 2),
	"network_availability" numeric(5, 2),
	"time_4g" integer DEFAULT 0,
	"time_5g" integer DEFAULT 0,
	"data_4g" numeric(15, 6) DEFAULT '0',
	"data_5g" numeric(15, 6) DEFAULT '0',
	"total_sessions" integer DEFAULT 0,
	"successful_sessions" integer DEFAULT 0,
	"failed_sessions" integer DEFAULT 0,
	"average_session_duration" integer DEFAULT 0,
	"total_data_usage" numeric(15, 6) DEFAULT '0',
	"total_voice_minutes" integer DEFAULT 0,
	"total_sms_count" integer DEFAULT 0,
	"esim_activated" integer DEFAULT 0,
	"esim_deactivated" integer DEFAULT 0,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_uid" varchar DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'active',
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_uid" varchar DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"description" text,
	"eligibility" text NOT NULL,
	"max_pooled_lines" integer,
	"max_shared_lines" integer,
	"external_sku" text,
	"country" text NOT NULL,
	"fcc_unique_plan_id" text,
	"plan_class" text NOT NULL,
	"recurrence" text NOT NULL,
	"duration" text NOT NULL,
	"custom_duration" integer,
	"enable_roaming" boolean DEFAULT false,
	"grace_period_type" text DEFAULT '1Day',
	"custom_grace_period" integer,
	"webhook_url" text,
	"grace_actions" jsonb,
	"expiry_actions" jsonb,
	"general_data_amount" integer,
	"general_data_unit" text DEFAULT 'GB',
	"enable_hotspot" boolean DEFAULT false,
	"enable_data_sharing" boolean DEFAULT false,
	"fup_threshold" integer,
	"fup_speed" text,
	"overage_charges" numeric(10, 4),
	"data_blocks" jsonb,
	"traffic_labels" jsonb,
	"voice_type" text,
	"voice_minutes" integer,
	"voice_overage_rate" numeric(10, 4),
	"voice_fup_threshold" integer,
	"voice_fup_action" text,
	"mark_voice_unlimited" boolean DEFAULT false,
	"enable_voicemail" boolean DEFAULT false,
	"voicemail_storage_duration" integer,
	"voicemail_max_duration" integer,
	"voicemail_transcription" boolean DEFAULT false,
	"voicemail_notification" boolean DEFAULT false,
	"voicemail_apply_in_roaming" boolean DEFAULT false,
	"sms_type" text,
	"sms_count" integer,
	"sms_overage_rate" numeric(10, 4),
	"mark_sms_unlimited" boolean DEFAULT false,
	"enable_idd" boolean DEFAULT false,
	"idd_zones" jsonb,
	"idd_rate" numeric(10, 4),
	"idd_minutes" integer,
	"idd_overage_policy" text,
	"idd_overage_rate" numeric(10, 4),
	"roaming_type" text,
	"roaming_countries" jsonb,
	"roaming_networks" jsonb,
	"roaming_hotspot" boolean DEFAULT false,
	"roaming_fup" integer,
	"send_welcome_sms" boolean DEFAULT false,
	"welcome_sms_message" text,
	"send_pricing_sms" boolean DEFAULT false,
	"pricing_sms_message" text,
	"rlh_enabled" boolean DEFAULT false,
	"daily_data_limit" numeric(10, 2),
	"rlh_webhook_url" text,
	"rlh_track_talk_usage" boolean DEFAULT false,
	"rlh_track_text_usage" boolean DEFAULT false,
	"rlh_track_data_usage" boolean DEFAULT false,
	"rlh_usage_timeframe" text,
	"rlh_price_per_timeframe" numeric(10, 2),
	"payg_copy_talk" boolean DEFAULT false,
	"payg_copy_text" boolean DEFAULT false,
	"payg_copy_data" boolean DEFAULT false,
	"payg_talk_rate" numeric(10, 4),
	"payg_text_rate" numeric(10, 4),
	"payg_data_rate" numeric(10, 4),
	"qci_priority" integer DEFAULT 9,
	"network_slice" text,
	"apn_config" text,
	"price" numeric(10, 2) NOT NULL,
	"currency" text DEFAULT 'USD',
	"tax_included" boolean DEFAULT false,
	"data_tax_percent" integer DEFAULT 100,
	"voice_tax_percent" integer DEFAULT 0,
	"sms_tax_percent" integer DEFAULT 0,
	"telecom_taxes_included" boolean DEFAULT true,
	"channels" jsonb,
	"bill_on" text,
	"bill_to" text,
	"deployment_type" text,
	"scheduled_date" text,
	"enable_satellite" boolean DEFAULT false,
	"satellite_premium_required" boolean DEFAULT true,
	"satellite_premium_price" numeric(10, 2),
	"satellite_data_allowance" integer,
	"status" text DEFAULT 'draft',
	"user_id" varchar,
	"is_global" boolean DEFAULT false,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "roaming_countries_log" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action" text NOT NULL,
	"country_name" text NOT NULL,
	"country_id" varchar,
	"admin_user" text DEFAULT 'system',
	"changes" jsonb,
	"notes" text,
	"timestamp" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "supported_roaming_countries" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"country_name" text NOT NULL,
	"country_code" text,
	"is_active" boolean DEFAULT true,
	"description" text,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "supported_roaming_countries_country_name_unique" UNIQUE("country_name")
);
--> statement-breakpoint
CREATE TABLE "templates" (
	"id" serial PRIMARY KEY NOT NULL,
	"template_uid" varchar DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"description" text,
	"plan_data" json NOT NULL,
	"parent_template_id" integer,
	"associated_ids" jsonb,
	"is_global" boolean DEFAULT false,
	"user_id" varchar,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "user_activity_logs" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"organization_id" varchar,
	"brand_id" varchar,
	"action" text NOT NULL,
	"action_category" text NOT NULL,
	"description" text,
	"entity_type" text,
	"entity_id" varchar,
	"metadata" jsonb,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"profile_image" text,
	"role" text DEFAULT 'user' NOT NULL,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" varchar,
	"event_type" text NOT NULL,
	"event_subtype" text,
	"url" text NOT NULL,
	"description" text,
	"is_active" boolean DEFAULT true,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "api_call_logs" ADD CONSTRAINT "api_call_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_call_logs" ADD CONSTRAINT "api_call_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_call_logs" ADD CONSTRAINT "api_call_logs_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_article_versions" ADD CONSTRAINT "cms_article_versions_article_id_cms_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."cms_articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_article_versions" ADD CONSTRAINT "cms_article_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_articles" ADD CONSTRAINT "cms_articles_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_articles" ADD CONSTRAINT "cms_articles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_articles" ADD CONSTRAINT "cms_articles_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_assets" ADD CONSTRAINT "cms_assets_article_id_cms_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."cms_articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_assets" ADD CONSTRAINT "cms_assets_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_assets" ADD CONSTRAINT "cms_assets_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_audit_log" ADD CONSTRAINT "cms_audit_log_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_workflows" ADD CONSTRAINT "cms_workflows_article_id_cms_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."cms_articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_workflows" ADD CONSTRAINT "cms_workflows_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_source_logs" ADD CONSTRAINT "data_source_logs_data_source_id_data_sources_id_fk" FOREIGN KEY ("data_source_id") REFERENCES "public"."data_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_sources" ADD CONSTRAINT "data_sources_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_sources" ADD CONSTRAINT "data_sources_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demo_users" ADD CONSTRAINT "demo_users_template_id_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demo_users" ADD CONSTRAINT "demo_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matrixx_service_configs" ADD CONSTRAINT "matrixx_service_configs_template_id_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matrixx_service_configs" ADD CONSTRAINT "matrixx_service_configs_deployed_by_users_id_fk" FOREIGN KEY ("deployed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matrixx_service_configs" ADD CONSTRAINT "matrixx_service_configs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "network_sessions" ADD CONSTRAINT "network_sessions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "network_sessions" ADD CONSTRAINT "network_sessions_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "network_sessions" ADD CONSTRAINT "network_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "network_sessions" ADD CONSTRAINT "network_sessions_data_source_id_data_sources_id_fk" FOREIGN KEY ("data_source_id") REFERENCES "public"."data_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_stats" ADD CONSTRAINT "organization_stats_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roaming_countries_log" ADD CONSTRAINT "roaming_countries_log_country_id_supported_roaming_countries_id_fk" FOREIGN KEY ("country_id") REFERENCES "public"."supported_roaming_countries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "templates" ADD CONSTRAINT "templates_parent_template_id_templates_id_fk" FOREIGN KEY ("parent_template_id") REFERENCES "public"."templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "templates" ADD CONSTRAINT "templates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_activity_logs" ADD CONSTRAINT "user_activity_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_activity_logs" ADD CONSTRAINT "user_activity_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_activity_logs" ADD CONSTRAINT "user_activity_logs_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE cascade ON UPDATE no action;