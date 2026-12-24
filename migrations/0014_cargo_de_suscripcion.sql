-- El movimiento de un cargo de suscripción guarda qué suscripción lo generó y
-- la fecha del cargo: es su clave natural, y el índice único impide que dos
-- pestañas o dos dispositivos apunten el mismo cargo dos veces. No cambia al
-- editar el movimiento. `subscription_id` no es clave foránea a propósito: al
-- borrar la suscripción sus gastos se conservan, y un cargo que llegue tarde
-- debe seguir chocando con el ya guardado. NULL en el resto de movimientos y en
-- los cargos anteriores a esto; el índice no compara los NULL.
ALTER TABLE `transactions` ADD COLUMN `subscription_id` text;
--> statement-breakpoint
ALTER TABLE `transactions` ADD COLUMN `subscription_charge_date` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `transactions_subscription_charge_idx` ON `transactions` (`user_id`,`subscription_id`,`subscription_charge_date`);
