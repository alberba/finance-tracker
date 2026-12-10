-- Drop columns that no code reads any more: the legacy-owner flag on users
-- and the billing day subscriptions kept only to recover pre-start-date rows.
ALTER TABLE users DROP COLUMN is_legacy_owner;--> statement-breakpoint
ALTER TABLE subscriptions DROP COLUMN billing_day;
