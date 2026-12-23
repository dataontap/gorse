BEGIN;
CREATE TABLE IF NOT EXISTS dot_inbox_claims (
 thread text PRIMARY KEY, actor varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS dot_inbox_rules (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, body text NOT NULL,
 scope text NOT NULL, enabled boolean NOT NULL DEFAULT false, editor varchar NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS dot_one_rule ON dot_inbox_rules(scope) WHERE enabled;
CREATE TABLE IF NOT EXISTS dot_inbox_actions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor varchar NOT NULL, action text NOT NULL,
 target text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
-- Email threads have no account foreign key. Never infer membership from mail headers.
CREATE TABLE IF NOT EXISTS dot_inbox_mail (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), thread text NOT NULL, ticket_id int REFERENCES support_tickets ON DELETE CASCADE,
 comment_id int REFERENCES ticket_comments ON DELETE CASCADE, actor varchar, address text NOT NULL,
 subject text NOT NULL, body text NOT NULL, message_ref text, parent_ref text, provider_id text UNIQUE,
 direction text NOT NULL CHECK(direction IN ('in','out')), automated boolean NOT NULL DEFAULT false,
 state text NOT NULL, attempts int NOT NULL DEFAULT 0, attempted_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((ticket_id IS NULL AND thread LIKE 'email:%') OR (ticket_id IS NOT NULL AND direction='out' AND thread='app:'||ticket_id))
);
CREATE INDEX IF NOT EXISTS dot_mail_thread ON dot_inbox_mail(thread,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS dot_inbound_ref ON dot_inbox_mail(address,message_ref) WHERE direction='in';
CREATE UNIQUE INDEX IF NOT EXISTS dot_ack_once ON dot_inbox_mail(thread) WHERE direction='out' AND automated;
CREATE TABLE IF NOT EXISTS dot_inbox_attempts (
 mail_id uuid REFERENCES dot_inbox_mail ON DELETE CASCADE, attempt int, actor varchar NOT NULL,
 state text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(mail_id,attempt)
);
COMMIT;
