-- #661: migra los datos existentes de Bitvavo al modelo genérico de
-- integraciones y retira los campos de proveedor de `transactions`.
--
-- - `bitvavo_connections` -> `integration_connections` (provider = 'bitvavo',
--   ajustes `{startDate, timeZone}`, cursor ISO, estado y contadores). El id es
--   determinista (`bitvavo:<user_id>`) para que una reconexión reutilice la
--   misma conexión y reconozca sus registros por (connection_id, external_id).
-- - Usuarios con movimientos importados u omitidos pero sin conexión (por
--   ejemplo, tras una desconexión) reciben una conexión desconectada sin
--   ajustes ni credencial, que conserva su identidad externa al reconectar.
-- - Cada `transactions.remote_operation` válido se convierte en un
--   `provider_operations` compatible y su `movement_links` de rol `origin`,
--   conservando el id del Movimiento, sus campos locales, cuenta, categoría,
--   instrumento y detalle de operación. Las filas con identidad externa pero
--   detalle no válido se conservan como operaciones incompatibles con motivo,
--   enlazadas a su Movimiento si existe. Las que no tienen identidad externa
--   posible se reportan en `integration_audit_events` (action = 'migrate').
-- - `bitvavo_skipped` -> `provider_operations` incompatibles con su motivo y
--   fecha. Los duplicados de identidad se reportan y no se descartan en
--   silencio.
-- - `bitvavo_previews` -> `integration_previews` con su identidad, versión de
--   conexión, rango, operaciones normalizadas (incluidas las incompatibles),
--   resoluciones y estado.
-- - Se eliminan `transactions.external_id`, `transactions.remote_operation` y
--   el índice único `transactions_user_external_idx`, y se borran las tablas
--   `bitvavo_*`.
--
-- La migración es idempotente por el registro de `local_migrations`; el
-- runner comprueba las claves foráneas al terminar.
PRAGMA foreign_keys=OFF;
--> statement-breakpoint
INSERT INTO `integration_connections` (
	`id`, `user_id`, `provider`, `account_id`, `settings`, `cursor`, `lock_token`, `lock_until`,
	`last_attempt_at`, `last_attempt_status`, `last_error`, `last_success_at`, `last_counts`,
	`needs_attention`, `created_at`, `updated_at`, `version`
)
SELECT
	'bitvavo:' || c.`user_id`,
	c.`user_id`,
	'bitvavo',
	c.`account_id`,
	json_object('startDate', c.`start_date`, 'timeZone', c.`time_zone`),
	CASE
		WHEN c.`cursor` IS NOT NULL
			THEN strftime('%Y-%m-%dT%H:%M:%fZ', c.`cursor` / 1000.0, 'unixepoch')
		ELSE NULL
	END,
	c.`lock_token`,
	COALESCE(c.`lock_until`, 0),
	CASE
		WHEN c.`last_attempt_at` IS NOT NULL
			THEN strftime('%Y-%m-%dT%H:%M:%fZ', c.`last_attempt_at` / 1000.0, 'unixepoch')
		ELSE NULL
	END,
	CASE
		WHEN c.`last_attempt_status` IN ('success', 'warning', 'failed', 'attention')
			THEN c.`last_attempt_status`
		ELSE NULL
	END,
	c.`last_error`,
	CASE
		WHEN c.`last_success_at` IS NOT NULL
			THEN strftime('%Y-%m-%dT%H:%M:%fZ', c.`last_success_at` / 1000.0, 'unixepoch')
		ELSE NULL
	END,
	CASE
		WHEN c.`last_counts` IS NOT NULL AND json_valid(c.`last_counts`) THEN c.`last_counts`
		ELSE NULL
	END,
	COALESCE(c.`needs_attention`, 0),
	COALESCE(
		CASE
			WHEN c.`last_attempt_at` IS NOT NULL
				THEN strftime('%Y-%m-%dT%H:%M:%fZ', c.`last_attempt_at` / 1000.0, 'unixepoch')
			WHEN c.`last_success_at` IS NOT NULL
				THEN strftime('%Y-%m-%dT%H:%M:%fZ', c.`last_success_at` / 1000.0, 'unixepoch')
		END,
		strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	),
	COALESCE(
		CASE
			WHEN c.`last_attempt_at` IS NOT NULL
				THEN strftime('%Y-%m-%dT%H:%M:%fZ', c.`last_attempt_at` / 1000.0, 'unixepoch')
			WHEN c.`last_success_at` IS NOT NULL
				THEN strftime('%Y-%m-%dT%H:%M:%fZ', c.`last_success_at` / 1000.0, 'unixepoch')
		END,
		strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	),
	COALESCE(c.`version`, 1)
