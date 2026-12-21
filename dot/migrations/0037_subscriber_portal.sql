-- Development schema only. No ownership, grants, subscriptions or carrier IDs change.
CREATE TABLE IF NOT EXISTS subscriber_portal_brands (
 brand_id varchar PRIMARY KEY REFERENCES brands(id) ON DELETE RESTRICT,
 organization_id varchar REFERENCES organizations(id) ON DELETE RESTRICT,
 builtin text UNIQUE CHECK (builtin IN ('oxio','dot')),
 launched boolean NOT NULL DEFAULT false,
 features jsonb NOT NULL DEFAULT '{"network":true,"user360":true}',
 template_ids text[], checkout_mode text NOT NULL DEFAULT 'off' CHECK(checkout_mode IN ('off','test','live')),
 CHECK (builtin IS DISTINCT FROM 'dot' OR (NOT launched AND checkout_mode <> 'live'))
);
CREATE TABLE IF NOT EXISTS subscriber_portal_aliases (
 brand_id varchar PRIMARY KEY REFERENCES brands(id) ON DELETE RESTRICT,
 canonical_id varchar NOT NULL REFERENCES subscriber_portal_brands(brand_id) ON DELETE RESTRICT,
 organization_id varchar NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS subscriber_portal_accounts (
 user_id varchar PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 brand_id varchar NOT NULL REFERENCES brands(id) ON DELETE RESTRICT
);
