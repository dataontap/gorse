-- Apply to development; managed Publish carries the schema change to production.
-- Existing dates, statuses and outbound scheduling links are preserved.
ALTER TABLE connectivity_events ALTER COLUMN schedule_start DROP NOT NULL;
