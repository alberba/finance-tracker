# Contrato contable de Bitvavo: evidencia y recaptura (#189)

El contrato lo aplica `readOperation` en `src/lib/server/bitvavo/client.ts`: `priceAmount` es
precio unitario en EUR, el flujo EUR (`sentAmount` en compra, `receivedAmount` en venta) es bruto
(`cantidad × precio`) y `feesAmount` es una comisión EUR aparte. Este documento guarda lo que el
código no puede contar: de dónde sale esa lectura, qué se supuso y cómo volver a capturar ejemplos
si Bitvavo cambia.

## Qué está verificado y qué no

- **Verificado:** una compra y una venta reales con comisión, de `GET /v2/account/history`
  (intervalo UTC 2025-10-03 a 2026-10-04, consultado el 2026-10-03). Sus igualdades decimales
  exactas solo encajan con precio unitario y flujo bruto. Saneadas en
  `tests/unit/fixtures/bitvavo-real-sanitized.json`, que lleva su procedencia.
- **Supuesto autorizado por el usuario, no observado:** la comisión cero llega como
  `feesAmount: "0"` y `feesCurrency: "EUR"`. No hubo ninguna operación sin comisión en el
  intervalo. Las variantes de `tests/unit/fixtures/bitvavo-zero-fee-assumed.json` son sintéticas.
  No se extiende a comisiones en cripto ni a moneda nula o ausente.
- **Sin verificar:** el contraste con la UI o el CSV de Bitvavo y los permisos reales de la clave
  (se pidió una de solo lectura; no se inspeccionó).
- La documentación de [historial de cuenta](https://docs.bitvavo.com/docs/rest-api/get-transaction-history/)
  no aclara si `priceAmount` es unitario o total, y su ejemplo de venta muestra EUR enviados: no se
  toma como evidencia.

Si una respuesta real no cumple las igualdades (más allá del ruido de coma flotante que tolera
`matchesGross`), se trata como incompatible y se recaptura antes de flexibilizar el contrato.

## Recapturar ejemplos

`scripts/bitvavo-contract.ts` solo hace GET al historial, no sigue redirecciones ni imprime
cuerpos de error, y escribe en `.scratch/bitvavo/` (ignorado por Git, permisos 0600, sin
sobrescribir).

1. Crea en una cuenta normal una clave de **solo lectura** y guárdala fuera del repo
   (`BITVAVO_API_KEY`, `BITVAVO_API_SECRET`). Si falla por permisos, no los amplíes.
2. Captura un intervalo corto con una compra y una venta (`--to` exclusivo, medianoches UTC):

   ```sh
   bun --env-file=/ruta/privada/bitvavo.env scripts/bitvavo-contract.ts capture --from 2025-01-01 --to 2025-02-01
   ```

   Deja `capture.json` y `analysis.json`, con las hipótesis (precio unitario o total, flujo bruto
   o neto) compatibles con cada ejemplo. Una coincidencia matemática no sustituye mirar el detalle
   de la operación en Bitvavo; con cantidad uno o comisión cero puede haber varias.

3. Tras contrastarlo, sanea sin credenciales y revisa el resultado antes de versionarlo: cambia ids
   y fechas y escala los importes por un mismo factor, lo que no garantiza anonimato:

   ```sh
   bun scripts/bitvavo-contract.ts sanitize --price-kind unit
   ```
