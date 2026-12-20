-- #654 (ADR 0012): la plantilla de una regla recurrente y de su ocurrencia
-- deja de guardar un `symbol` de texto suelto y referencia el Instrumento del
-- catálogo (`instrument_id`), con su Cuenta destino. Las reglas de ingreso,
-- gasto y ahorro no cambian: su `instrument_id` queda NULL y conservan todas
-- sus columnas y datos.
--
-- Backfill de los datos existentes (solo filas `type = 'investment'`): el
-- símbolo guardado se normaliza (trim + mayúsculas) y se resuelve contra el
-- catálogo por coincidencia ÚNICA:
--   1. `market_instruments.normalized_symbol` (símbolo visible + mercado);
--   2. si no hay ninguna por símbolo visible, `quote_symbol` único (ticker
--      del proveedor en el catálogo, p. ej. VWCE.DE o BTC-EUR).
-- Un símbolo que casa con varios instrumentos (el mismo símbolo en mercados
-- distintos) es ambiguo y NO se adivina: la fila queda con `instrument_id`
-- NULL, igual que un símbolo sin ninguna coincidencia. Esas filas se listan
-- para reparación con:
--   SELECT 'recurring_rules' AS tabla, id, user_id, name AS descripcion
--     FROM recurring_rules WHERE type = 'investment' AND instrument_id IS NULL
--   UNION ALL
--   SELECT 'pending_movements', id, user_id, description
--     FROM pending_movements WHERE type = 'investment' AND instrument_id IS NULL;
-- El repositorio exige Instrumento (y Cuenta destino de inversión) en toda
-- escritura nueva de una regla u ocurrencia de inversión; una fila ambigua
-- se repara asignándole el instrumento del catálogo antes de editarla o
-- confirmarla.
PRAGMA foreign_keys=OFF;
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
	`instrument_id` text REFERENCES `market_instruments`(`id`),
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
INSERT INTO `recurring_rules_new` (`id`, `user_id`, `name`, `type`, `account_id`, `category_id`, `amount_minor`, `currency`, `frequency`, `next_run_date`, `status`, `created_at`, `updated_at`, `version`, `interval`, `start_date`, `end_date`, `last_execution_date`, `instrument_id`, `side`, `units`, `unit_price`, `fee_minor`, `time`, `destination_account_id`)
	SELECT `id`, `user_id`, `name`, `type`, `account_id`, `category_id`, `amount_minor`, `currency`, `frequency`, `next_run_date`, `status`, `created_at`, `updated_at`, `version`, `interval`, `start_date`, `end_date`, `last_execution_date`,
		CASE
			WHEN `type` <> 'investment' THEN NULL
			WHEN `symbol` IS NULL OR trim(`symbol`) = '' THEN NULL
			WHEN (SELECT count(*) FROM `market_instruments` WHERE `normalized_symbol` = upper(trim(`recurring_rules`.`symbol`))) = 1
				THEN (SELECT `id` FROM `market_instruments` WHERE `normalized_symbol` = upper(trim(`recurring_rules`.`symbol`)))
			WHEN (SELECT count(*) FROM `market_instruments` WHERE `normalized_symbol` = upper(trim(`recurring_rules`.`symbol`))) = 0
				AND (SELECT count(*) FROM `market_instruments` WHERE `quote_symbol` = upper(trim(`recurring_rules`.`symbol`))) = 1
				THEN (SELECT `id` FROM `market_instruments` WHERE `quote_symbol` = upper(trim(`recurring_rules`.`symbol`)))
			ELSE NULL
		END,
		`side`, `units`, `unit_price`, `fee_minor`, `time`, `destination_account_id`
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
	`instrument_id` text REFERENCES `market_instruments`(`id`),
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
INSERT INTO `pending_movements_new` (`id`, `user_id`, `recurring_rule_id`, `account_id`, `category_id`, `amount_minor`, `currency`, `due_date`, `status`, `created_at`, `updated_at`, `version`, `type`, `description`, `instrument_id`, `side`, `units`, `unit_price`, `fee_minor`, `time`, `transaction_id`, `destination_account_id`, `accounting_month`)
	SELECT `id`, `user_id`, `recurring_rule_id`, `account_id`, `category_id`, `amount_minor`, `currency`, `due_date`, `status`, `created_at`, `updated_at`, `version`, `type`, `description`,
		CASE
			WHEN `type` <> 'investment' THEN NULL
			WHEN `symbol` IS NULL OR trim(`symbol`) = '' THEN NULL
			WHEN (SELECT count(*) FROM `market_instruments` WHERE `normalized_symbol` = upper(trim(`pending_movements`.`symbol`))) = 1
				THEN (SELECT `id` FROM `market_instruments` WHERE `normalized_symbol` = upper(trim(`pending_movements`.`symbol`)))
			WHEN (SELECT count(*) FROM `market_instruments` WHERE `normalized_symbol` = upper(trim(`pending_movements`.`symbol`))) = 0
				AND (SELECT count(*) FROM `market_instruments` WHERE `quote_symbol` = upper(trim(`pending_movements`.`symbol`))) = 1
				THEN (SELECT `id` FROM `market_instruments` WHERE `quote_symbol` = upper(trim(`pending_movements`.`symbol`)))
			ELSE NULL
		END,
		`side`, `units`, `unit_price`, `fee_minor`, `time`, `transaction_id`, `destination_account_id`, `accounting_month`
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
