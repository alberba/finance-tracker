-- Migración base (#615): el esquema completo y final en un solo fichero.
-- Sustituye a la cadena de migraciones anterior, cuyo esquema final reproduce
-- objeto a objeto (verificado contra sqlite_master antes de borrarla).
-- En producción no se aplica sobre una base con datos: la base existente se
-- marca como ya migrada a esta migración (ver el runbook en
-- docs/operations/self-hosting.md). El INSERT de auth_policy reproduce el
-- dato semilla que la cadena creaba al estrenar la tabla.
CREATE TABLE `user_identities` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider` text NOT NULL,
	`subject` text NOT NULL,
	`email` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `user_identities_user_id_idx` ON `user_identities` (`user_id`);
--> statement-breakpoint
CREATE TABLE `user_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`locale` text,
	`theme` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL, `stockevents_enabled` integer DEFAULT 0 NOT NULL, `stockevents_trades_to_cash` integer DEFAULT 0 NOT NULL, onboarding_presented INTEGER NOT NULL DEFAULT 0, onboarding_dismissed INTEGER NOT NULL DEFAULT 0, onboarding_completed INTEGER NOT NULL DEFAULT 0, dashboard_layout TEXT, onboarding_step INTEGER NOT NULL DEFAULT 0, tour_desktop_seen INTEGER NOT NULL DEFAULT 0, tour_mobile_seen INTEGER NOT NULL DEFAULT 0, investment_grouping TEXT,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_settings_user_id_unique` ON `user_settings` (`user_id`);
--> statement-breakpoint
CREATE INDEX `user_settings_user_id_idx` ON `user_settings` (`user_id`);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`display_name` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);
--> statement-breakpoint
CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`currency` text NOT NULL,
	`opening_balance_minor` integer NOT NULL,
	`is_archived` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `accounts_user_id_idx` ON `accounts` (`user_id`);
--> statement-breakpoint
CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL, `emoji` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `categories_user_id_idx` ON `categories` (`user_id`);
--> statement-breakpoint
CREATE INDEX `categories_user_id_kind_idx` ON `categories` (`user_id`,`kind`);
--> statement-breakpoint
CREATE TABLE `twr_liquidity_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `twr_liquidity_accounts_user_id_idx` ON `twr_liquidity_accounts` (`user_id`);
--> statement-breakpoint
CREATE TABLE `transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`category_id` text,
	`type` text NOT NULL,
	`date` text NOT NULL,
	`description` text,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL, `time` text, `declared` integer DEFAULT false NOT NULL, external_id TEXT, remote_operation TEXT, accounting_month INTEGER, destination_account_id TEXT REFERENCES accounts(id),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `transactions_user_id_idx` ON `transactions` (`user_id`);
--> statement-breakpoint
CREATE INDEX `transactions_user_id_date_idx` ON `transactions` (`user_id`,`date`);
--> statement-breakpoint
CREATE INDEX `transactions_user_id_account_id_date_idx` ON `transactions` (`user_id`,`account_id`,`date`);
--> statement-breakpoint
CREATE TABLE `recurring_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`account_id` text,
	`category_id` text,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`frequency` text NOT NULL,
	`next_run_date` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL, `interval` integer DEFAULT 1 NOT NULL, `start_date` text, `end_date` text, `last_execution_date` text, `symbol` text, `side` text, `units` text, `unit_price_minor` integer, `fee_minor` integer, `time` text, destination_account_id TEXT REFERENCES accounts(id),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `recurring_rules_user_id_idx` ON `recurring_rules` (`user_id`);
--> statement-breakpoint
CREATE INDEX `recurring_rules_user_id_status_next_run_date_idx` ON `recurring_rules` (`user_id`,`status`,`next_run_date`);
--> statement-breakpoint
CREATE TABLE `subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`category_id` text,
	`account_id` text,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`frequency` text NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL, `start_date` text, `next_charge_date` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `subscriptions_user_id_idx` ON `subscriptions` (`user_id`);
--> statement-breakpoint
CREATE TABLE `budget_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`category_id` text NOT NULL,
	`year` integer NOT NULL,
	`month` integer NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `budget_entries_user_id_idx` ON `budget_entries` (`user_id`);
--> statement-breakpoint
CREATE INDEX `budget_entries_user_id_year_month_idx` ON `budget_entries` (`user_id`,`year`,`month`);
--> statement-breakpoint
CREATE TABLE `goals` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`name` text NOT NULL,
	`target_year` integer,
	`target_amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL, category_id TEXT REFERENCES categories(id), target_month INTEGER, monthly_amount_minor INTEGER,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `goals_user_id_idx` ON `goals` (`user_id`);
--> statement-breakpoint
CREATE TABLE `contributions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`date` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`portfolio_date` text,
	`portfolio_value_minor` integer,
	`flow_minor` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `contributions_user_id_idx` ON `contributions` (`user_id`);
--> statement-breakpoint
CREATE INDEX `contributions_user_id_date_idx` ON `contributions` (`user_id`,`date`);
--> statement-breakpoint
CREATE TABLE `wealth_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`snapshot_date` text NOT NULL,
	`year` integer NOT NULL,
	`month` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `wealth_snapshots_user_id_idx` ON `wealth_snapshots` (`user_id`);
--> statement-breakpoint
CREATE INDEX `wealth_snapshots_user_id_snapshot_date_idx` ON `wealth_snapshots` (`user_id`,`snapshot_date`);
--> statement-breakpoint
CREATE TABLE `market_instruments` (
	`id` text PRIMARY KEY NOT NULL,
	`symbol` text NOT NULL,
	`normalized_symbol` text NOT NULL,
	`provider` text NOT NULL,
	`name` text,
	`asset_class` text,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `market_quotes` (
	`id` text PRIMARY KEY NOT NULL,
	`instrument_id` text NOT NULL,
	`price_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`quoted_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`instrument_id`) REFERENCES `market_instruments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `market_quotes_instrument_id_quoted_at_idx` ON `market_quotes` (`instrument_id`,`quoted_at`);
--> statement-breakpoint
CREATE TABLE `user_instruments` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`instrument_id` text NOT NULL,
	`category_id` text,
	`alias` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL, quote_config TEXT
  CHECK (quote_config IS NULL OR json_valid(quote_config)),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`instrument_id`) REFERENCES `market_instruments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `user_instruments_user_id_idx` ON `user_instruments` (`user_id`);
--> statement-breakpoint
CREATE TABLE `integration_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider` text NOT NULL,
	`ciphertext` text NOT NULL,
	`key_version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `integration_credentials_user_id_idx` ON `integration_credentials` (`user_id`);
