-- La persona dijo que este movimiento apuntado a mano no es ninguno de los que
-- trajo un proveedor, aunque coincidan. Se marcan los que ya había: por ellos no
-- se pregunta.
ALTER TABLE `transactions` ADD COLUMN `not_imported` integer DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE `transactions` SET `not_imported` = 1
  WHERE `type` = 'investment' AND `id` NOT IN (SELECT `transaction_id` FROM `movement_links`);
