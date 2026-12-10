-- Fill the symbols the projection used to complete at read time, then drop
-- the correlation column from every table that carried it.
-- An investment detail migrated without its typed symbol takes the symbol
-- of its catalog instrument; a Stock Events mapping whose external symbol
-- is blank takes the symbol the correlation column carried for it.
UPDATE `investment_trade_details`
SET `symbol` = (SELECT `symbol` FROM `market_instruments` WHERE `market_instruments`.`id` = `investment_trade_details`.`instrument_id`)
WHERE (`symbol` IS NULL OR `symbol` = '')
  AND `instrument_id` IS NOT NULL
  AND EXISTS (SELECT 1 FROM `market_instruments` WHERE `market_instruments`.`id` = `investment_trade_details`.`instrument_id` AND `market_instruments`.`symbol` <> '');--> statement-breakpoint
UPDATE `stockevents_symbol_mappings`
SET `stockevents_symbol` = `legacy_id`
WHERE (`stockevents_symbol` IS NULL OR `stockevents_symbol` = '')
  AND `legacy_id` IS NOT NULL AND `legacy_id` <> '';--> statement-breakpoint
DROP INDEX `accounts_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `accounts` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `categories_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `categories` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `twr_liquidity_accounts_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `twr_liquidity_accounts` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `transactions_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `transactions` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `subscriptions_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `subscriptions` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `recurring_rules_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `recurring_rules` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `pending_movements_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `pending_movements` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `budget_entries_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `budget_entries` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `goals_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `goals` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `wealth_snapshots_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `wealth_snapshots` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `contributions_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `contributions` DROP COLUMN `legacy_id`;--> statement-breakpoint
DROP INDEX `stockevents_symbol_mappings_user_id_legacy_id_idx`;--> statement-breakpoint
ALTER TABLE `stockevents_symbol_mappings` DROP COLUMN `legacy_id`;--> statement-breakpoint
ALTER TABLE `market_instruments` DROP COLUMN `legacy_id`;
