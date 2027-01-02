-- El mapeo de Stock Events guarda de qué instrumento es: hasta ahora se deducía del ticker
-- (`findMapping`, src/domain/stockevents/symbol-mapping.ts). Los que ya hay se rellenan con esas
-- mismas reglas, y solo si el resultado es un único instrumento de esa persona y ningún otro mapeo
-- cae en él. Los demás quedan en NULL y se siguen deduciendo. No cambia ninguna otra columna.
ALTER TABLE `stockevents_symbol_mappings` ADD COLUMN `instrument_id` text REFERENCES `market_instruments`(`id`);
--> statement-breakpoint
WITH `mapping` AS (
  SELECT `id`, `user_id`, upper(`stockevents_symbol`) AS `ticker` FROM `stockevents_symbol_mappings`
),
`owned` AS (
  SELECT u.`user_id`, i.`id`, i.`normalized_symbol` AS `symbol`,
    CASE WHEN i.`asset_class` IS 'crypto' OR i.`market` = 'cripto'
      THEN 'CRYPTO' ELSE upper(trim(i.`market`)) END AS `suffix`,
    (i.`asset_class` IS 'crypto' OR i.`market` = 'cripto') AS `is_coin`
  FROM `user_instruments` u JOIN `market_instruments` i ON i.`id` = u.`instrument_id`
  WHERE i.`normalized_symbol` <> ''
),
-- El ticker es el símbolo del instrumento, tal cual.
`exact` AS (
  SELECT o.`user_id`, o.`id` AS `instrument_id`, m.`id` AS `mapping_id`
  FROM `owned` o JOIN `mapping` m ON m.`user_id` = o.`user_id` AND m.`ticker` = o.`symbol`
),
-- El ticker es el símbolo y un sufijo de mercado de dos letras o más (PPFB.XETRA).
`suffixed` AS (
  SELECT o.`user_id`, o.`id` AS `instrument_id`, m.`id` AS `mapping_id`,
    substr(m.`ticker`, length(o.`symbol`) + 2) = o.`suffix` AS `same_market`,
    count(*) OVER (PARTITION BY o.`user_id`, o.`id`) AS `candidates`,
    (SELECT count(*) FROM `owned` r
      WHERE r.`user_id` = o.`user_id` AND r.`symbol` = o.`symbol` AND r.`is_coin` = o.`is_coin`
    ) AS `rivals`
  FROM `owned` o JOIN `mapping` m ON m.`user_id` = o.`user_id`
    AND substr(m.`ticker`, 1, length(o.`symbol`) + 1) = o.`symbol` || '.'
    AND length(m.`ticker`) >= length(o.`symbol`) + 3
    AND substr(m.`ticker`, length(o.`symbol`) + 2) NOT GLOB '*[^A-Z]*'
    AND (substr(m.`ticker`, length(o.`symbol`) + 2) = 'CRYPTO') = o.`is_coin`
  WHERE NOT EXISTS (
    SELECT 1 FROM `owned` n WHERE n.`user_id` = o.`user_id` AND n.`symbol` = m.`ticker`
  )
),
`pair` AS (
  SELECT `user_id`, `instrument_id`, `mapping_id` FROM `exact`
  UNION ALL
  SELECT `user_id`, `instrument_id`, `mapping_id` FROM `suffixed` s
  WHERE (`same_market` OR (`candidates` = 1 AND `rivals` = 1))
    AND NOT EXISTS (
      SELECT 1 FROM `exact` e
      WHERE e.`user_id` = s.`user_id` AND e.`instrument_id` = s.`instrument_id`
    )
),
`settled` AS (
  SELECT `instrument_id`, `mapping_id`,
    count(*) OVER (PARTITION BY `mapping_id`) AS `instruments`,
    count(*) OVER (PARTITION BY `user_id`, `instrument_id`) AS `mappings`
  FROM `pair`
)
UPDATE `stockevents_symbol_mappings`
SET `instrument_id` = (
  SELECT s.`instrument_id` FROM `settled` s WHERE s.`mapping_id` = `stockevents_symbol_mappings`.`id`
)
WHERE `id` IN (SELECT `mapping_id` FROM `settled` WHERE `instruments` = 1 AND `mappings` = 1);
--> statement-breakpoint
CREATE UNIQUE INDEX `stockevents_symbol_mappings_user_id_instrument_id_idx` ON `stockevents_symbol_mappings` (`user_id`,`instrument_id`) WHERE `instrument_id` IS NOT NULL;
