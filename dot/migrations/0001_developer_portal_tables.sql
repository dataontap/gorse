CREATE TABLE IF NOT EXISTS "developer_api_credentials" (
        "id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "brand_id" varchar NOT NULL,
        "environment" text DEFAULT 'sandbox' NOT NULL,
        "client_id" text DEFAULT '' NOT NULL,
        "client_secret" text DEFAULT '' NOT NULL,
        "api_key" text DEFAULT '' NOT NULL,
        "auth_token" text DEFAULT '' NOT NULL,
        "created_at" timestamp DEFAULT now(),
        "updated_at" timestamp DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "developer_test_checklists" (
        "id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "brand_id" varchar NOT NULL,
        "created_at" timestamp DEFAULT now(),
        "updated_at" timestamp DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "developer_test_cases" (
        "id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "checklist_id" varchar NOT NULL,
        "category" text NOT NULL,
        "name" text NOT NULL,
        "endpoint" text DEFAULT '' NOT NULL,
        "method" text DEFAULT '' NOT NULL,
        "expected_result" text DEFAULT '' NOT NULL,
        "status" text DEFAULT 'not_tested' NOT NULL,
        "last_tested_at" timestamp,
        "tester_notes" text DEFAULT ''
);

DO $$ BEGIN
        ALTER TABLE "developer_api_credentials" ADD CONSTRAINT "developer_api_credentials_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
        ALTER TABLE "developer_test_checklists" ADD CONSTRAINT "developer_test_checklists_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
        ALTER TABLE "developer_test_cases" ADD CONSTRAINT "developer_test_cases_checklist_id_developer_test_checklists_id_fk" FOREIGN KEY ("checklist_id") REFERENCES "developer_test_checklists"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
