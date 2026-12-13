# Contexto de la pestaña Presupuesto

## Vista actual

La ruta `/presupuesto` abre la sección `#budget`. Las pestañas Gastos, Ingresos e Inversión
seleccionan el tipo; Gastos está activo al entrar. Cada tipo muestra su resumen anual y una
tabla de categorías por mes.

En escritorio, el selector ofrece 3 meses, 6 meses o Año y recuerda el rango por dispositivo.
La ventana inicial de tres meses incluye el anterior, el actual y el siguiente, ajustándose a
los límites del año. Las flechas desplazan la ventana sin salir del año.
En móvil, la tabla muestra una columna de mes y la edición se realiza en el panel de categoría.

El resumen distingue presupuesto anual, real hasta hoy, importe restante y desvío de los meses
cerrados. Los meses futuros no muestran importe real; el mes en curso aún no se juzga como cerrado.
Un exceso es favorable para ingresos y desfavorable para gastos e inversión.

Los importes se editan directamente en las celdas de escritorio o en el panel que abre cada
categoría, donde se planifican los doce meses. La UI admite decimales y rechaza valores que no
se pueden interpretar o son negativos.

## Archivos y recorrido técnico

1. `src/neon/app/AppWorkspace.vue` monta `src/neon/sections/budget/NeonBudgetSection.vue`,
   que reparte la portada y las pantallas Revisar, Preparar y El año. Cada pantalla lee
   `useBudgetStore` a través de su sesión (`month-session.ts`, `review-session.ts`,
   `prepare-session.ts`); el plan anual de una categoría se edita en
   `NeonBudgetPlanPanel.vue`.
2. `src/domain/budget/view-model.ts` calcula filas, importes reales a partir de movimientos,
   estados de mes, desvíos, tonos y ventanas. Acepta una fecha para probar los cálculos con un
   reloj fijo.
3. Preparar valida cada importe y llama a `updateBudgetValue(categoryId, year, month, value)` del
   store; el panel del plan anual llama a `saveBudgetPlan(categoryId, year, plan)`. El año viaja
   explícito en la intención: editar una celda de otro año no depende del año activo.
4. `src/stores/budget.ts` actualiza las celdas del estado compartido (un upsert por su clave
   natural). Guardar el plan hace un solo commit y sincroniza únicamente los meses que cambiaron.
5. El store envía cada celda con `publishBudgetCellSet` (`src/lib/client/budget-write.ts`),
   que espera solo a que el `create` de la categoría aterrice en la cola si aún está en curso
   (#624). La clave de
   la celda incluye el id del servidor de la categoría, el año explícito y el mes `1..12`.
6. En una sesión autenticada, la cola envía los comandos al servidor y la proyección recupera
   el estado persistido. El recorrido completo está en [sync](../../architecture/sync.md).
   El demo mantiene su persistencia local aislada en `src/scripts/app.ts`.

El estado que consume la UI guarda las celdas en `state.budgetCells`:
`{ categoryId, year, month, amount }` más el `id` y la `version` de su fila (#624), con
`month` de `1..12` (ADR 0008). El plan de un año por
categoría es una lectura derivada (`plannedYear` en `src/lib/budget-cells.ts`), nunca un array
guardado; las celdas de todos los años conviven en la misma colección.

## Pruebas y puntos sensibles

- `tests/e2e/neon-budget.spec.ts`: fijar el límite de una categoría y ver lo que
  queda, una categoría pasada tras apuntar un gasto y el plan anual desde su panel.
- `tests/unit/neon-budget-month-view-model.test.ts`, `neon-budget-review-view-model.test.ts`,
  `neon-budget-prepare-view-model.test.ts` y `neon-budget-year-view-model.test.ts`: cifras,
  estados y etiquetas de «Este mes», Revisar, Preparar y El año.
- `tests/unit/budget-view-model.test.ts`: estados de mes, tonos, ventanas y barras.
- `tests/unit/budget-store-sync.test.ts`: edición y encolado desde el store.
- `tests/integration/d1/round-trip/budget.test.ts`: persistencia con el store real y SQLite,
  incluida la primera edición, el mes y el aislamiento entre años.

Los locators usan roles y etiquetas, además de `data-budget-type`, `data-budget-months`,
`data-budget-row` y `data-budget-cell`. Revisa los Page Objects al cambiar esas superficies.
Conserva la resolución de categoría antes de encolar la celda y la conversión de mes; son parte
de la persistencia, aunque la edición local ya se vea en pantalla.
