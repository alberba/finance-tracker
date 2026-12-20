## Problema

El precio unitario de una operación se guarda en céntimos (`priceMinor`, dos decimales). Un precio de 0,00001234 € (por ejemplo SHIB) se redondea a 0; tras recargar, el precio medio y la edición de la operación quedan rotos. En acciones con cuatro decimales también se pierde precisión. El importe de la operación sí está en céntimos y es correcto; el problema es solo el precio por título.

## Resultado

- El precio unitario conserva al menos 8 decimales (idealmente 12) y sobrevive a un round-trip por IndexedDB, D1 y SQLite.
- Los importes monetarios siguen en unidades menores de 2 decimales; no se cambia su precisión.
- Una migración convierte los precios existentes sin pérdida y es reversible/auditable.
- La UI y el cálculo de precio medio usan el valor completo, no el redondeado.

**Sin cambios:** el importe, la comisión, las unidades y el TWR no cambian de escala.

## Decisión pendiente

- Formato de almacenamiento: entero escalado (p. ej. 1e8) o TEXT decimal. Propuesta: TEXT decimal normalizado para no depender de un entero de 64 bits; el agente puede elegir el que mantenga exactitud y sea compatible con D1/SQLite.

## Para implementar

**Objetivo:** `priceMinor` en `investment_trade_details`, repositorios de movimientos/recurrentes/Bitvavo, `unitPrice` en el dominio y la migración `migrations-v2`.

**Terminado cuando:**
- [ ] Un test de round-trip con 0,00001234 devuelve el mismo precio y el precio medio correcto.
- [ ] La migración convierte los valores existentes y un test de integración la aplica dos veces sin pérdida.
- [ ] El alta, la edición, la importación Bitvavo y las recurrentes comparten el mismo formato.
- [ ] `pnpm test` y `pnpm build` pasan.

**Evidencia:** auditoría del 2026-11-17; `priceMinor: toMinorUnits(operation.unitPrice, currency)` redondea a 2 decimales y la lectura lo divide entre 100. Verificado por lectura.

**Dónde mirar:** `investment_trade_details.price_minor`, `transactionsRepository.create/update`, `bitvavo.ts`, `recurring-rules.ts`, `pending-movements.ts`, `unitPrice`.

**Fuera de alcance:** cambiar la precisión de los importes monetarios, divisas, splits.
