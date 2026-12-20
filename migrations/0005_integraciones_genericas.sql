-- #659: modelo genérico de integraciones. `provider` es dato (sin CHECK por
-- proveedor); las conexiones, registros externos y vínculos de procedencia
-- son entidades de solo lectura propiedad del servidor. Los decimales
-- canónicos son TEXT con notación decimal normalizada (estrategia de #505).
-- `movement_links.transaction_id` y `provider_operation_id` son únicos: 1:1
-- entre Movimiento y registro externo. Borrar el Movimiento, la conexión o el
-- registro externo elimina el vínculo en cascada sin borrar la otra parte.
CREATE TABLE `integration_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider` text NOT NULL,
	`account_id` text,
	`cursor` text,
	`lock_token` text,
	`lock_until` integer DEFAULT 0 NOT NULL,
	`last_attempt_at` text,
	`last_attempt_status` text,
	`last_error` text,
	`last_success_at` text,
	`last_counts` text,
	`needs_attention` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	CHECK (`last_attempt_status` is null or `last_attempt_status` in ('success', 'warning', 'failed', 'attention')),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `integration_connections_user_id_idx` ON `integration_connections` (`user_id`);
--> statement-breakpoint
CREATE INDEX `integration_connections_user_id_provider_idx` ON `integration_connections` (`user_id`,`provider`);
--> statement-breakpoint
CREATE TABLE `provider_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`provider` text NOT NULL,
	`external_id` text NOT NULL,
	`executed_at` text,
	`time_zone` text,
	`side` text,
	`instrument_id` text,
	`symbol` text,
	`quantity` text,
	`unit_price` text,
	`fee` text,
	`amount` text,
	`currency` text,
	`compatibility` text DEFAULT 'compatible' NOT NULL,
	`compatibility_reason` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	CHECK (`side` is null or `side` in ('buy', 'sell')),
	CHECK (`compatibility` in ('compatible', 'incompatible', 'pending_review')),
	CHECK (`compatibility` = 'compatible' or (`compatibility_reason` is not null and length(trim(`compatibility_reason`)) > 0)),
	CHECK (`compatibility` <> 'compatible' or (`executed_at` is not null and `time_zone` is not null and `side` is not null and `currency` is not null and `quantity` is not null and `unit_price` is not null and `fee` is not null and `amount` is not null and (`instrument_id` is not null or `symbol` is not null))),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`connection_id`) REFERENCES `integration_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`instrument_id`) REFERENCES `market_instruments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_operations_connection_external_id_idx` ON `provider_operations` (`connection_id`,`external_id`);
--> statement-breakpoint
CREATE INDEX `provider_operations_user_id_idx` ON `provider_operations` (`user_id`);
--> statement-breakpoint
CREATE INDEX `provider_operations_user_id_compatibility_idx` ON `provider_operations` (`user_id`,`compatibility`);
--> statement-breakpoint
CREATE TABLE `movement_links` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider` text NOT NULL,
	`connection_id` text NOT NULL,
	`provider_operation_id` text NOT NULL,
	`transaction_id` text NOT NULL,
	`role` text DEFAULT 'origin' NOT NULL,
	`reason` text,
	`confidence` text,
	`linked_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	CHECK (`role` in ('origin', 'mirror')),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`connection_id`) REFERENCES `integration_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`provider_operation_id`) REFERENCES `provider_operations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `movement_links_transaction_id_unique` ON `movement_links` (`transaction_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `movement_links_provider_operation_id_unique` ON `movement_links` (`provider_operation_id`);
--> statement-breakpoint
CREATE INDEX `movement_links_user_id_idx` ON `movement_links` (`user_id`);
--> statement-breakpoint
CREATE INDEX `movement_links_connection_id_idx` ON `movement_links` (`connection_id`);
