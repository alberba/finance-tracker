-- #694: una operación en otra divisa guarda el cambio con el que se apuntó. El
-- importe del movimiento queda en la moneda de su fila (la base); `unit_price` y
-- `fee_minor`, en `currency`. `exchange_rate` es lo que valía una unidad de
-- `currency` en la moneda del movimiento, como TEXT decimal normalizado, igual
-- que el precio unitario. `shown_in` dice cuál de los dos importes se enseña
-- como principal. NULL en las dos: la operación va en la moneda del movimiento,
-- o es anterior a esto y nadie apuntó su cambio.
ALTER TABLE `investment_trade_details` ADD COLUMN `exchange_rate` text CHECK (`exchange_rate` IS NULL OR CAST(`exchange_rate` AS REAL) > 0);
--> statement-breakpoint
ALTER TABLE `investment_trade_details` ADD COLUMN `shown_in` text CHECK (`shown_in` IN ('base', 'operation'));
