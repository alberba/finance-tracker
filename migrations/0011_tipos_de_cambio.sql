-- #504: tipos de cambio, comunes a todos los usuarios. Una fila por divisa y
-- día con lo que vale una unidad en euros; el tipo entre otras dos divisas sale
-- de cruzar dos filas. `quoted_on` es el día del que es el tipo (en fin de
-- semana o festivo, el último anterior con mercado). `final` = 1: se leyó con el
-- día ya cerrado y no se vuelve a pedir; 0: el último tipo visto ese día.
CREATE TABLE `exchange_rates` (
	`currency` text NOT NULL,
	`day` text NOT NULL,
	`eur_value` real NOT NULL CHECK (`eur_value` > 0),
	`quoted_on` text NOT NULL,
	`final` integer NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`currency`, `day`)
);
