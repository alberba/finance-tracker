# 05 — Calidad y valor de los tests

**Nota de baseline.** Durante la auditoría el checkout avanzó de `52032405` a `c066124c` (fast-forward de `origin/epic/neon-de-garaje`, merge #486). Los recuentos del encargo (120/55/63/63) son del árbol anterior; este informe describe `c066124c`. A cierre: **130 ficheros unit (1.211 casos), 60 component (255), 59 integration (387) y 44 specs E2E (224 casos; 73 ficheros con páginas y fixtures)**. El árbol se movió solo: no modifiqué código, tests ni configs.

## Veredicto

La suite es grande y en general está bien intencionada, pero **la cobertura no mide lo que se está construyendo y no se ejecuta en CI**. El segundo problema es de encuadre: el E2E de PR solo corre `@smoke`, y tres casos marcados `@smoke` están en `testIgnore`, así que nunca entran en ese job. El resto es optimización: duplicación móvil/escritorio, un page object desmesurado, sharding con historial viejo y tests de estética que el propio estándar prohíbe.

## Inventario y módulos mal cubiertos

| Capa | Ficheros | Casos | Entorno |
|---|---:|---:|---|
| Unit | 130 | 1.211 | Node |
| Component | 60 | 255 | happy-dom |
| Integration | 59 | 387 | better-sqlite3 + migraciones |
| E2E | 44 specs (73 ficheros) | 224 | 4 configs Playwright |

**Lo que no está medido.** `coverage.include` solo cubre `src/components/**/*.vue`, `composables`, `domain`, `lib`, `services` y `stores` ([vitest.config.ts:13](/Users/albertsalom/Proyectos/finance-tracker/vitest.config.ts:13)). Quedan fuera `src/neon` (23.642 líneas), `src/db` (7.013), `src/pages` (1.947) y `src/scripts` (3.166): **≈35.800 líneas, ~48 % del código**. Es especialmente grave en `src/neon`: los 16 ficheros `tests/unit/neon-*.test.ts` suman 4.118 líneas de tests nuevos para view-models que la cobertura no cuenta ([neon-budget-year-view-model.test.ts:1](/Users/albertsalom/Proyectos/finance-tracker/tests/unit/neon-budget-year-view-model.test.ts:1)). El esfuerzo de testear la migración no aparece en ninguna métrica.

**Módulos críticos sin test directo** (referencia por nombre en toda la suite): `src/lib/client/pending-overlay.ts` (solo lo importa `sync.ts`), `src/lib/server/wipe-user-data.ts` (usado por reset/import), `src/scripts/charts.ts`, `src/services/reports-api.ts`, `src/components/investment/ContributionWorkflowPanel.vue` (18,7 kB, solo E2E) y `src/components/budget/BudgetTable.vue` (17,3 kB). De 141 componentes `.vue`, 62 aparecen en tests de componente; 79 no. De 26 composables, 6 aparecen en tests (algunos se cubren indirectamente por componentes/E2E). Auth, sync, import/export, migraciones, dinero y fechas sí tienen capas serias: ahí no hay hueco grave.

## Hallazgos

### Alto

**1. La cobertura no se ejecuta en CI y el informe es de agosto.** CI corre `pnpm test` ([playwright.yml:70](/Users/albertsalom/Proyectos/finance-tracker/.github/workflows/playwright.yml:70)); `test:coverage` solo existe como script manual ([package.json:31](/Users/albertsalom/Proyectos/finance-tracker/package.json:31)) y ningún workflow ni `test:all` lo invoca. Los umbrales 29/29/28/26 ([vitest.config.ts:27](/Users/albertsalom/Proyectos/finance-tracker/vitest.config.ts:27)) no se comprueban nunca. El `coverage/` existente es del **2026-08-12**, generado con Istanbul (el config actual usa v8), solo lista `lib/` y anuncia 98,76 % ([coverage/index.html:119](/Users/albertsalom/Proyectos/finance-tracker/coverage/index.html:119)). Es un dato obsoleto y engañoso. *Impacto:* falsa confianza y umbral decorativo. *Esfuerzo:* S (job `pnpm test:coverage` o `--coverage` en el job de Vitest). *Confianza:* alta.

**2. PR solo prueba `@smoke`, y tres `@smoke` no pueden ejecutarse.** El job de PR lanza `test:e2e:smoke` y auth smoke ([playwright.yml:113](/Users/albertsalom/Proyectos/finance-tracker/.github/workflows/playwright.yml:113)); sync v2, multi-usuario, offline y Bitvavo solo van en la regresión semanal. Peor: `bitvavo.spec.ts:9` y `movement-commands.spec.ts:6,108` están etiquetados `@smoke`, pero los tres specs están en el `testIgnore` de los proyectos desktop ([playwright.config.ts:25](/Users/albertsalom/Proyectos/finance-tracker/playwright.config.ts:25)), y mobile-chrome solo hace `testMatch` de los móviles ([playwright.config.ts:44](/Users/albertsalom/Proyectos/finance-tracker/playwright.config.ts:44)). Resultado: **3 de 19 etiquetas `@smoke` son inalcanzables en el smoke de PR**. Un cambio de sync/offline puede mezclarse sin E2E de sync. *Impacto:* alto en el área más delicada. *Esfuerzo:* S (quitar esos specs del ignore para smoke o añadir un job sync-smoke). *Confianza:* alta.

**3. Duplicación móvil/escritorio y siete copias del mismo invariante.** Los seis `neon-*-mobile.spec.ts` (26 casos) repiten recorridos que ya existen en su versión desktop: crear objetivo, editar movimiento, abrir posición, revisar presupuesto, etc. ([neon-goals-mobile.spec.ts:41](/Users/albertsalom/Proyectos/finance-tracker/tests/e2e/neon-goals-mobile.spec.ts:41) frente a [neon-goals.spec.ts:35](/Users/albertsalom/Proyectos/finance-tracker/tests/e2e/neon-goals.spec.ts:35)). Y el chequeo de 44 px está copiado **siete veces** (budget-mobile:152, dashboard-mobile:132, goals-mobile:82, investment-mobile:101, mobile-frame:112, transactions-mobile:111, wealth-mobile:102). El estándar pide diferencia de comportamiento concreta por viewport, no repetir el contrato ([CODING_STANDARDS.md:130](/Users/albertsalom/Proyectos/finance-tracker/CODING_STANDARDS.md:130)). *Impacto:* coste y flakiness sin cobertura nueva. *Esfuerzo:* M (conservar solo lo móvil-específico: hojas, marco, 44 px en un único test del shell). *Confianza:* alta.

### Medio

**4. Sharding con historial viejo.** `functional-durations.json` tiene 18 entradas y 116 casos; hay 37 specs funcionales. Sigue el fantasma `logout.spec.ts` (borrado) en la línea 34, y faltan 20 specs actuales, incluidos los seis móviles nuevos. Los que faltan se estiman con la media (≈3,2 s/caso), que subestima flujos de informe y móviles. *Impacto:* desbalanceo de shards y riesgo para el presupuesto de 6 min. *Esfuerzo:* S (regenerar desde blob reports). *Confianza:* alta.

**5. Presupuesto incoherente con los timeouts.** El job `budget` exige <360 s de reloj ([browser-regression.yml:130](/Users/albertsalom/Proyectos/finance-tracker/.github/workflows/browser-regression.yml:130)), pero el job de sync tiene `timeout-minutes: 10` (línea 67) y corre con `workers: 1` ([playwright.sync-v2.config.ts:14](/Users/albertsalom/Proyectos/finance-tracker/playwright.sync-v2.config.ts:14)). Si sync tarda 7 min, el presupuesto falla aunque el job haya pasado. *Impacto:* rojo semanal que no señala la causa. *Esfuerzo:* S (alinear timeout o excluir sync del reloj global). *Confianza:* alta.

**6. Integración recrea y migra la base por test.** `createTestDb()` aplica las 22 migraciones (182 statements) en cada llamada ([setup.ts:70](/Users/albertsalom/Proyectos/finance-tracker/tests/integration/d1-v2/setup.ts:70)); hay 45 puntos de creación, la mayoría en `beforeEach`. Con 387 casos, se repiten decenas de miles de statements. El comentario de `docs/testing.md:39` ya documenta un timeout por este coste en la CLI de reparación, pero no se generalizó. *Impacto:* suite de integración más lenta de lo necesario. *Esfuerzo:* M (plantilla migrada una vez por worker + copia/backup por test). *Confianza:* media-alta (estructural; no medí tiempos).

**7. `FinanceTrackerPage.ts` es un god object frágil.** 1.289 líneas, 185 locators y ~60 helpers usados por un solo spec. Mezcla navegación, siembra, aserciones y parseo de dinero (`expectTransactionPanelAtTop`, `waitForSync`, `parseMoneyText`). `waitForSync` usa `networkidle` y espera `Sincronizado` dos veces con 15 s ([FinanceTrackerPage.ts:1206](/Users/albertsalom/Proyectos/finance-tracker/tests/e2e/pages/FinanceTrackerPage.ts:1206)); el propio `offline-sync.spec.ts:36` advierte que `networkidle` no es fiable con sync v2. `filterTransactionsMonth` hace hasta 24 clics y asume 2026 por defecto (línea 625). *Impacto:* lentitud, fallos de timing y mantenimiento caro. *Esfuerzo:* M (partir por sección; esperar la respuesta del comando, no la red). *Confianza:* alta.

**8. Tests de estética y de clases.** 14 aserciones de clases Tailwind en 6 ficheros: `AllocationBar.test.ts:39`, `InkBand.test.ts:37`, `AppSection.test.ts:16`, `BaseField.test.ts:58`, `FigureStrip.test.ts:32`, `LedgerTable.test.ts:53`. Y el E2E comprueba color de fondo y fuentes cargadas ([design-toggle.spec.ts:62,88](/Users/albertsalom/Proyectos/finance-tracker/tests/e2e/design-toggle.spec.ts:62)). El estándar dice que si cambiar colores o tipografía lo rompe, el test probaba diseño y debe revisarse a mano (`CODING_STANDARDS.md:97`). *Impacto:* rompen en cada rediseño y no detectan regresiones de comportamiento. *Esfuerzo:* S. *Confianza:* alta.

**9. Un test replica el algoritmo que dice probar.** `finance-tracker.spec.ts:31-82` recalcula en `page.evaluate` el orden de categorías por uso y lo compara con el `<select>`. Si cambia el criterio, se cambia en dos sitios; no prueba la regla, prueba que dos implementaciones coinciden. *Impacto:* falso positivo/negativo y mantenimiento. *Esfuerzo:* S (mover a unit del view-model y dejar una aserción de orden conocido). *Confianza:* alta.

**10. Accesibilidad sin red.** No hay `axe` ni auditoría automática. Solo hay contraste de tokens ([styles-guards.test.ts:182](/Users/albertsalom/Proyectos/finance-tracker/tests/unit/styles-guards.test.ts:182)), 44 px y algunos `toHaveAccessibleName`. Faltan foco atrapado en diálogos/hojas, navegación por teclado, `aria-live` y roles en estados dinámicos. *Impacto:* la app puede ser inaccesible sin que CI lo note. *Esfuerzo:* M. *Confianza:* alta.

### Bajo

**11. Test mal ubicado.** `tests/component/DataOnboardingImport.test.ts:14` no monta ningún componente: prueba stores en happy-dom. Debería ser unit (o integration). *Impacto:* el tier equivocado esconde dependencias de DOM y confunde la pirámide. *Esfuerzo:* S. *Confianza:* alta.

**12. Fechas a medias.** `state.ts:50` inicializa el año a `new Date().getFullYear()` y el seed es 2026. Solo 14 de 44 specs congelan reloj (`fixtures.ts:29`); 18 specs con literales 2026 no lo hacen. `docs/performance-report.md:87` ya registró 12 fallos por fixtures sensibles a fecha. *Impacto:* ruptura al cambiar de año en flujos que no seleccionan año. *Esfuerzo:* S/M. *Confianza:* media.

**13. Restos y configuración muerta.** `playwright.bitvavo.config.ts` no se usa en CI (Bitvavo corre dentro de sync-v2); `tests/e2e/layout-visual.spec.ts-snapshots/` son 16 PNG sin spec ni `toHaveScreenshot` (untracked); `logout.spec.ts` sigue en el historial de duraciones. *Impacto:* ruido y falsa expectativa de que Bitvavo/visual se validan. *Esfuerzo:* S. *Confianza:* alta.

**14. Guardrails de documentación/estilos.** `style-isolation`, `styles-guards`, `fonts`, `docs-links` y `documented-paths` no prueban producto, pero son baratos y han evitado drift real. No los borraría; solo evitaría contarlos como cobertura funcional. *Impacto:* mantienen disciplina a coste casi nulo, pero no cubren producto. *Esfuerzo:* S. *Confianza:* alta.

## Helpers y fixtures

`fixtures.ts` (66 líneas) está bien: usuario aislado, bootstrap, onboarding completado y reloj opcional. `seed-sync-v2.ts` (238 líneas) construye a mano un export v2; es realista pero frágil ante cambios de esquema. `reports-api.ts` (149 líneas) separa bien los mocks de la API de reportes. El problema es el page object (hallazgo 7): demasiadas responsabilidades y esperas de red.

## Borrar / reescribir / añadir

| Acción | Fichero o caso | Por qué |
|---|---|---|
| Borrar | 3 primeros casos de `neon-dashboard-mobile.spec.ts`, 2 de `neon-transactions-mobile.spec.ts`, 3 de `neon-budget-mobile.spec.ts` | Repiten el recorrido desktop; conservar solo lo móvil-específico |
| Borrar | 6 de los 7 tests «44 px» | Un único test del shell móvil cubre el invariante |
| Borrar | `dashboard-flows.spec.ts` y `section-navigation.spec.ts` | Navegación ya cubierta por `design-toggle`, `legacy-design-smoke` y `mobile-smoke` |
| Borrar | Aserciones de clases en `AllocationBar`, `InkBand`, `AppSection`, `BaseField`, `FigureStrip`, `LedgerTable` | Estética, no comportamiento |
| Borrar | Casos de color/fuentes de `design-toggle.spec.ts` | Revisión visual/manual |
| Borrar | Entrada `logout.spec.ts` de `functional-durations.json` | Spec inexistente |
| Reescribir | `finance-tracker.spec.ts:31-82` | No duplicar el algoritmo de ordenación |
| Reescribir | `DataOnboardingImport.test.ts` → `tests/unit/` | No monta componente |
| Reescribir | `FinanceTrackerPage.ts` en páginas por sección | 1.289 líneas y ~60 helpers de un uso |
| Reescribir | `functional-durations.json` | Regenerar desde CI; cubre 17 de 37 specs |
| Reescribir | `vitest.config.ts` coverage | Incluir `src/neon`, `db`, `pages`, `scripts`; umbral por área |
| Añadir | Job de coverage en CI y `test:coverage` en `test:all` | Umbrales hoy no se ejecutan |
| Añadir | Smoke de sync/offline/multi-usuario en PR | Hoy solo semanal |
| Añadir | `tests/e2e/a11y.spec.ts` con axe + foco/teclado | Sin red de accesibilidad |
| Añadir | `tests/unit/pending-overlay.test.ts`, `wipe-user-data.test.ts`, `charts.test.ts`, `reports-api.test.ts` | Módulos críticos sin test directo |
| Añadir | Un test de 44 px y otro de foco de hoja | Sustituyen 7 copias |

## Lo que está sano

Auth (5 integration + 10 E2E), sync v2 (rechazos, idempotencia, carrera `baseVersion`, `in_progress`), round-trip cliente→servidor→recarga, import/export con `mode=replace`, migraciones, dinero (`money.test.ts`, 44 casos de `format`) y fechas (`month.test.ts`) tienen cobertura real y de capas distintas. No hay `test.only`, no hay `waitForTimeout` y el único `test.skip` es la guarda de navegador de WebMCP (`webmcp.spec.ts:5`), que sí corre en Chromium. La disciplina de datos deterministas y usuarios aislados es buena.

## Limitaciones

No ejecuté tests (prohibido por el encargo), así que los tiempos de integración y el desbalanceo de shards son estructurales, no medidos. Los recuentos salen de `grep`/`find`; los `it.each` y bucles E2E pueden añadir casos. El checkout cambió a mitad de auditoría; los hallazgos de cobertura y CI se verificaron en `c066124c`.
