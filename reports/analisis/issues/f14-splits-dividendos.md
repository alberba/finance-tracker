## Problema

La cartera no entiende splits ni dividendos. Tras un split 2:1, 10 títulos comprados a 100 € con cotización post-split de 50 € se siguen valorando como 10 × 50 = 500 €, un −50 % ficticio. Un dividendo cobrado como ingreso no entra en el TWR de la cartera. El usuario ve una rentabilidad que no corresponde a la realidad corporate action.

## Resultado

- Se puede registrar un split (factor y fecha) y la posición ajusta títulos y coste; el valor de mercado no cambia por el split.
- Se puede registrar un dividendo (importe, fecha, moneda) y entra como flujo de la cartera en el TWR, sin contarlo como aporte.
- El histórico muestra el efecto del split/dividendo y permite corregirlo.
- Si el bróker no lo envía, se puede introducir a mano.

**Sin cambios:** las compras/ventas normales, el precio medio y el TWR de aportes siguen igual.

## Decisiones pendientes

- ¿Splits y dividendos se introducen a mano en esta primera versión o se importan de Bitvavo/Yahoo? Propuesta: manual primero, con el modelo preparado para importar.
- ¿El dividendo se reinvierte automáticamente o queda como efectivo? Propuesta: efectivo; la reinversión es una compra normal.
- ¿Se modelan splits inversos y fracciones? Propuesta: sí, mismo factor.

## Para implementar

**Objetivo:** modelo de corporate actions, cálculo de títulos/coste en `valuation.ts`/`calculations.ts`, TWR en `contributions.ts`, UI de Inversión.

**Terminado cuando:**
- [ ] Un test de split 2:1 mantiene el valor de mercado y ajusta títulos/coste.
- [ ] Un test de dividendo lo suma al TWR como flujo, no como aporte.
- [ ] La UI permite crear/editar/borrar una corporate action y ve el efecto.
- [ ] El histórico y el precio medio son coherentes tras recargar.

**Evidencia:** auditoría del 2026-11-17; `Transaction`/`Instrument` no tienen factor de split ni dividendo; la operación solo guarda `side/units/price/fee`. Verificado por lectura.

**Dónde mirar:** `Transaction`, `Instrument`, `calculateInstrumentUnits`, `buildInstrumentValuation`, `computeContributionMetrics`, `domain/investment`.

**Fuera de alcance:** fiscalidad, retenciones, importación automática de proveedores.
