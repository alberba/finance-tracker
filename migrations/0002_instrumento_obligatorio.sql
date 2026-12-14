-- #622 (ADR 0012), paso 2 de 2: con los datos ya migrados por
-- `db:migrate-instruments`, el catálogo es único por (símbolo, mercado),
-- la ficha queda como enlace puro (fuera categoría, cuenta fija y la copia
-- de la cotización), toda operación apunta a un instrumento y lleva su
-- cuenta destino, y el lado admite la apertura.
PRAGMA foreign_keys=OFF;
--> statement-breakpoint
DROP INDEX `market_instruments_symbol_market_idx`;
--> statement-breakpoint
CREATE UNIQUE INDEX `market_instruments_symbol_market_idx` ON `market_instruments` (`normalized_symbol`, `market`);
--> statement-breakpoint
CREATE TABLE `user_instruments_new` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`instrument_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`instrument_id`) REFERENCES `market_instruments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `user_instruments_new` (`id`, `user_id`, `instrument_id`, `created_at`, `updated_at`, `version`)
	SELECT `id`, `user_id`, `instrument_id`, `created_at`, `updated_at`, `version` FROM `user_instruments`;
--> statement-breakpoint
DROP TABLE `user_instruments`;
--> statement-breakpoint
ALTER TABLE `user_instruments_new` RENAME TO `user_instruments`;
--> statement-breakpoint
CREATE INDEX `user_instruments_user_id_idx` ON `user_instruments` (`user_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_instruments_user_id_instrument_id_idx` ON `user_instruments` (`user_id`, `instrument_id`);
--> statement-breakpoint
CREATE TABLE `investment_trade_details_new` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`transaction_id` text NOT NULL,
	`instrument_id` text NOT NULL,
	`side` text NOT NULL CHECK (`side` IN ('buy', 'sell', 'opening')),
	`quantity` text NOT NULL,
	`price_minor` integer NOT NULL,
	`fee_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`instrument_id`) REFERENCES `market_instruments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `investment_trade_details_new` (`id`, `user_id`, `transaction_id`, `instrument_id`, `side`, `quantity`, `price_minor`, `fee_minor`, `currency`, `created_at`, `updated_at`)
	SELECT `id`, `user_id`, `transaction_id`, `instrument_id`, `side`, `quantity`, `price_minor`, `fee_minor`, `currency`, `created_at`, `updated_at` FROM `investment_trade_details`;
--> statement-breakpoint
DROP TABLE `investment_trade_details`;
--> statement-breakpoint
ALTER TABLE `investment_trade_details_new` RENAME TO `investment_trade_details`;
--> statement-breakpoint
CREATE UNIQUE INDEX `investment_trade_details_transaction_id_unique` ON `investment_trade_details` (`transaction_id`);
--> statement-breakpoint
CREATE INDEX `investment_trade_details_user_id_idx` ON `investment_trade_details` (`user_id`);
--> statement-breakpoint
CREATE TABLE `transactions_new` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`category_id` text,
	`destination_account_id` text REFERENCES `accounts`(`id`),
	`type` text NOT NULL,
	`date` text NOT NULL,
	`description` text,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`time` text,
	`declared` integer DEFAULT false NOT NULL,
	`accounting_month` integer,
	`external_id` text,
	`remote_operation` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	CHECK (`type` <> 'investment' OR `destination_account_id` IS NOT NULL),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `transactions_new` (`id`, `user_id`, `account_id`, `category_id`, `destination_account_id`, `type`, `date`, `description`, `amount_minor`, `currency`, `time`, `declared`, `accounting_month`, `external_id`, `remote_operation`, `created_at`, `updated_at`, `version`)
	SELECT `id`, `user_id`, `account_id`, `category_id`, `destination_account_id`, `type`, `date`, `description`, `amount_minor`, `currency`, `time`, `declared`, `accounting_month`, `external_id`, `remote_operation`, `created_at`, `updated_at`, `version` FROM `transactions`;
--> statement-breakpoint
DROP TABLE `transactions`;
--> statement-breakpoint
ALTER TABLE `transactions_new` RENAME TO `transactions`;
--> statement-breakpoint
CREATE INDEX `transactions_user_id_idx` ON `transactions` (`user_id`);
--> statement-breakpoint
CREATE INDEX `transactions_user_id_date_idx` ON `transactions` (`user_id`, `date`);
--> statement-breakpoint
CREATE INDEX `transactions_user_id_account_id_date_idx` ON `transactions` (`user_id`, `account_id`, `date`);
--> statement-breakpoint
CREATE UNIQUE INDEX `transactions_user_external_idx` ON `transactions` (`user_id`, `external_id`);
--> statement-breakpoint
PRAGMA foreign_keys=ON;
