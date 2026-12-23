-- #703: la cuenta se lleva a mano. El cierre de mes no dice qué le falta; su
-- estado y sus importes no cambian. 0 en las cuentas que ya existen.
ALTER TABLE `accounts` ADD COLUMN `is_manual_close` integer NOT NULL DEFAULT 0;
