-- El cierre guarda qué tenía la cuenta ese día, como JSON por id de
-- instrumento: lo que valía, o null si no tenía precio. Así lo que no cotiza se
-- queda con el resto. NULL en los cierres anteriores, que se reparten por coste.
ALTER TABLE `snapshot_balances` ADD COLUMN `parts` text;
