-- El año a cuyo 1 de enero corresponde el saldo inicial. Hasta ahora se leía como el
-- año en curso: las cuentas que ya había son de 2026. El repositorio lo escribe siempre.
ALTER TABLE `accounts` ADD COLUMN `opening_year` integer DEFAULT 2026 NOT NULL;
