-- #656: las ocurrencias recurrentes son entidades con identidad propia e
-- historial. `pending_movements` pasa a ser la ocurrencia (se conserva el
-- nombre de tabla y de comando para no romper el modelo de lectura):
--
-- - Clave natural única `(user_id, recurring_rule_id, due_date)`.
-- - `recurring_rule_id` pasa a ser NULLABLE con `ON DELETE SET NULL`: borrar
--   una regla ya no arrastra en cascada sus ocurrencias cumplidas. El
--   repositorio elimina las abiertas no cumplidas antes de borrar la regla y
--   conserva las cumplidas con su instantánea (`rule_snapshot` y las columnas
--   de plantilla que ya copiaba cada ocurrencia).
-- - `transaction_id` referencia `transactions(id)` con `ON DELETE SET NULL` y
--   tiene índice único: un Movimiento tiene como máximo una ocurrencia y
--   borrar el Movimiento no deja un enlace colgando.
-- - `rule_snapshot` guarda la instantánea JSON de la regla con la que nació la
--   ocurrencia para que el historial sobreviva a editar o borrar la regla.
--
-- Estrategia de deduplicación y limpieza sobre datos existentes:
-- 1. Se normaliza un `status` desconocido a `pending`.
-- 2. Un `transaction_id` que no apunta a un Movimiento del mismo usuario se
--    limpia (NULL) antes de crear la FK.
-- 3. Para cada clave natural `(user_id, recurring_rule_id, due_date)` se
--    conserva una única fila canónica, con prioridad determinista:
--    cumplida con Movimiento válido, cumplida sin Movimiento, pendiente,
--    omitida, cancelada; a igualdad, la más antigua (`created_at`, `id`).
--    Las filas duplicadas se eliminan: eran copias de la misma ocurrencia y
--    el Movimiento de cada una sigue existiendo.
-- 4. Si dos ocurrencias distintas apuntaban al mismo Movimiento, solo una
--    conserva el enlace (la cumplida más antigua); las demás quedan sin
--    `transaction_id`, porque el índice único impide dos vínculos.
-- La migración es idempotente por el registro de `local_migrations`, y el
-- chequeo final de claves foráneas del runner comprueba que no quedan enlaces
-- colgando.
PRAGMA foreign_keys=OFF;
--> statement-breakpoint
CREATE TABLE `pending_movements_new` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`recurring_rule_id` text,
	`account_id` text,
	`destination_account_id` text,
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
	`transaction_id` text REFERENCES `transactions`(`id`) ON DELETE SET NULL,
	`accounting_month` integer,
	`rule_snapshot` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recurring_rule_id`) REFERENCES `recurring_rules`(`id`) ON UPDATE no action ON DELETE SET NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action,
	CHECK (`status` in ('pending', 'confirmed', 'skipped', 'cancelled'))
);
--> statement-breakpoint
WITH `normalized` AS (
	SELECT
		pm.*,
		CASE
			WHEN pm.`status` IN ('pending', 'confirmed', 'skipped', 'cancelled') THEN pm.`status`
			ELSE 'pending'
		END AS `norm_status`,
		CASE
			WHEN pm.`transaction_id` IS NOT NULL AND EXISTS (
				SELECT 1 FROM `transactions` t
				WHERE t.`id` = pm.`transaction_id` AND t.`user_id` = pm.`user_id`
			) THEN pm.`transaction_id`
			ELSE NULL
		END AS `valid_transaction_id`
	FROM `pending_movements` pm
),
`ranked` AS (
	SELECT
		n.*,
		ROW_NUMBER() OVER (
			PARTITION BY n.`user_id`, n.`recurring_rule_id`, n.`due_date`
			ORDER BY
				CASE n.`norm_status`
					WHEN 'confirmed' THEN CASE WHEN n.`valid_transaction_id` IS NOT NULL THEN 0 ELSE 1 END
					WHEN 'pending' THEN 2
					WHEN 'skipped' THEN 3
					ELSE 4
				END,
				n.`created_at` ASC,
				n.`id` ASC
		) AS `natural_rn`
	FROM `normalized` n
),
`deduped` AS (
	SELECT * FROM `ranked` WHERE `natural_rn` = 1
),
`link_ranked` AS (
	SELECT
		d.*,
		CASE
			WHEN d.`valid_transaction_id` IS NOT NULL THEN ROW_NUMBER() OVER (
				PARTITION BY d.`user_id`, d.`valid_transaction_id`
				ORDER BY
					CASE WHEN d.`norm_status` = 'confirmed' THEN 0 ELSE 1 END,
					d.`created_at` ASC,
					d.`id` ASC
			)
			ELSE NULL
		END AS `link_rn`
	FROM `deduped` d
)
INSERT INTO `pending_movements_new` (
	`id`, `user_id`, `recurring_rule_id`, `account_id`, `destination_account_id`, `category_id`,
	`amount_minor`, `currency`, `due_date`, `status`, `created_at`, `updated_at`, `version`,
	`type`, `description`, `instrument_id`, `side`, `units`, `unit_price`, `fee_minor`, `time`,
	`transaction_id`, `accounting_month`, `rule_snapshot`
)
SELECT
	l.`id`, l.`user_id`, l.`recurring_rule_id`, l.`account_id`, l.`destination_account_id`, l.`category_id`,
	l.`amount_minor`, l.`currency`, l.`due_date`, l.`norm_status`, l.`created_at`, l.`updated_at`, l.`version`,
	l.`type`, l.`description`, l.`instrument_id`, l.`side`, l.`units`, l.`unit_price`, l.`fee_minor`, l.`time`,
	CASE WHEN l.`link_rn` = 1 THEN l.`valid_transaction_id` ELSE NULL END,
	l.`accounting_month`,
	CASE
		WHEN r.`id` IS NOT NULL THEN json_object(
			'id', r.`id`,
			'name', r.`name`,
			'type', r.`type`,
			'accountId', r.`account_id`,
			'destinationAccountId', r.`destination_account_id`,
			'categoryId', r.`category_id`,
			'amountMinor', r.`amount_minor`,
			'currency', r.`currency`,
			'frequency', r.`frequency`,
			'interval', r.`interval`,
			'startDate', r.`start_date`,
			'endDate', r.`end_date`,
			'lastExecutionDate', r.`last_execution_date`,
			'nextRunDate', r.`next_run_date`,
			'instrumentId', r.`instrument_id`,
			'side', r.`side`,
			'units', r.`units`,
			'unitPrice', r.`unit_price`,
			'feeMinor', r.`fee_minor`,
			'time', r.`time`,
			'status', r.`status`
		)
		ELSE NULL
	END
FROM `link_ranked` l
LEFT JOIN `recurring_rules` r
	ON r.`id` = l.`recurring_rule_id` AND r.`user_id` = l.`user_id`;
--> statement-breakpoint
DROP TABLE `pending_movements`;
--> statement-breakpoint
ALTER TABLE `pending_movements_new` RENAME TO `pending_movements`;
--> statement-breakpoint
CREATE INDEX `pending_movements_user_id_idx` ON `pending_movements` (`user_id`);
--> statement-breakpoint
CREATE INDEX `pending_movements_user_id_status_due_date_idx` ON `pending_movements` (`user_id`,`status`,`due_date`);
--> statement-breakpoint
CREATE INDEX `pending_movements_recurring_rule_id_idx` ON `pending_movements` (`recurring_rule_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pending_movements_natural_key_idx` ON `pending_movements` (`user_id`,`recurring_rule_id`,`due_date`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pending_movements_transaction_id_unique` ON `pending_movements` (`transaction_id`);
--> statement-breakpoint
PRAGMA foreign_keys=ON;
