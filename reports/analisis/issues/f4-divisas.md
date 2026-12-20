## Problema

Las inversiones en divisa se suman como si 1 USD = 1 EUR. `getExchangeRate` devuelve 1 cuando falta la tasa y producción no pasa `fxRates`; además `projectAccount` descarta la moneda de la cuenta y los movimientos con `movementCurrency` se restan en crudo. Con 10 acciones a 200 USD y EUR/USD 1,08, la app muestra 2.000 € en vez de 1.851,85 €; una compra de 200 USD resta 200 al efectivo EUR.

## Resultado

- La valoración de una posición en divisa se convierte a la moneda base con una tasa real y una fecha.
- El total de la cartera, el capital invertido y el efectivo de una cuenta en divisa usan la misma conversión.
- Si no hay tasa, la posición se marca como no convertible y no se suma con 1:1; no se inventa un valor.
- La UI muestra la divisa original y la convertida cuando difieren.

**Sin cambios:** los importes originales de cada movimiento se conservan; no se reescriben.

## Decisiones pendientes

- Fuente de las tasas: Yahoo, proveedor dedicado o tabla manual. Propuesta: reutilizar el proveedor de mercado con caché y marcar la tasa como obsoleta.
- ¿Se convierte también el efectivo de cuentas con moneda distinta o solo los instrumentos? Propuesta: ambos, con la misma tasa y fecha.

## Para implementar

**Objetivo:** `getExchangeRate`, `buildInstrumentValuation`, `projectAccount`/`v2-state-projection` y los agregados de Inversión/Patrimonio.

**Terminado cuando:**
- [ ] Un test con 10 títulos a 200 USD y EUR/USD 1,08 devuelve 1.851,85 €.
- [ ] El efectivo de una cuenta USD se convierte al agregar, sin restar dólares a euros.
- [ ] Sin tasa, la posición queda fuera del total y muestra «sin conversión».
- [ ] La tasa y su fecha quedan visibles o auditables.

**Evidencia:** auditoría del 2026-11-17; `getExchangeRate` devuelve 1 por defecto y `projectAccount` no conserva `currency`. Verificado por lectura.

**Dónde mirar:** `getExchangeRate`, `fxRates`, `projectAccount`, `movementCurrency`, `computeAccountBalance`.

**Fuera de alcance:** valoración a mercado (issue aparte), splits/dividendos.
