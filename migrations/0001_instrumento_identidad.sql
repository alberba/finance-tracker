-- #622 (ADR 0012), paso 1 de 2: el catálogo gana mercado y ticker de fuente.
-- La identidad pasa a ser (símbolo visible, mercado); proveedor y ticker
-- dejan de ser identidad y el proveedor pasa a ser opcional (sin fuente).
-- Los datos se reescriben con `bun run db:migrate-instruments` sobre esta
-- forma intermedia, y 0002 pone los obligatorios cuando ya no queda ningún
-- dato por transformar. La tabla `market_quotes` nadie la llenaba: fuera.
PRAGMA foreign_keys=OFF;
--> statement-breakpoint
CREATE TABLE `market_instruments_new` (
	`id` text PRIMARY KEY NOT NULL,
	`symbol` text NOT NULL,
	`normalized_symbol` text NOT NULL,
	`market` text DEFAULT '' NOT NULL,
	`provider` text,
	`quote_symbol` text,
	`name` text,
	`asset_class` text,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `market_instruments_new` (`id`, `symbol`, `normalized_symbol`, `market`, `provider`, `quote_symbol`, `name`, `asset_class`, `currency`, `created_at`, `updated_at`)
	SELECT `id`, `symbol`, `normalized_symbol`, '', `provider`, NULL, `name`, `asset_class`, `currency`, `created_at`, `updated_at` FROM `market_instruments`;
--> statement-breakpoint
DROP TABLE `market_instruments`;
--> statement-breakpoint
ALTER TABLE `market_instruments_new` RENAME TO `market_instruments`;
--> statement-breakpoint
CREATE INDEX `market_instruments_symbol_market_idx` ON `market_instruments` (`normalized_symbol`, `market`);
--> statement-breakpoint
CREATE INDEX `market_instruments_normalized_symbol_idx` ON `market_instruments` (`normalized_symbol`);
--> statement-breakpoint
DROP TABLE `market_quotes`;
--> statement-breakpoint
PRAGMA foreign_keys=ON;
