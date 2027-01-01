-- Envío a Stock Events de las compras y ventas que importa el servidor. Apagado en todos los
-- usuarios: nadie empieza a enviar nada por aplicar esta migración.
ALTER TABLE `user_settings` ADD COLUMN `stockevents_imported_trades` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- Cuándo se encendió por última vez: lo ejecutado antes no se envía.
ALTER TABLE `user_settings` ADD COLUMN `stockevents_imported_since` text;
--> statement-breakpoint
-- Una fila por movimiento. `transaction_id` no es clave foránea: el navegador envía la compra antes
-- de que su movimiento llegue al servidor.
CREATE TABLE `stockevents_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`transaction_id` text NOT NULL,
	`occurrence_id` text,
	`executed_at` text,
	`to_cash` integer,
	`idempotency_key` text NOT NULL,
	`gross_minor` integer,
	`gross_currency` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`last_error` text,
	`last_status` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT `stockevents_deliveries_status_check` CHECK(`status` in ('pending', 'sending', 'sent', 'failed')),
	CONSTRAINT `stockevents_deliveries_last_error_check` CHECK(`last_error` is null or `last_error` in ('unavailable', 'key-rejected', 'rejected'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stockevents_deliveries_user_id_transaction_id_idx` ON `stockevents_deliveries` (`user_id`,`transaction_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `stockevents_deliveries_user_id_occurrence_id_idx` ON `stockevents_deliveries` (`user_id`,`occurrence_id`) WHERE `occurrence_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `stockevents_deliveries_due_idx` ON `stockevents_deliveries` (`status`,`next_attempt_at`);