--> statement-breakpoint
CREATE TABLE `stockevents_symbol_mappings` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`category_id` text,
	`stockevents_symbol` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL, `sync` integer DEFAULT 0 NOT NULL, `watchlist_id` text, `hidden` integer DEFAULT 0 NOT NULL, `version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `stockevents_symbol_mappings_user_id_idx` ON `stockevents_symbol_mappings` (`user_id`);
--> statement-breakpoint
CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`event_type` text NOT NULL,
	`entity_type` text,
	`entity_id` text,
	`metadata` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audit_events_user_id_idx` ON `audit_events` (`user_id`);
--> statement-breakpoint
CREATE INDEX `audit_events_user_id_created_at_idx` ON `audit_events` (`user_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `sync_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`revision` integer NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`change_type` text NOT NULL,
	`payload` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sync_changes_user_id_idx` ON `sync_changes` (`user_id`);
--> statement-breakpoint
CREATE INDEX `sync_changes_user_id_revision_idx` ON `sync_changes` (`user_id`,`revision`);
--> statement-breakpoint
CREATE TABLE `sync_commands` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`command_type` text NOT NULL,
	`payload` text NOT NULL,
	`status` text DEFAULT 'applied' NOT NULL,
	`result` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sync_commands_user_id_idx` ON `sync_commands` (`user_id`);
--> statement-breakpoint
CREATE INDEX `sync_commands_user_id_created_at_idx` ON `sync_commands` (`user_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `user_revisions` (
	`user_id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `user_revisions_user_id_idx` ON `user_revisions` (`user_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_identities_provider_subject_idx` ON `user_identities` (`provider`, `subject`);
--> statement-breakpoint
CREATE UNIQUE INDEX `budget_entries_user_id_category_year_month_idx` ON `budget_entries` (`user_id`, `category_id`, `year`, `month`);
--> statement-breakpoint
CREATE UNIQUE INDEX `goals_user_id_key_idx` ON `goals` (`user_id`, `key`);
--> statement-breakpoint
CREATE UNIQUE INDEX `wealth_snapshots_user_id_year_month_idx` ON `wealth_snapshots` (`user_id`, `year`, `month`);
--> statement-breakpoint
CREATE UNIQUE INDEX `integration_credentials_user_id_provider_idx` ON `integration_credentials` (`user_id`, `provider`);
--> statement-breakpoint
CREATE UNIQUE INDEX `stockevents_symbol_mappings_user_id_symbol_idx` ON `stockevents_symbol_mappings` (`user_id`, `stockevents_symbol`);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_instruments_user_id_instrument_id_idx` ON `user_instruments` (`user_id`, `instrument_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `market_instruments_provider_symbol_idx` ON `market_instruments` (`provider`, `normalized_symbol`);
--> statement-breakpoint
CREATE TABLE "investment_trade_details" (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`transaction_id` text NOT NULL,
	`instrument_id` text,
	`side` text NOT NULL,
	`quantity` text NOT NULL,
	`price_minor` integer NOT NULL,
	`fee_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`symbol` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`instrument_id`) REFERENCES `market_instruments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `investment_trade_details_transaction_id_unique` ON `investment_trade_details` (`transaction_id`);
--> statement-breakpoint
CREATE INDEX `investment_trade_details_user_id_idx` ON `investment_trade_details` (`user_id`);
--> statement-breakpoint
CREATE TABLE "snapshot_balances" (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`snapshot_id` text NOT NULL,
	`account_id` text,
	`balance_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`snapshot_id`) REFERENCES `wealth_snapshots`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `snapshot_balances_user_id_idx` ON `snapshot_balances` (`user_id`);
--> statement-breakpoint
CREATE INDEX `snapshot_balances_user_id_snapshot_id_idx` ON `snapshot_balances` (`user_id`, `snapshot_id`);
--> statement-breakpoint
CREATE TABLE "contribution_allocations" (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`contribution_id` text NOT NULL,
	`account_id` text,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contribution_id`) REFERENCES `contributions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `contribution_allocations_user_id_idx` ON `contribution_allocations` (`user_id`);
--> statement-breakpoint
CREATE INDEX `contribution_allocations_user_id_contribution_id_idx` ON `contribution_allocations` (`user_id`, `contribution_id`);
--> statement-breakpoint
CREATE TABLE "pending_movements" (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`recurring_rule_id` text NOT NULL,
	`account_id` text,
	`category_id` text,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`due_date` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`type` text,
	`description` text,
	`symbol` text,
	`side` text,
	`units` text,
	`unit_price_minor` integer,
	`fee_minor` integer,
	`time` text,
	`transaction_id` text, destination_account_id TEXT REFERENCES accounts(id), accounting_month INTEGER,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recurring_rule_id`) REFERENCES `recurring_rules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `pending_movements_user_id_idx` ON `pending_movements` (`user_id`);
--> statement-breakpoint
CREATE INDEX `pending_movements_user_id_status_due_date_idx` ON `pending_movements` (`user_id`, `status`, `due_date`);
--> statement-breakpoint
CREATE TABLE `stockevents_cash_mappings` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text,
	`watchlist_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `stockevents_cash_mappings_user_id_idx` ON `stockevents_cash_mappings` (`user_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `stockevents_cash_mappings_user_id_account_idx` ON `stockevents_cash_mappings` (`user_id`,`account_id`);
--> statement-breakpoint
CREATE TABLE `stockevents_cash_sync_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`contribution_date` text NOT NULL,
	`account_id` text,
	`watchlist_id` text NOT NULL,
	`synced_amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `stockevents_cash_sync_entries_user_id_idx` ON `stockevents_cash_sync_entries` (`user_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `stockevents_cash_sync_entries_user_id_date_account_watchlist_idx` ON `stockevents_cash_sync_entries` (`user_id`,`contribution_date`,`account_id`,`watchlist_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX transactions_user_external_idx ON transactions(user_id, external_id);
--> statement-breakpoint
CREATE TABLE bitvavo_connections (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  start_date TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  cursor INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  lock_token TEXT,
  lock_until INTEGER NOT NULL DEFAULT 0
, last_attempt_at INTEGER, last_attempt_status TEXT, last_error TEXT, last_success_at INTEGER, last_counts TEXT, needs_attention INTEGER NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE bitvavo_previews (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  preview TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  resolutions TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX bitvavo_previews_user_idx ON bitvavo_previews(user_id);
--> statement-breakpoint
CREATE TABLE auth_user (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL UNIQUE,
  "email_verified" INTEGER NOT NULL,
  "image" TEXT,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "invitation_id" TEXT
);
--> statement-breakpoint
CREATE TABLE auth_session (
  "id" TEXT PRIMARY KEY,
  "expires_at" INTEGER NOT NULL,
  "token" TEXT NOT NULL UNIQUE,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "ip_address" TEXT,
  "user_agent" TEXT,
  "user_id" TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE auth_account (
  "id" TEXT PRIMARY KEY,
  "account_id" TEXT NOT NULL,
  "provider_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  "access_token" TEXT,
  "refresh_token" TEXT,
  "id_token" TEXT,
  "access_token_expires_at" INTEGER,
  "refresh_token_expires_at" INTEGER,
  "scope" TEXT,
  "password" TEXT,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE auth_verification (
  "id" TEXT PRIMARY KEY,
  "identifier" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "expires_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE auth_passkey (
  "id" TEXT PRIMARY KEY,
  "name" TEXT,
  "public_key" TEXT NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  "credential_id" TEXT NOT NULL UNIQUE,
  "counter" INTEGER NOT NULL,
  "device_type" TEXT NOT NULL,
  "backed_up" INTEGER NOT NULL,
  "transports" TEXT,
  "created_at" INTEGER,
  "aaguid" TEXT
);
--> statement-breakpoint
CREATE TABLE auth_rate_limit (
  "id" TEXT PRIMARY KEY,
  "key" TEXT NOT NULL UNIQUE,
  "count" INTEGER NOT NULL,
  "last_request" INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE auth_invitation (
  "id" TEXT PRIMARY KEY,
  "token_hash" TEXT NOT NULL UNIQUE,
  "max_uses" INTEGER NOT NULL CHECK (max_uses > 0),
  "uses" INTEGER NOT NULL CHECK (uses >= 0 AND uses <= max_uses),
  "expires_at" INTEGER NOT NULL,
  "revoked" INTEGER NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE auth_admission (
  "user_id" TEXT PRIMARY KEY NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  "invitation_id" TEXT,
  "created_at" INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE auth_role (
  "user_id" TEXT PRIMARY KEY NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  "role" TEXT NOT NULL CHECK (role = 'admin')
);
--> statement-breakpoint
CREATE TABLE auth_policy (
  "id" TEXT PRIMARY KEY,
  "public_registration" INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO auth_policy VALUES ('registration', 0);
--> statement-breakpoint
CREATE TABLE auth_proof (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES auth_session(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose = 'local-pin-recovery'),
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX auth_session_user_idx ON auth_session(user_id);
--> statement-breakpoint
CREATE INDEX auth_session_expiry_idx ON auth_session(expires_at);
--> statement-breakpoint
CREATE UNIQUE INDEX auth_account_provider_identity_idx ON auth_account(provider_id, account_id);
--> statement-breakpoint
CREATE INDEX auth_account_user_idx ON auth_account(user_id);
--> statement-breakpoint
CREATE INDEX auth_passkey_user_idx ON auth_passkey(user_id);
--> statement-breakpoint
CREATE INDEX auth_verification_identifier_idx ON auth_verification(identifier);
--> statement-breakpoint
CREATE INDEX auth_proof_expiry_idx ON auth_proof(expires_at);
--> statement-breakpoint
CREATE TABLE issue_reports (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  issue_number INTEGER NOT NULL,
  submitted_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
, original_body TEXT, private_title TEXT, case_reference TEXT);
--> statement-breakpoint
CREATE UNIQUE INDEX issue_reports_user_issue_idx ON issue_reports(user_id, issue_number);
--> statement-breakpoint
CREATE INDEX issue_reports_user_submitted_idx ON issue_reports(user_id, submitted_at);
--> statement-breakpoint
CREATE TABLE bitvavo_skipped (
  user_id TEXT NOT NULL REFERENCES users(id),
  external_id TEXT NOT NULL,
  executed_at TEXT,
  reason TEXT NOT NULL,
  PRIMARY KEY (user_id, external_id)
);
--> statement-breakpoint
CREATE TABLE integration_audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX integration_audit_events_user_idx ON integration_audit_events(user_id, created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX issue_reports_case_reference_idx ON issue_reports(case_reference);
--> statement-breakpoint
CREATE TABLE report_diagnostics (
  report_id TEXT PRIMARY KEY NOT NULL REFERENCES issue_reports(id) ON DELETE CASCADE,
  capture TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX report_diagnostics_expiry_idx ON report_diagnostics(expires_at);
--> statement-breakpoint
CREATE TABLE report_support_grants (
  report_id TEXT NOT NULL REFERENCES issue_reports(id) ON DELETE CASCADE,
  support_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (report_id, support_user_id)
);
--> statement-breakpoint
CREATE TABLE report_support_audit (
  id TEXT PRIMARY KEY NOT NULL,
  issue_number INTEGER NOT NULL,
  actor_id TEXT,
  subject_id TEXT,
  action TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE report_private_comments (
  id INTEGER PRIMARY KEY NOT NULL,
  report_id TEXT NOT NULL REFERENCES issue_reports(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  edited_at TEXT
);
--> statement-breakpoint
CREATE INDEX report_private_comments_report_idx ON report_private_comments(report_id);
--> statement-breakpoint
CREATE TABLE report_private_files (
  id TEXT PRIMARY KEY NOT NULL,
  report_id TEXT NOT NULL REFERENCES issue_reports(id) ON DELETE CASCADE,
  comment_id INTEGER REFERENCES report_private_comments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  content_type TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX report_private_files_report_idx ON report_private_files(report_id, comment_id);
--> statement-breakpoint
CREATE TABLE report_private_file_parts (
  file_id TEXT NOT NULL REFERENCES report_private_files(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (file_id, sequence)
);
--> statement-breakpoint
CREATE TRIGGER auth_admit BEFORE INSERT ON auth_admission
WHEN NOT EXISTS (SELECT 1 FROM auth_admission WHERE user_id = NEW.user_id)
BEGIN
 SELECT RAISE(ABORT, 'EMAIL_NOT_VERIFIED')
 WHERE NOT EXISTS (SELECT 1 FROM auth_user WHERE id = NEW.user_id AND email_verified = 1);
 SELECT RAISE(ABORT, 'INVITATION_UNAVAILABLE')
 WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id)
 AND (
 (NEW.invitation_id IS NULL AND NOT EXISTS (SELECT 1 FROM auth_policy WHERE id = 'registration' AND public_registration = 1))
 OR (NEW.invitation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth_invitation WHERE id = NEW.invitation_id AND revoked = 0 AND expires_at > NEW.created_at AND uses < max_uses))
 );
 UPDATE auth_invitation SET uses = uses + 1
 WHERE id = NEW.invitation_id AND NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id);
 INSERT INTO users(id, email, display_name, created_at, updated_at)
 SELECT id, email, name, strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at / 1000.0, 'unixepoch'), strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at / 1000.0, 'unixepoch')
 FROM auth_user WHERE id = NEW.user_id AND NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id);
END;
