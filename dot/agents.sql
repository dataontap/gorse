-- Tables for the built-in AI agents. Safe to repeat. Apply as the database owner:
-- the live app's own role cannot create tables.
BEGIN;
CREATE TABLE IF NOT EXISTS subscriber_analytics_reports (
  month TEXT NOT NULL,
  brand_key TEXT NOT NULL DEFAULT 'all',
  is_demo INTEGER NOT NULL DEFAULT 0,
  metrics TEXT NOT NULL DEFAULT '{}',
  generated_at TIMESTAMP DEFAULT NOW() NOT NULL,
  PRIMARY KEY (month, brand_key)
);
CREATE TABLE IF NOT EXISTS ai_harness_sessions (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  messages TEXT NOT NULL DEFAULT '[]',
  created_at TIMESTAMP DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMP DEFAULT NOW() NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_harness_memory (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMP DEFAULT NOW() NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_harness_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  posture TEXT NOT NULL DEFAULT 'auto',
  updated_by TEXT,
  updated_at TIMESTAMP DEFAULT NOW() NOT NULL
);
CREATE TABLE IF NOT EXISTS lithelp_settings (
  user_id text PRIMARY KEY,
  voice_mode text NOT NULL DEFAULT 'dry',
  voice text NOT NULL DEFAULT 'aa_voice2',
  incoming_trigger text NOT NULL DEFAULT 'unanswered',
  incoming_action text NOT NULL DEFAULT 'take_message',
  greeting text NOT NULL DEFAULT '',
  instructions text NOT NULL DEFAULT '',
  forward_to text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lithelp_tasks (
  id serial PRIMARY KEY,
  user_id text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  recipient text,
  scheduled_at timestamptz,
  purpose text,
  recurrence text NOT NULL DEFAULT 'none',
  description text,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL,
  is_demo boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lithelp_reports (
  id serial PRIMARY KEY,
  task_id integer NOT NULL UNIQUE REFERENCES lithelp_tasks(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  source text NOT NULL,
  content jsonb NOT NULL,
  is_demo boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lithelp_demo_audio (
  id text PRIMARY KEY,
  cache_key text NOT NULL UNIQUE,
  mime text NOT NULL,
  audio bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_harness_sessions_user_idx ON ai_harness_sessions(user_id);
CREATE INDEX IF NOT EXISTS ai_harness_memory_user_idx ON ai_harness_memory(user_id);
CREATE INDEX IF NOT EXISTS lithelp_tasks_user_idx ON lithelp_tasks(user_id);
COMMIT;