FROM `bitvavo_connections` c;
--> statement-breakpoint
-- Conexión desconectada para usuarios con identidad externa legacy sin conexión viva.
INSERT INTO `integration_connections` (
	`id`, `user_id`, `provider`, `account_id`, `settings`, `cursor`, `lock_token`, `lock_until`,
	`last_attempt_at`, `last_attempt_status`, `last_error`, `last_success_at`, `last_counts`,
	`needs_attention`, `created_at`, `updated_at`, `version`
)
SELECT
	'bitvavo:' || u.`user_id`,
	u.`user_id`,
	'bitvavo',
	NULL,
	NULL,
	NULL,
	NULL,
	0,
	NULL,
	NULL,
	NULL,
	NULL,
	NULL,
	0,
	strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
	strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
	1
FROM (
	SELECT `user_id` FROM `transactions`
		WHERE `external_id` IS NOT NULL OR `remote_operation` IS NOT NULL
	UNION
	SELECT `user_id` FROM `bitvavo_skipped`
	UNION
	SELECT `user_id` FROM `bitvavo_previews`
) u
WHERE NOT EXISTS (
	SELECT 1 FROM `integration_connections` ic WHERE ic.`id` = 'bitvavo:' || u.`user_id`
);
--> statement-breakpoint
-- Operaciones importadas (válidas o no) con identidad externa.
WITH `legacy` AS (
	SELECT
		t.`id` AS `transaction_id`,
		t.`user_id`,
		'bitvavo:' || t.`user_id` AS `connection_id`,
		CASE
			WHEN json_valid(t.`remote_operation`)
				THEN COALESCE(
					NULLIF(trim(t.`external_id`), ''),
					NULLIF(trim(CAST(json_extract(t.`remote_operation`, '$.externalId') AS TEXT)), '')
				)
			ELSE NULLIF(trim(t.`external_id`), '')
		END AS `external_id`,
		t.`remote_operation`,
		t.`created_at`,
		t.`updated_at`,
		CASE WHEN json_valid(t.`remote_operation`) AND json_type(t.`remote_operation`) = 'object' THEN 1 ELSE 0 END AS `valid_json`
	FROM `transactions` t
	WHERE t.`external_id` IS NOT NULL OR t.`remote_operation` IS NOT NULL
),
`parsed` AS (
	SELECT
		l.*,
		CASE WHEN l.`valid_json` = 1 THEN CAST(json_extract(l.`remote_operation`, '$.executedAt') AS TEXT) END AS `executed_at`,
		CASE WHEN l.`valid_json` = 1 THEN CAST(json_extract(l.`remote_operation`, '$.timeZone') AS TEXT) END AS `time_zone`,
		CASE WHEN l.`valid_json` = 1 THEN CAST(json_extract(l.`remote_operation`, '$.side') AS TEXT) END AS `side`,
		CASE WHEN l.`valid_json` = 1 THEN CAST(json_extract(l.`remote_operation`, '$.symbol') AS TEXT) END AS `symbol`,
		CASE WHEN l.`valid_json` = 1 THEN CAST(json_extract(l.`remote_operation`, '$.quantity') AS TEXT) END AS `quantity`,
		CASE WHEN l.`valid_json` = 1 THEN CAST(json_extract(l.`remote_operation`, '$.unitPrice') AS TEXT) END AS `unit_price`,
		CASE WHEN l.`valid_json` = 1 THEN CAST(json_extract(l.`remote_operation`, '$.fee') AS TEXT) END AS `fee`,
		CASE WHEN l.`valid_json` = 1 THEN CAST(json_extract(l.`remote_operation`, '$.cashAmount') AS TEXT) END AS `amount`,
		CASE WHEN l.`valid_json` = 1 THEN CAST(json_extract(l.`remote_operation`, '$.currency') AS TEXT) END AS `currency`,
		CASE WHEN l.`valid_json` = 1 THEN CAST(json_extract(l.`remote_operation`, '$.provider') AS TEXT) END AS `provider`,
		CASE
			WHEN l.`valid_json` = 1 THEN json_type(l.`remote_operation`, '$.provider')
		END AS `provider_type`
	FROM `legacy` l
),
`classified` AS (
	SELECT
		p.*,
		CASE
			WHEN p.`external_id` IS NOT NULL
				AND p.`valid_json` = 1
				AND (p.`provider` IS NULL OR p.`provider` = 'bitvavo')
				AND p.`executed_at` IS NOT NULL AND length(trim(p.`executed_at`)) > 0
				AND p.`time_zone` IS NOT NULL AND length(trim(p.`time_zone`)) > 0
				AND p.`side` IN ('buy', 'sell')
				AND p.`symbol` IS NOT NULL AND length(trim(p.`symbol`)) > 0
				AND p.`quantity` IS NOT NULL AND length(trim(p.`quantity`)) > 0
				AND p.`unit_price` IS NOT NULL AND length(trim(p.`unit_price`)) > 0
				AND p.`fee` IS NOT NULL AND length(trim(p.`fee`)) > 0
				AND p.`amount` IS NOT NULL AND length(trim(p.`amount`)) > 0
				AND p.`currency` = 'EUR'
				AND CAST(p.`quantity` AS REAL) > 0
				AND CAST(p.`unit_price` AS REAL) > 0
				AND CAST(p.`fee` AS REAL) >= 0
				AND CAST(p.`amount` AS REAL) > 0
				THEN 1
			ELSE 0
		END AS `compatible`
	FROM `parsed` p
),
`ranked` AS (
	SELECT
		c.*,
		ROW_NUMBER() OVER (
			PARTITION BY c.`connection_id`, c.`external_id`
			ORDER BY c.`updated_at` DESC, c.`transaction_id` ASC
		) AS `rn`
	FROM `classified` c
	WHERE c.`external_id` IS NOT NULL
)
INSERT INTO `provider_operations` (
	`id`, `user_id`, `connection_id`, `provider`, `external_id`, `executed_at`, `time_zone`,
	`side`, `instrument_id`, `symbol`, `quantity`, `unit_price`, `fee`, `amount`, `currency`,
	`compatibility`, `compatibility_reason`, `created_at`, `updated_at`, `version`
)
SELECT
	'bitvavo-op:' || r.`user_id` || ':' || r.`external_id`,
	r.`user_id`,
	r.`connection_id`,
	'bitvavo',
	r.`external_id`,
	CASE
		WHEN r.`executed_at` IS NOT NULL AND length(trim(r.`executed_at`)) > 0 THEN r.`executed_at`
		ELSE NULL
	END,
	CASE WHEN r.`compatible` = 1 THEN r.`time_zone` ELSE NULL END,
	CASE WHEN r.`compatible` = 1 THEN r.`side` ELSE NULL END,
	CASE
		WHEN r.`compatible` = 1 THEN (
			SELECT itd.`instrument_id`
			FROM `investment_trade_details` itd
			WHERE itd.`transaction_id` = r.`transaction_id` AND itd.`user_id` = r.`user_id`
			LIMIT 1
		)
		ELSE NULL
	END,
	CASE WHEN r.`compatible` = 1 THEN r.`symbol` ELSE NULL END,
	CASE WHEN r.`compatible` = 1 THEN r.`quantity` ELSE NULL END,
	CASE WHEN r.`compatible` = 1 THEN r.`unit_price` ELSE NULL END,
	CASE WHEN r.`compatible` = 1 THEN r.`fee` ELSE NULL END,
	CASE WHEN r.`compatible` = 1 THEN r.`amount` ELSE NULL END,
	CASE WHEN r.`compatible` = 1 THEN r.`currency` ELSE NULL END,
	CASE WHEN r.`compatible` = 1 THEN 'compatible' ELSE 'incompatible' END,
	CASE
		WHEN r.`compatible` = 1 THEN NULL
		WHEN r.`valid_json` = 0 THEN 'Detalle remoto de Bitvavo no válido.'
		WHEN r.`provider` IS NOT NULL AND r.`provider` <> 'bitvavo' THEN 'Operación de un proveedor no reconocido.'
		ELSE 'Operación de Bitvavo incompleta o no compatible.'
	END,
	COALESCE(r.`created_at`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	COALESCE(r.`updated_at`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	1
FROM `ranked` r
WHERE r.`rn` = 1;
--> statement-breakpoint
-- Identidades duplicadas entre transacciones: se conserva la más reciente y se reporta el resto.
WITH `legacy` AS (
	SELECT
		t.`id` AS `transaction_id`,
		t.`user_id`,
		CASE
			WHEN json_valid(t.`remote_operation`)
				THEN COALESCE(
					NULLIF(trim(t.`external_id`), ''),
					NULLIF(trim(CAST(json_extract(t.`remote_operation`, '$.externalId') AS TEXT)), '')
				)
			ELSE NULLIF(trim(t.`external_id`), '')
		END AS `external_id`,
		t.`updated_at`
	FROM `transactions` t
	WHERE t.`external_id` IS NOT NULL OR t.`remote_operation` IS NOT NULL
),
`ranked` AS (
	SELECT
		l.*,
		ROW_NUMBER() OVER (
			PARTITION BY l.`user_id`, l.`external_id`
			ORDER BY l.`updated_at` DESC, l.`transaction_id` ASC
		) AS `rn`
	FROM `legacy` l
	WHERE l.`external_id` IS NOT NULL
)
INSERT INTO `integration_audit_events` (`id`, `user_id`, `provider`, `action`, `outcome`, `detail`, `created_at`)
SELECT
	'migrate-661-tx:' || r.`transaction_id`,
	r.`user_id`,
	'bitvavo',
	'migrate',
	'warning',
	json_object(
		'source', 'transactions',
		'transactionId', r.`transaction_id`,
		'externalId', r.`external_id`,
		'reason', 'Identidad externa duplicada; se conserva la transacción más reciente.'
	),
	CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM `ranked` r
WHERE r.`rn` > 1;
--> statement-breakpoint
-- Transacciones con detalle remoto pero sin identidad externa recuperable.
WITH `unmappable` AS (
	SELECT t.`id` AS `transaction_id`, t.`user_id`
	FROM `transactions` t
	WHERE t.`remote_operation` IS NOT NULL
		AND t.`external_id` IS NULL
		AND (
			NOT json_valid(t.`remote_operation`)
			OR NULLIF(trim(CAST(json_extract(t.`remote_operation`, '$.externalId') AS TEXT)), '') IS NULL
		)
)
INSERT INTO `integration_audit_events` (`id`, `user_id`, `provider`, `action`, `outcome`, `detail`, `created_at`)
SELECT
	'migrate-661-tx-unmappable:' || u.`transaction_id`,
	u.`user_id`,
	'bitvavo',
	'migrate',
	'warning',
	json_object(
		'source', 'transactions',
		'transactionId', u.`transaction_id`,
		'reason', 'Detalle remoto sin identidad externa recuperable; no se inventa una operación.'
	),
	CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM `unmappable` u;
--> statement-breakpoint
-- Operaciones omitidas que colisionan con una operación ya migrada desde un Movimiento.
INSERT INTO `integration_audit_events` (`id`, `user_id`, `provider`, `action`, `outcome`, `detail`, `created_at`)
SELECT
	'migrate-661-skipped-dup:' || s.`user_id` || ':' || s.`external_id`,
	s.`user_id`,
	'bitvavo',
	'migrate',
	'warning',
	json_object(
		'source', 'bitvavo_skipped',
		'externalId', s.`external_id`,
		'reason', 'Ya existe una operación migrada con la misma identidad; se conserva la del Movimiento.'
	),
	CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM `bitvavo_skipped` s
WHERE EXISTS (
	SELECT 1 FROM `provider_operations` po
	WHERE po.`connection_id` = 'bitvavo:' || s.`user_id` AND po.`external_id` = s.`external_id`
);
--> statement-breakpoint
INSERT INTO `provider_operations` (
	`id`, `user_id`, `connection_id`, `provider`, `external_id`, `executed_at`, `time_zone`,
	`side`, `instrument_id`, `symbol`, `quantity`, `unit_price`, `fee`, `amount`, `currency`,
	`compatibility`, `compatibility_reason`, `created_at`, `updated_at`, `version`
)
SELECT
	'bitvavo-op:' || s.`user_id` || ':' || s.`external_id`,
	s.`user_id`,
	'bitvavo:' || s.`user_id`,
	'bitvavo',
	s.`external_id`,
	CASE
		WHEN s.`executed_at` IS NOT NULL AND length(trim(s.`executed_at`)) > 0 THEN s.`executed_at`
		ELSE NULL
	END,
	NULL,
	NULL,
	NULL,
	NULL,
	NULL,
	NULL,
	NULL,
	NULL,
	NULL,
	'incompatible',
	COALESCE(NULLIF(trim(s.`reason`), ''), 'Operación omitida por Bitvavo.'),
	strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
	strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
	1
FROM `bitvavo_skipped` s
WHERE NOT EXISTS (
	SELECT 1 FROM `provider_operations` po
	WHERE po.`connection_id` = 'bitvavo:' || s.`user_id` AND po.`external_id` = s.`external_id`
);
--> statement-breakpoint
-- Vínculos de procedencia para cada Movimiento importado.
WITH `ranked` AS (
	SELECT
		t.`id` AS `transaction_id`,
		t.`user_id`,
		t.`created_at`,
		t.`updated_at`,
		COALESCE(
			NULLIF(trim(t.`external_id`), ''),
			CASE
				WHEN json_valid(t.`remote_operation`)
					THEN NULLIF(trim(CAST(json_extract(t.`remote_operation`, '$.externalId') AS TEXT)), '')
			END
		) AS `external_id`,
		ROW_NUMBER() OVER (
			PARTITION BY t.`user_id`, COALESCE(
				NULLIF(trim(t.`external_id`), ''),
				CASE
					WHEN json_valid(t.`remote_operation`)
						THEN NULLIF(trim(CAST(json_extract(t.`remote_operation`, '$.externalId') AS TEXT)), '')
				END
			)
			ORDER BY t.`updated_at` DESC, t.`id` ASC
		) AS `rn`
	FROM `transactions` t
	WHERE t.`external_id` IS NOT NULL OR t.`remote_operation` IS NOT NULL
)
INSERT INTO `movement_links` (
	`id`, `user_id`, `provider`, `connection_id`, `provider_operation_id`, `transaction_id`,
	`role`, `reason`, `confidence`, `linked_at`, `created_at`, `updated_at`, `version`
)
SELECT
	'bitvavo-link:' || r.`transaction_id`,
	r.`user_id`,
	'bitvavo',
	'bitvavo:' || r.`user_id`,
	po.`id`,
	r.`transaction_id`,
	'origin',
	'Migración Bitvavo',
	NULL,
	COALESCE(r.`updated_at`, r.`created_at`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	COALESCE(r.`created_at`, r.`updated_at`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	COALESCE(r.`updated_at`, r.`created_at`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	1
FROM `ranked` r
JOIN `provider_operations` po
	ON po.`connection_id` = 'bitvavo:' || r.`user_id`
	AND po.`external_id` = r.`external_id`
WHERE r.`rn` = 1
	AND r.`external_id` IS NOT NULL
	AND NOT EXISTS (
		SELECT 1 FROM `movement_links` ml
		WHERE ml.`transaction_id` = r.`transaction_id`
			OR ml.`provider_operation_id` = po.`id`
	);
--> statement-breakpoint
-- Vistas previas no convertibles: se reportan antes de descartarlas con su tabla.
INSERT INTO `integration_audit_events` (`id`, `user_id`, `provider`, `action`, `outcome`, `detail`, `created_at`)
SELECT
	'migrate-661-preview:' || p.`id`,
	p.`user_id`,
	'bitvavo',
	'migrate',
	'warning',
	json_object(
		'source', 'bitvavo_previews',
		'previewId', p.`id`,
		'reason', 'Vista previa de Bitvavo no convertible al modelo genérico.'
	),
	CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM `bitvavo_previews` p
WHERE p.`preview` IS NULL
	OR json_valid(p.`preview`) = 0
	OR json_type(p.`preview`) <> 'object'
	OR COALESCE(json_type(p.`preview`, '$.operations'), 'array') <> 'array'
	OR COALESCE(json_type(p.`preview`, '$.incompatible'), 'array') <> 'array';
--> statement-breakpoint
INSERT INTO `integration_previews` (
	`id`, `user_id`, `connection_id`, `provider`, `status`, `connection_version`,
	`range_from`, `range_to`, `preview`, `resolutions`, `created_at`, `updated_at`, `version`
)
SELECT
	p.`id`,
	p.`user_id`,
	'bitvavo:' || p.`user_id`,
	'bitvavo',
	CASE WHEN p.`status` IN ('pending', 'processing', 'complete') THEN p.`status` ELSE 'pending' END,
	COALESCE(
		json_extract(p.`preview`, '$.connectionVersion'),
		(SELECT ic.`version` FROM `integration_connections` ic WHERE ic.`id` = 'bitvavo:' || p.`user_id`),
		1
	),
	COALESCE(json_extract(p.`preview`, '$.from'), 0),
	COALESCE(json_extract(p.`preview`, '$.to'), 0),
	json_object(
		'id', p.`id`,
		'connectionId', 'bitvavo:' || p.`user_id`,
		'connectionVersion', COALESCE(
			json_extract(p.`preview`, '$.connectionVersion'),
			(SELECT ic.`version` FROM `integration_connections` ic WHERE ic.`id` = 'bitvavo:' || p.`user_id`),
			1
		),
		'provider', 'bitvavo',
		'accountId', json_extract(p.`preview`, '$.accountId'),
		'from', COALESCE(json_extract(p.`preview`, '$.from'), 0),
		'to', COALESCE(json_extract(p.`preview`, '$.to'), 0),
		'operations', json((
			SELECT json_group_array(json(op))
			FROM (
				SELECT json_object(
					'externalId', json_extract(item.value, '$.externalId'),
					'executedAt', json_extract(item.value, '$.executedAt'),
					'timeZone', json_extract(item.value, '$.timeZone'),
					'side', json_extract(item.value, '$.side'),
					'instrumentId', NULL,
					'symbol', json_extract(item.value, '$.symbol'),
					'quantity', json_extract(item.value, '$.quantity'),
					'unitPrice', json_extract(item.value, '$.unitPrice'),
					'fee', json_extract(item.value, '$.fee'),
					'amount', json_extract(item.value, '$.cashAmount'),
					'currency', json_extract(item.value, '$.currency'),
					'compatibility', 'compatible',
					'compatibilityReason', NULL,
					'candidates', json(COALESCE(json_extract(item.value, '$.candidates'), '[]')),
					'alreadyImported',
						CASE
							WHEN json_extract(item.value, '$.alreadyImported') IN (1, 'true')
								THEN json('true')
							ELSE json('false')
						END
				) AS `op`
				FROM json_each(COALESCE(json_extract(p.`preview`, '$.operations'), '[]')) item
				UNION ALL
				SELECT json_object(
					'externalId', json_extract(item.value, '$.externalId'),
					'executedAt', json_extract(item.value, '$.executedAt'),
					'timeZone', NULL,
					'side', NULL,
					'instrumentId', NULL,
					'symbol', NULL,
					'quantity', NULL,
					'unitPrice', NULL,
					'fee', NULL,
					'amount', NULL,
					'currency', NULL,
					'compatibility', 'incompatible',
					'compatibilityReason', json_extract(item.value, '$.reason'),
					'candidates', json('[]'),
					'alreadyImported', json('false')
				) AS `op`
				FROM json_each(COALESCE(json_extract(p.`preview`, '$.incompatible'), '[]')) item
			)
		))
	),
	CASE
		WHEN p.`resolutions` IS NOT NULL AND json_valid(p.`resolutions`)
			AND json_type(p.`resolutions`) = 'array' THEN p.`resolutions`
		ELSE NULL
	END,
	CASE
		WHEN p.`created_at` IS NOT NULL
			THEN strftime('%Y-%m-%dT%H:%M:%fZ', p.`created_at` / 1000.0, 'unixepoch')
		ELSE strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	END,
	CASE
		WHEN p.`created_at` IS NOT NULL
			THEN strftime('%Y-%m-%dT%H:%M:%fZ', p.`created_at` / 1000.0, 'unixepoch')
		ELSE strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	END,
	1
FROM `bitvavo_previews` p
WHERE p.`preview` IS NOT NULL
	AND json_valid(p.`preview`) = 1
	AND json_type(p.`preview`) = 'object'
	AND COALESCE(json_type(p.`preview`, '$.operations'), 'array') = 'array'
	AND COALESCE(json_type(p.`preview`, '$.incompatible'), 'array') = 'array';
--> statement-breakpoint
DROP TABLE `bitvavo_previews`;
--> statement-breakpoint
DROP TABLE `bitvavo_skipped`;
--> statement-breakpoint
DROP TABLE `bitvavo_connections`;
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
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	CHECK (`type` <> 'investment' OR `destination_account_id` IS NOT NULL),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `transactions_new` (
	`id`, `user_id`, `account_id`, `category_id`, `destination_account_id`, `type`, `date`,
	`description`, `amount_minor`, `currency`, `time`, `declared`, `accounting_month`,
	`created_at`, `updated_at`, `version`
)
SELECT
	`id`, `user_id`, `account_id`, `category_id`, `destination_account_id`, `type`, `date`,
	`description`, `amount_minor`, `currency`, `time`, `declared`, `accounting_month`,
	`created_at`, `updated_at`, `version`
FROM `transactions`;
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
PRAGMA foreign_keys=ON;
