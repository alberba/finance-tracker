## Problema

La portada de Inversión valora la cartera con el coste de los aportes, no con la cotización. Con 10 títulos comprados a 100 € y una cotización de 120 €, la tarjeta muestra 1.000 € y una rentabilidad del 0 %, mientras el bloque de cotizaciones muestra 1.200 €. La cifra principal no responde a «cómo va la cartera» y la rentabilidad sale 0 % por construcción.

## Resultado

- La cifra principal de Inversión usa la valoración de mercado del mes en curso, con el estado de la cotización (fresca, obsoleta o no disponible).
- La rentabilidad se calcula contra el capital invertido y refleja la variación de mercado, no solo los aportes.
- Si no hay cotización, se usa el último valor conocido y se marca como obsoleto; no se muestra un 0 % engañoso.
- El histórico sin cotización conserva el comportamiento actual y se identifica como coste.

**Sin cambios:** los aportes, el capital invertido, el TWR y los snapshots guardados siguen siendo la fuente del histórico; no se reescriben movimientos.

## Decisiones pendientes

- ¿La cifra principal debe ser siempre mercado, o mercado solo para el mes en curso y coste para meses cerrados? Propuesta: mercado para el mes en curso; coste para el histórico sin cotización.

## Para implementar

**Objetivo:** `computeInvestmentPortfolioValueForReturnMode`, `computeInvestmentValue` y los view-models de Inversión (`domain/investment`, `neon/sections/investment`), usando `buildPortfolioValuation`/`marketStore.valuation` para el mes en curso.

**Terminado cuando:**
- [ ] Un test con 10 títulos a 100 € y cotización 120 € devuelve 1.200 € y +20 % en el mes en curso.
- [ ] Sin cotización, el valor usa el último dato y el estado «obsoleto»; no aparece 0 %.
- [ ] Un snapshot cerrado sigue mandando en su mes y el histórico no cambia.
- [ ] La tarjeta, el detalle de posición y el total usan la misma cifra.

**Evidencia:** auditoría del 2026-11-17; `computeInvestmentPortfolioValueForReturnMode` devuelve `wealth.investment`; `computeInvestedCapital` suma los mismos aportes. Verificado por lectura.

**Dónde mirar:** `computeInvestmentPortfolioValueForReturnMode`, `computeInvestmentValue`, `buildPortfolioValuation`, `InvestmentQuotesBlock`, `NeonInvestmentSection`.

**Fuera de alcance:** conversión de divisa (issue aparte), splits/dividendos, TWR.
