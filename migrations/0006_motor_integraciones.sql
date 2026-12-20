-- #660: motor genérico de integraciones. La conexión guarda sus ajustes
-- opacos (sin credenciales) para alimentar al adaptador, y las vistas previas
-- genéricas conservan identidad, versión de conexión y resoluciones.
-- `integration_previews` es estado de servidor: no se expone en bootstrap ni
-- en exportación.
ALTER TABLE `integration_connections` ADD COLUMN `settings` text;
--> statement-breakpoint
CREATE TABLE `integration_previews` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`provider` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`connection_version` integer NOT NULL,
	`range_from` integer NOT NULL,
	`range_to` integer NOT NULL,
	`preview` text NOT NULL,
	`resolutions` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	CHECK (`status` in ('pending', 'processing', 'complete')),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`connection_id`) REFERENCES `integration_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `integration_previews_user_id_idx` ON `integration_previews` (`user_id`);
--> statement-breakpoint
CREATE INDEX `integration_previews_connection_id_idx` ON `integration_previews` (`connection_id`);
