-- #505: el precio unitario de una operación deja de guardarse en céntimos
-- enteros (`price_minor` / `unit_price_minor`) y pasa a TEXT decimal
-- normalizado en unidades de la moneda (hasta 12 decimales, sin notación
-- científica). La conversión de los valores existentes es exacta y reversible:
-- se compone el texto con división entera y resto (sin coma flotante) y
-- `precio * 100` recupera los céntimos originales. Las demás columnas,
-- importes, comisiones, unidades, índices y claves se conservan tal cual.
-- Reejecutar la cadena es no-op porque `local_migrations` registra la
-- migración; reconstruye las tres tablas con el patrón de `0002`.
PRAGMA foreign_keys=OFF;
--> statement-breakpoint
CREATE TABLE `investment_trade_details_new` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`transaction_id` text NOT NULL,
	`instrument_id` text NOT NULL,
	`side` text NOT NULL CHECK (`side` IN ('buy', 'sell', 'opening')),
	`quantity` text NOT NULL,
	`unit_price` text NOT NULL,
	`fee_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`instrument_id`) REFERENCES `market_instruments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `investment_trade_details_new` (`id`, `user_id`, `transaction_id`, `instrument_id`, `side`, `quantity`, `unit_price`, `fee_minor`, `currency`, `created_at`, `updated_at`)
	SELECT `id`, `user_id`, `transaction_id`, `instrument_id`, `side`, `quantity`,
		CASE
			WHEN `price_minor` = 0 THEN '0'
			ELSE (CASE WHEN `price_minor` < 0 THEN '-' ELSE '' END) ||
				CAST(abs(`price_minor`) / 100 AS TEXT) ||
				CASE
					WHEN abs(`price_minor`) % 100 = 0 THEN ''
					WHEN abs(`price_minor`) % 10 = 0 THEN '.' || CAST((abs(`price_minor`) % 100) / 10 AS TEXT)
					ELSE '.' || printf('%02d', abs(`price_minor`) % 100)
				END
		END,
		`fee_minor`, `currency`, `created_at`, `updated_at`
	FROM `investment_trade_details`;
--> statement-breakpoint
DROP TABLE `investment_trade_details`;
--> statement-breakpoint
ALTER TABLE `investment_trade_details_new` RENAME TO `investment_trade_details`;
--> statement-breakpoint
CREATE UNIQUE INDEX `investment_trade_details_transaction_id_unique` ON `investment_trade_details` (`transaction_id`);
--> statement-breakpoint
CREATE INDEX `investment_trade_details_user_id_idx` ON `investment_trade_details` (`user_id`);
--> statement-breakpoint
CREATE TABLE `recurring_rules_new` (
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
	`version` integer DEFAULT 1 NOT NULL,
	`interval` integer DEFAULT 1 NOT NULL,
	`start_date` text,
	`end_date` text,
	`last_execution_date` text,
	`symbol` text,
	`side` text,
	`units` text,
	`unit_price` text,
	`fee_minor` integer,
	`time` text,
	`destination_account_id` text REFERENCES `accounts`(`id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `recurring_rules_new` (`id`, `user_id`, `name`, `type`, `account_id`, `category_id`, `amount_minor`, `currency`, `frequency`, `next_run_date`, `status`, `created_at`, `updated_at`, `version`, `interval`, `start_date`, `end_date`, `last_execution_date`, `symbol`, `side`, `units`, `unit_price`, `fee_minor`, `time`, `destination_account_id`)
	SELECT `id`, `user_id`, `name`, `type`, `account_id`, `category_id`, `amount_minor`, `currency`, `frequency`, `next_run_date`, `status`, `created_at`, `updated_at`, `version`, `interval`, `start_date`, `end_date`, `last_execution_date`, `symbol`, `side`, `units`,
		CASE
			WHEN `unit_price_minor` IS NULL THEN NULL
			WHEN `unit_price_minor` = 0 THEN '0'
			ELSE (CASE WHEN `unit_price_minor` < 0 THEN '-' ELSE '' END) ||
				CAST(abs(`unit_price_minor`) / 100 AS TEXT) ||
				CASE
					WHEN abs(`unit_price_minor`) % 100 = 0 THEN ''
					WHEN abs(`unit_price_minor`) % 10 = 0 THEN '.' || CAST((abs(`unit_price_minor`) % 100) / 10 AS TEXT)
					ELSE '.' || printf('%02d', abs(`unit_price_minor`) % 100)
				END
		END,
		`fee_minor`, `time`, `destination_account_id`
	FROM `recurring_rules`;
--> statement-breakpoint
DROP TABLE `recurring_rules`;
--> statement-breakpoint
ALTER TABLE `recurring_rules_new` RENAME TO `recurring_rules`;
--> statement-breakpoint
CREATE INDEX `recurring_rules_user_id_idx` ON `recurring_rules` (`user_id`);
--> statement-breakpoint
CREATE INDEX `recurring_rules_user_id_status_next_run_date_idx` ON `recurring_rules` (`user_id`,`status`,`next_run_date`);
--> statement-breakpoint
CREATE TABLE `pending_movements_new` (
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
	`unit_price` text,
	`fee_minor` integer,
	`time` text,
	`transaction_id` text,
	`destination_account_id` text REFERENCES `accounts`(`id`),
	`accounting_month` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recurring_rule_id`) REFERENCES `recurring_rules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `pending_movements_new` (`id`, `user_id`, `recurring_rule_id`, `account_id`, `category_id`, `amount_minor`, `currency`, `due_date`, `status`, `created_at`, `updated_at`, `version`, `type`, `description`, `symbol`, `side`, `units`, `unit_price`, `fee_minor`, `time`, `transaction_id`, `destination_account_id`, `accounting_month`)
	SELECT `id`, `user_id`, `recurring_rule_id`, `account_id`, `category_id`, `amount_minor`, `currency`, `due_date`, `status`, `created_at`, `updated_at`, `version`, `type`, `description`, `symbol`, `side`, `units`,
		CASE
			WHEN `unit_price_minor` IS NULL THEN NULL
			WHEN `unit_price_minor` = 0 THEN '0'
			ELSE (CASE WHEN `unit_price_minor` < 0 THEN '-' ELSE '' END) ||
				CAST(abs(`unit_price_minor`) / 100 AS TEXT) ||
				CASE
					WHEN abs(`unit_price_minor`) % 100 = 0 THEN ''
					WHEN abs(`unit_price_minor`) % 10 = 0 THEN '.' || CAST((abs(`unit_price_minor`) % 100) / 10 AS TEXT)
					ELSE '.' || printf('%02d', abs(`unit_price_minor`) % 100)
				END
		END,
		`fee_minor`, `time`, `transaction_id`, `destination_account_id`, `accounting_month`
	FROM `pending_movements`;
--> statement-breakpoint
DROP TABLE `pending_movements`;
--> statement-breakpoint
ALTER TABLE `pending_movements_new` RENAME TO `pending_movements`;
--> statement-breakpoint
CREATE INDEX `pending_movements_user_id_idx` ON `pending_movements` (`user_id`);
--> statement-breakpoint
CREATE INDEX `pending_movements_user_id_status_due_date_idx` ON `pending_movements` (`user_id`,`status`,`due_date`);
--> statement-breakpoint
PRAGMA foreign_keys=ON;
