# Auditoría exhaustiva — finance-tracker

> **Actualización (2026-11-17, misma fecha):** la primera y la segunda tanda de arreglos ya están aplicadas en la rama `fix/auditoria-hallazgos`. Este documento conserva el diagnóstico inicial; el estado corregido y la verificación están en [`99-arreglos-aplicados.md`](99-arreglos-aplicados.md).

**Fecha:** 2026-11-17 · **Rama:** `epic/neon-de-garaje` · **Commit auditado:** `c066124c` (fast-forward desde `origin/epic`, ver §2) · **Alcance:** código, tests, CI/GitHub, configuración, dependencias, seguridad, rendimiento, documentación, operaciones y producto.

**Método:** análisis estático con 14 subagentes especializados (modelo `deepseek-harness/opencode-go::deepseek-v4.1-flash`, vía T3 Code), más verificación directa de los hallazgos críticos contra el árbol actual, `git merge-tree` para simular integraciones y consultas de solo lectura a GitHub (`gh`). El diagnóstico no modificó código, tests ni configuración. **Limitación del diagnóstico:** entonces el checkout no tenía `node_modules`, así que los tests, lint, build y benchmark no se ejecutaron; los resultados de CI se leyeron de GitHub y el resto fue lectura de código. Después se instalaron dependencias para verificar los arreglos (ver `99-arreglos-aplicados.md`). Los informes completos por área están en `reports/analisis/01…14`.

---

## 1. Veredicto

El proyecto está **mejor de lo que sugiere su tamaño**: la autenticación, el aislamiento multi-usuario, el núcleo de sync, el dinero/fechas y la disciplina de tests tienen una calidad alta. No hay un fallo crítico explotable hoy ni un incendio de deuda descontrolado.

Pero hay **tres riesgos que sí pueden hacer daño real**:

1. **La integración final de la épica está atascada y es frágil.** La rama está 12 commits por detrás de `main` y 94 por delante; el merge simulado tiene **8 conflictos**. El PR #494 (13 307 líneas, 0 revisiones) añade otros **10 conflictos** con la épica. La épica #454 no tiene PR abierto.
2. **La red de seguridad no cubre lo que se construye.** La cobertura no se ejecuta en CI, excluye el 48 % del código (incluido `src/neon` entero) y los umbrales son 29/29/28/26. El smoke de PR no ejecuta 3 de los 19 casos `@smoke`; sync/offline/multi-usuario solo van en la regresión semanal.
3. **Producción se actualiza sin red.** El deploy aplica migraciones al arrancar, reutiliza una única etiqueta de imagen y no hace backup ni rollback automático. Un fallo de migración o de build deja la app caída o a medias.

La deuda grande no son los `any` ni los TODO (no hay ninguno): es **la convivencia de dos diseños** (137 ficheros / 16 426 líneas el viejo; 165 / 24 572 el nuevo), que ya está madura para retirar (#453), y **la integración de sync** (#487–#493) atrapada en un PR gigante sin revisar.

---

## 2. Estado del checkout y de la rama (lo primero que fallaba)

Al empezar la auditoría, el checkout local estaba en `52032405`, **56 commits por detrás** de `origin/epic/neon-de-garaje`. La rama no avisaba porque no tenía upstream configurado; parecía que solo el dashboard estaba migrado cuando en realidad las 8 secciones ya lo estaban. Se hizo un **fast-forward no destructivo** a `c066124c` (sin tocar los informes ni los cambios locales). Si alguien sigue trabajando en el checkout antiguo, duplicará o revertirá trabajo ya mezclado.

- `git branch -vv`: `epic/neon-de-garaje [origin/epic/neon-de-garaje: behind 56]`.
- Tras el FF: `src/neon` pasa de 37 a **165 ficheros** y de 3 404 a **24 572 líneas**; `MIGRATED_SECTIONS` pasa de `['dashboard']` a las **8 secciones**.
- `origin/epic` está **12 por detrás** de `main` (le faltan `TESTING_STANDARDS.md`, bumps de Playwright/Vite/Sentry/Astro y cambios de CI) y **94 por delante**.
- `main` local también está 12 por detrás de `origin/main`.

**Acción:** configurar upstream (`git branch --set-upstream-to=origin/epic/neon-de-garaje`), actualizar `main` y decidir si la épica se rebasa/mergea ya. El 56-behind es un síntoma, no la causa: la causa es que la épica lleva 9 días sin integrar `main`.

---

## 3. Top de hallazgos (priorizado)

| # | Sev. | Hallazgo | Evidencia | Esf. |
|---|---|---|---|---|
| 1 | **Crítico** | Deploy sin backup ni rollback; migraciones automáticas al arrancar; una sola etiqueta `finance-tracker:selfhost` | `.github/workflows/deploy.yml:65-76`, `Dockerfile:40`, `scripts/local-init.mjs` | M |
| 2 | **Crítico** | Reset/restore fallan con Bitvavo configurado: se borran cuentas pero queda `bitvavo_connections.account_id` sin `ON DELETE`; el borrado de cuenta deja un comando `processing` para siempre | `src/lib/server/wipe-user-data.ts:65`, `migrations-v2/0007_bitvavo.sql:6`, `src/db/repositories/accounts.ts:179-200` | S |
| 3 | **Crítico** | `/api/changes` sin `ORDER BY` ni `LIMIT`; cambios fuera de orden y sin retención; un cliente offline recibe todo el historial | `src/db/repositories/sync.ts:173-182`, `src/pages/api/changes.ts:34-44` | S/M |
| 4 | **Crítico** | `userSettings` se registra como `patch` sin `version`; el otro dispositivo descarta el cambio y pierde la guarda de versión | `src/lib/server/sync/apply-command.ts:623-628`, `src/lib/client/sync-read-model.ts:58` | S |
| 5 | **Crítico** | Agregados sin año: `getMonthTotals`/presupuesto filtran solo por mes mientras el bootstrap carga todos los años | `src/lib/finance-core.ts:76,112`, `src/domain/budget/view-model.ts:85`, `src/lib/client/v2-state-projection.ts:175` | M |
| 6 | **Alto** | La cobertura no se ejecuta en CI y excluye ~48 % del código (`src/neon`, `src/db`, `src/pages`, `src/scripts`); umbrales 29/29/28/26; `coverage/` es de agosto | `vitest.config.ts:13-32`, `.github/workflows/playwright.yml:70`, `package.json:31` | S |
| 7 | **Alto** | Integración: épica 12 detrás de `main` (8 conflictos) y PR #494 de 13 307 líneas con 0 revisiones (10 conflictos); #454 sin PR | `git merge-tree`, `gh pr view 494`, `gh issue view 454` | M |
| 8 | **Alto** | 3 de 19 `@smoke` no se ejecutan en PR: `bitvavo.spec.ts` y `movement-commands.spec.ts` están en `testIgnore` de todos los proyectos desktop y el móvil no los matchea | `playwright.config.ts:25-42`, `playwright.yml:113` | S |
| 9 | **Alto** | Dependabot #501 (better-auth 1.7.23) rompe la garantía «el registro falla si el correo falla»; #497 (Astro/Vite) rompe el build | run 44051854376 (test `access.test.ts:275`), run 44051185851 (virtual module) | S/M |
| 10 | **Alto** | Dos diseños completos: 137+165 ficheros, ~40 k líneas; el árbol viejo sigue en el bundle y el prefetch descarga **los dos**; 44 tests de componentes viejos | `src/config/section-design.ts`, `FinanceWorkspace.vue:81-94`, `tests/component` | L |
| 11 | **Alto** | Migraciones: dos `0002_*`, tres `0003_*`, sin `_journal.json`, `drizzle-kit generate` roto, drift `users.is_legacy_owner`, `0003_months_canonical` no idempotente | `migrations-v2/`, `drizzle.config.ts`, `src/db/schema/users.ts` | M |
| 12 | **Alto** | Import JSON sin validación ni límites; en D1 no hay transacción; restauraciones grandes pueden quedar a medias | `src/pages/api/data/import.ts:66-95`, `src/db/repositories/shared.ts:135-149` | M |
| 13 | **Alto** | Seguridad: shim de test basado en `Host`, auditoría que ignora 8 moderados (Astro 7.3.5 vulnerable), tokens de sesión en JS, sin CSP/frame/HSTS, Sentry deniega cabeceras en vez de query params | `src/middleware.ts:66-96`, `package.json:16`, `useSessionSettings.ts`, `sentry.client.config.js` | S/M |
| 14 | **Alto** | Presupuesto de CI incoherente: 360 s para todo el workflow, `sync` con timeout de 10 min, 4 shards de 6 min y duraciones de 18/44 specs | `browser-regression.yml:115-130`, `functional-durations.json` | S |
| 15 | **Alto** | Arquitectura: `src/scripts` es el kernel (types importados por más de 120 módulos), el contrato de sync vive en `lib/server` pero lo ejecuta el cliente, sin regla de dependencias, `domain` lee tokens CSS del diseño viejo | `src/scripts/types.ts`, `src/lib/server/sync/command-schemas.ts`, `src/domain/investment/view-model.ts:10` | M/L |
| 16 | **Alto** | Documentación: versiones de auth obsoletas, informe de rendimiento de agosto, runbook con comando inexistente, DESIGN anuncia 4 temas inexistentes, README con deploy Cloudflare y `pnpm astro check` | `docs/operations/authentication.md:3-8`, `docs/performance-report.md`, `docs/migration/remediacion-v2-runbook.md:53`, `DESIGN.md:5` | S |
| 17 | **Medio** | Código muerto/duplicado: `NeonPopover` y `PanelHeading` solo existen por su test, 16 exports de repositorios sin uso, `TONE_TEXT` copiado en ~10 componentes, `round2`/`slug` duplicados, `eslint-plugin-prettier` sin usar, `jose` en producción solo para tests | `src/neon/ui/NeonPopover.vue`, `src/components/ui/PanelHeading.vue`, `package.json:71` | S |
| 18 | **Medio** | Backups en el mismo servidor, compose/unidades de producción no versionados, herramientas de reparación fuera de la imagen | `docs/operations/self-hosting.md:157-161`, `Dockerfile:32-36` | M |
| 19 | **Medio** | Backlog/ramas: #448 sigue abierta con su PR mergeado; #454 sin PR; 108 ramas locales / 69 remotas, 76 borrables; `delete_branch_on_merge=false`; 0 milestones, 1 tag | `gh issue view 448`, `gh api repos/...`, `git branch` | S |
| 20 | **Medio** | Formato no aplicado: `.prettierrc` existe pero no hay script/CI de Prettier; `src/db/schema/accounts.ts` usa `"`/`;` y `transactions.ts` `'`/sin `;`; `eslint-plugin-prettier` instalado y no importado | `.prettierrc`, `eslint.config.ts`, `src/db/schema/*` | S |
| 21 | **Alto** | `pnpm check` = `astro check` **no typechequea los 241 SFC Vue** (no hay `vue-tsc`); CI puede estar verde con errores de tipo en `script setup` y plantillas | `package.json:19`, `package.json:53-87` | M |
| 22 | **Alto** | `main` sin protección: sin rulesets, sin checks obligatorios, sin CODEOWNERS, entorno `production` sin revisores; 2 alertas CodeQL altas abiertas desde el 29-oct y un secret `CLAUDE_CODE_OAUTH_TOKEN` sin uso | `gh api .../branches/main/protection` (404), `gh api .../rulesets`, CodeQL #1/#2 | S |
| 23 | **Crítico (dominio)** | Inversión valorada a coste (rentabilidad 0 % por construcción), FX fijo 1, precio unitario en céntimos (pierde cripto), TWR con flujo duplicado, activo identificado por categoría y no por instrumento, sin splits/dividendos | `src/domain/investment/calculations.ts:111-120`, `valuation.ts:151-155`, `src/db/repositories/transactions.ts:427`, `contributions.ts:352-389` | L |
| 24 | **Medio** | Overrides que rompen el semver de sus padres (`picomatch 2` vs `^4`, `postcss 8.5.26` vs `^8.5.30`, `yaml 2.8.3` vs `^2.9.1`, `svgo 4` vs `^3.3.5`); Node 24.16 vs CI 24.x vs `@types/node 26`; build de producción sin sourcemaps/release de Sentry | `pnpm-workspace.yaml:28-40`, `.node-version`, `.github/actions/setup/action.yml:20`, `astro.config.ts:119-121` | S/M |

---

## 4. Arquitectura y estructura

**Lo que funciona:** ADR 0010 se cumple de verdad (`neon → components` = 0; los 3 imports permitidos son los seams declarados). Effect está contenido (0 imports en `domain`, `components`, `neon`, `composables`; `runPromise` solo en los runtimes y una vez en `sync.ts`). Hay pocos barrels y pocos huérfanos; no hay sobre-abstracción.

**Lo que duele:**

- **`src/scripts` es el kernel de facto**, no una carpeta de scripts. `src/scripts/types.ts` lo importan **más de 120 módulos de 12 capas**: 43 componentes, 21 dominio, 19 neón, 11 stores, 6 lib, 2 db. Además `src/db/schema/market.ts` depende de un tipo del cliente y `src/domain` importa 37 símbolos del bootstrap. Mover `State`/`Transaction` son más de 120 ficheros.
- **El contrato de sync está en el sitio equivocado.** `src/lib/server/sync/command-schemas.ts` lo importan en runtime `lib/client/idb-cache.ts`, `outbox.ts`, `pending-overlay.ts` y `stores/sync.ts`. Hoy es inocuo, pero está a un import de meter Drizzle en el bundle; el nombre `lib/server` miente.
- **No hay regla de dependencias.** No existe `dependency-cruiser`, `eslint-plugin-boundaries` ni `no-restricted-imports`; el único guard es el de diseño. `tests/unit/component-boundaries.test.ts` solo escanea `src/components`, no `src/neon`. Ya hay deriva (`AccessForm` importa `lib/client/authentication`; varios componentes importan `lib/client/runtime`).
- **God files:** `stores/sync.ts` 1 011 líneas, `lib/server/sync/apply-command.ts` 997 (`performMutation` con un `switch` de 69 casos), `scripts/state.ts` 841, `neon/sections/investment/view-model.ts` 780, `stores/recurring.ts` 759, `command-mapping.ts` 687, `pages/api/data/import.ts` 643. Añadir un campo a un movimiento son 4 modelos + `apply-command` + `command-mapping` + tests.
- **`src/services` no significa lo que dicen los ADR:** son 4 wrappers de cliente, no servicios de servidor; y el embudo a `/api` está partido entre `services`, `lib/client`, stores y rutas.
- **Sin alias:** `tsconfig.json` no define `paths`; hay 686 imports con un `../`, 645 con dos y 197 con tres o más (máximo 6).
- **Duplicación de view-models:** `domain/dashboard` (550) vs `neon/dashboard` (545); `domain/investment` (422) vs `neon/sections/investment` (780). El nuevo debería consumir los builders del dominio o el dominio debería ser la única verdad.
- **Acoplamiento oculto al diseño viejo:** `domain/investment/view-model.ts` importa `seriesColor` de `scripts/chart-theme.ts`, que lee `getComputedStyle` y `legacy.css`. El diseño nuevo ignora hoy `position.color`, pero si alguien lo usa heredará tokens que desaparecen con #453.

**Recomendación de orden:** (1) test de grafo que congele lo que ya está bien y marque `client→server`, `domain→scripts/db/server`, `db→lib/server` y ciclos; (2) mover `command-schemas` a un `src/lib/sync-contract/`; (3) romper el ciclo `command-mapping → stores/sync`; (4) extraer `domain/model`; (5) sacar `chart-theme` del dominio; (6) partir `apply-command`/`import.ts`.

---

## 5. Los dos diseños y la migración

La migración ya no está a medias: **las 8 secciones y «Mis reportes» tienen versión nueva y son el diseño por defecto** (`DEFAULT_DESIGN = 'neon'`). El árbol viejo sigue entero y solo lo enciende la cookie `finance-design=legacy`.

| Zona | Ficheros | Líneas | Estado |
|---|---:|---:|---|
| `src/components` (viejo) | 137 | 16 426 | alcanzable con cookie `legacy`; congelado de facto |
| `src/neon` (nuevo) | 165 | 24 572 | por defecto; 8 secciones + reportes |
| `src/styles` + `neon.css` | 4 | 809 | las dos hojas se sirven siempre |

**Coste real:**

- **Duplicación de presentación casi total** (marco, hojas, 27 primitivas viejas vs 18 nuevas, reportes). La lógica sí se comparte (68 módulos entre ambos árboles), pero no hay un solo componente compartido.
- **El árbol viejo sigue en el bundle y en el prefetch.** `FinanceWorkspace.vue` importa estáticamente el dashboard viejo y el nuevo; el prefetch ocioso carga **los loaders de los dos árboles** (`FinanceWorkspace.vue:81-94`), no solo el activo.
- **44 de los 60 tests de componentes son del árbol viejo** (3 733 líneas); 12 son del nuevo. En E2E, 17 specs nuevos (2 777 líneas) conviven con 27 specs generales que arrancan con cookie `legacy`. Se están manteniendo dos productos.
- **El viejo no está realmente congelado:** el tope de objetivo/ahorro mensual se añadió solo al nuevo; el formulario viejo sigue aceptando cualquier importe. O se porta el arreglo (rompe «congelado») o se acepta que el viejo queda sin soporte.
- **El toggle ya no sirve para migrar, solo para volver atrás.** `MIGRATED_SECTIONS` es una constante disfrazada de configuración; `sectionDesign` solo distingue la cookie. Debe tener fecha de caducidad.

**Retirada recomendada (#453):** no refactorizar las plantillas duplicadas ahora; es trabajo que se borra. Antes de borrar hay que portar 4 puntos: `AccessForm` (login), `WelcomeLauncher`/`WelcomeGuide`, `DemoBanner` y `FontPreloads`. Después, quitar `--chart-series-*` y `chart-theme.ts`, el toggle, `design.ts`, `section-design.ts`, `data-ui`, `legacy.css` y los guards de convivencia. Ahorro estimado: **~20 500 líneas** + tests. Medir antes: % de sesiones con cookie `legacy`, errores por diseño, cobertura móvil y delta de bundle/CI.

---

## 6. Dominio, stores y sync v2 (riesgos de corrección)

El diseño base de sync es sólido: identidad acuñada por el cliente, dedupe por `id`/`legacyId`, replay por `sync_commands`, `baseVersion` en repositorios y un harness round-trip contra SQLite real. Los problemas están en los bordes multi-dispositivo y en reglas que quedaron fuera:

1. **Creación concurrente por clave natural (crítico, confianza alta).** Los `create` solo deduplican por `id`/`legacyId`. Si dos dispositivos crean el mismo `wealthSnapshot` `(user, year, month)`, `budgetEntry`, `goal` o el singleton de ajustes con ids distintos, el índice único del servidor devuelve 500 (no `rejected`) y el cliente reintenta para siempre; `prepareLogout` puede impedir salir. En entidades sin índice único (pendientes, categorías, aportes) se duplica.
2. **`userSettings` sin versión (crítico).** `recordChange` guarda `command.patch`, no la fila; `applyRemoteChanges` descarta el payload si no hay `settings.version`, y `getSettingsVersion` queda `null`, así que la siguiente escritura esquiva la comprobación. Moneda, tema, onboarding, TWR y cash mappings no se propagan hasta recargar.
3. **Agregados sin año (crítico).** `getMonthTotals`, `getCategoryActuals`, `domain/budget` y `domain/dashboard` filtran por mes, no por año, mientras el bootstrap carga todos los años (el cliente nunca envía `?year`). Con datos en más de un año, KPIs, presupuestos y patrimonio suman el mismo mes de todos los años. Los snapshots sí se filtran por año en la proyección, lo que hace la mezcla aún más inconsistente.
4. **Pérdida silenciosa de ediciones (alto).** `syncListDiff` aborta el resto del diff al primer ítem no resoluble; los stores lo invocan con `void` y muestran «guardado». Si `getEntityRef` falla, solo hay un `console.warn`; al recargar (Pinia no se persiste) el cambio desaparece.
5. **Hijos reemplazados tras filtrar cuentas (alto).** Los saldos/repartos/TWR se reemplazan con listas filtradas; si falta una referencia, los omitidos se pierden y no hay reintento.
6. **D1 sin transacción (alto, solo D1/workerd).** Un `create` puede dejar la entidad y perder hijos o el `sync_changes`; al reintentar, el `create` responde `noop` y los demás dispositivos no ven nada. En Node/SQLite la transacción sí protege.
7. **400/422 permanente (alto).** Una cola escrita por una versión anterior recibe 400 en todo el lote y se reintenta cada 30 s, impidiendo sincronizar y cerrar sesión.
8. **Otros:** `/api/changes` sin orden/límite, reintentos de conflicto que pierden FIFO, selección TWR que no se puede vaciar, segunda cola en memoria en `recurring`, carreras de `init`/logout.
9. **Tests que ocultan los bugs:** el test de propagación de ajustes inyecta `version` que producción no emite; ningún test cruza años; no hay `create` concurrente de la misma clave natural con ids distintos; no se prueba el 400 permanente, la escritura parcial en D1, el filtrado de hijos ni dos dispositivos.

---

## 6bis. Dominio financiero: bugs de dinero (además de los de sync)

El informe 14 encontró errores que el usuario ve directamente. Los más graves:

- **F1 · Multi-año (crítico).** Es el mismo H3: con un gasto de 500 € el 10/01/2025 y 300 € el 05/01/2026, el KPI de enero de 2026 muestra **800 €**. Dos presupuestos de marzo (2025 y 2026) se pisan. Los tests usan un solo año y no lo detectan.
- **F2 · Activo por categoría, no por instrumento (alto).** `matchesInvestmentAsset` compara `category` con el id/nombre del activo; la valoración de mercado agrega por `instrument.investmentAssetId`. Si un movimiento vinculado a AAPL tiene categoría «AAPL» y el activo se llama «Acciones», la compra no suma al activo pero sí al capital invertido: la pantalla muestra **0 € y −100 %**.
- **F3 · Inversión a coste, no a mercado (alto).** `computeInvestmentPortfolioValueForReturnMode` devuelve la suma de aportes; «Rentabilidad estimada» da **0 % por construcción**. Con 10 VWCE a 100 € y cotización 120 €, la tarjeta dice 1.000 €/0 % y el bloque de cotizaciones 1.200 €. Con snapshot de 1.200 € aparece el 20 %, pero la cotización viva posterior se ignora hasta el siguiente cierre.
- **F4 · FX fijo 1 (alto).** `getExchangeRate` devuelve `1` si falta la tasa y producción no pasa `fxRates`; 10 acciones a 200 USD se muestran como 2.000 € en vez de 1.851,85 € (EUR/USD 1,08). `projectAccount` descarta `account.currency` y los movimientos en USD restan 200 al efectivo EUR.
- **F5 · Precio unitario en céntimos (alto).** `priceMinor: toMinorUnits(operation.unitPrice, currency)` redondea a 2 decimales; un precio de 0,00001234 € (SHIB) se guarda como **0** y tras recargar se rompen precio medio y edición. Las acciones con 4 decimales también pierden precisión.
- **F6 · TWR con flujo duplicado (alto).** `applyContributionSave` guarda `portfolioValue` antes del flujo y el snapshot después; `getContributionEntriesFromSnapshots` descarta el valor guardado y `computeContributionMetrics` vuelve a sumar el flujo. Primer cierre 2.200 € + aporte 100 → snapshot 2.300 €; si la cartera no se mueve, el TWR marca **−4,17 %** en vez de 0 %.
- **F9 · Recurrentes: fin de mes y calendario (alto).** `addMonths` limita al último día pero no conserva el ancla: una mensual del 31/01 pasa al 28/02 y luego al **28/03**, no al 31. Una anual del 29/02 se queda en el 28. `updateRule` conserva `nextOccurrenceDate` si hay pendientes: mover `startDate` al 01/06 deja la siguiente en 15/02 y genera febrero–junio **antes del inicio**. El pronóstico (`setUTCMonth` sin ancla) convierte el 31/01 en **03/03** y omite el 28/02.
- **F10 · Dos `todayISO` (medio).** Recurrentes usa UTC (`occurrences.ts:5-7`); el resto, fecha local (`scripts/utils.ts:47-53`). En Madrid, el 01/02 a las 00:30 el «hoy» de recurrentes es 31/01 y el vencimiento no se genera hasta la 01:00/02:00; en husos negativos se genera un día antes.
- **F11 · `round2` no es half-up (medio).** `round2(1.005) = 1`, `round2(-1.005) = -1`, `round2(-2.675) = -2.67`, mientras `toMinorUnits(1.005) = 101`: dominio y almacenamiento no comparten el mismo céntimo.
- **F12 · Stock Events duplica al editar (medio).** `saveEditedMovement` vuelve a llamar a `syncMovement`, que siempre hace `POST` de creación; editar una compra de 10 a 12 títulos deja **22** en Stock Events.
- **F14 · Sin splits/dividendos (alto).** Tras un split 2:1, 10 títulos a 100 € con cotización post-split de 50 € se valoran como 10 × 50 = **500 €**, un −50 % ficticio; un dividendo cobrado como ingreso no entra en el TWR de la cartera.
- **F15 · Patrimonio por nombre (medio).** `getInvestmentBuckets` clasifica por regex sobre el nombre; un «Fondo Ethereum» de 1.000 € suma 1.000 a Fondos y 1.000 a Cripto (split de 2.000 € sobre 1.000 €). `buildSavingGoals` suma ahorros brutos: mover 200 € entre cuentas de la misma categoría sube el objetivo a 1.200 €.
- **F16 · Confirmar pendiente sin reserva durable (alto).** Dos pestañas o una recarga entre el `create` del movimiento y el `update` del pendiente permiten confirmar dos veces y crear **dos movimientos**. Es el hueco que cubren #492/#493; el código actual no lo cierra.

**Tests que faltan para estos bugs:** enero de dos años en `finance-core`/`dashboard`/`budget`/`monthly-report`; instrumento vinculado con categoría distinta; sobregiro de venta; split/dividendo; precio 0,00001234; TWR desde `applyContributionSave`; recurrente del 31/01 y 29/02; edición de `startDate`; `round2(1.005)` y `-1.005`; gasto con devolución (−30 €) en informe; dos pestañas/recarga al confirmar.

---

## 7. Servidor, API, base de datos y migraciones

**Lo sano:** middleware → `requirePrincipal` → `withApiErrorHandling` es coherente; CSRF con `Origin` + `Sec-Fetch-Site` + `application/json`; sesión verificada contra DB en cada petición; aislamiento por `userId` en repositorios; `assertOwnedReferences`; trigger de admisión atómico; claves de cifrado versionadas; `inArray` troceado a 50 variables.

**Hallazgos:**

- **Reset/restore con Bitvavo (crítico):** `wipeUserData` deja `bitvavo_connections` a propósito, pero `account_id` referencia `accounts(id)` sin `ON DELETE`; con `foreign_keys=ON`, `POST /api/state/reset` y `import?mode=replace` acaban en 500. `isReferenced` tampoco incluye esa tabla, así que borrar la cuenta desde sync deja el comando `processing`.
- **D1 no tiene transacción:** `runInTransaction` solo ejecuta el callback en D1; el comentario de `import.ts`/`reset.ts` dice lo contrario. En Workers, `replace` puede borrar y fallar a medias. La reserva del comando se comitea antes de la mutación.
- **Import sin validación:** acepta cualquier objeto y coerciona cada campo con `String(...)`; un backup corrupto crea movimientos con tipo/fecha/moneda vacíos. Sin tope de filas/tamaño; cada fila es una consulta secuencial. Un `quoteConfig` sin `alias` lanza un error genérico que tumba todo el import.
- **Migraciones frágiles:** dos `0002_*`, tres `0003_*`; orden alfabético; sin `_journal.json` (solo `meta/0000_snapshot.json` de agosto); `drizzle-kit generate` reconstruiría desde un snapshot obsoleto; `users.is_legacy_owner` está en el DDL y en el trigger pero no en el schema Drizzle; `0003_months_canonical` no es idempotente; `0004` reconstruye con `SELECT *`.
- **`/api/changes` sin `ORDER BY` ni `LIMIT`** y `parseSince` admite decimales; retención infinita de `sync_changes`, `sync_commands` y `audit_events` (guardan payloads completos).
- **El middleware convierte cualquier fallo de DB en 401** y no lo reporta; una caída de SQLite parece un usuario deslogueado.
- **Rate limiting casi inexistente** fuera de reportes; `/api/market/quotes` lanza hasta 50 consultas externas por petición; `market/*`, `sync`, `import`, `stockevents` y `bitvavo` no tienen tope. El limitador es en memoria y por proceso.
- **`bootstrap?year` carga igualmente todo el historial** (17 consultas en paralelo y filtro en JS); el export repite N+1 por snapshot/aportación; `findByLegacyId` carga la tabla entera por comando; un `result` corrupto en `sync_commands` bloquea el comando para siempre.
- **`sync_commands.id` es PK global, no por usuario:** dos usuarios con el mismo `commandId` colisionan y el segundo recibe 500.
- **Dos estilos de Effect** (promesas/Drizzle directo en auth vs Effect en integraciones) y dos estilos de reintento.

---

## 8. Tests: qué sirve, qué no y qué falta

**Inventario actual:** 296 ficheros · 133 unit (1 211 casos), 60 component (255), 59 integration (387), 44 E2E (224 casos). Ratio tests/src ≈ 0,8; no hay `test.only`, no hay `waitForTimeout` y el único `test.skip` es la guarda de WebMCP.

**Lo que no sirve o está mal ubicado:**

- **44 de 60 tests de componentes son del diseño viejo** (3 733 líneas) y se van a borrar con #453. Mantenerlos ahora gasta CI y puede romper cambios compartidos que ya no protegen el producto por defecto.
- **Tests de estética/clases:** 14 aserciones de clases Tailwind en 6 ficheros (`AllocationBar`, `InkBand`, `AppSection`, `BaseField`, `FigureStrip`, `LedgerTable`) y color/fuentes en `design-toggle.spec.ts`. El estándar dice que si cambiar colores/tipografía lo rompe, el test probaba diseño y debe revisarse a mano.
- **Tests presentacionales tautológicos:** `PillTag` «muestra su texto», `KickerLabel` «pinta su texto como párrafo» (comprueba `tagName`), `StatusDot` atributo, `PageHeader`/`PanelHeading` estructura. Valen poco y no sobreviven a un rediseño.
- **Dos componentes viven solo por su test:** `PanelHeading.vue` (viejo) y `NeonPopover.vue` (nuevo), 223 líneas y 2 tests sin uso en producción. `docs/architecture/frontend.md` afirma que `NeonPopover` lo usa `NeonPendingMenu`; ya no es cierto.
- **E2E móvil/escritorio duplicado:** 6 specs móviles (26 casos) repiten recorridos desktop; el chequeo de 44 px está copiado **7 veces**. Conservar solo lo móvil-específico (hojas, marco, un único test de 44 px).
- **`finance-tracker.spec.ts:31-82` replica el algoritmo de orden de categorías** en `page.evaluate`; si cambia el criterio, hay que cambiarlo en dos sitios. Mover a unit del view-model.
- **`DataOnboardingImport.test.ts` no monta ningún componente**: prueba stores en happy-dom; debería ser unit/integration.
- **`playwright.bitvavo.config.ts` no se usa en CI** (Bitvavo corre dentro de sync-v2); `logout.spec.ts` sigue en `functional-durations.json` sin existir; `tests/e2e/layout-visual.spec.ts-snapshots/` son 16 PNG sin spec (untracked).
- **`FinanceTrackerPage.ts` es un god object** de ~1 289 líneas, 185 locators y ~60 helpers; `waitForSync` usa `networkidle` (que el propio `offline-sync` advierte como no fiable) y espera «Sincronizado» dos veces con 15 s.

**Lo que falta:**

- **Cobertura real:** incluir `src/neon`, `src/db`, `src/pages`, `src/scripts`, `middleware.ts`; umbral por área; ejecutar `pnpm test:coverage` en CI; no publicar el `coverage/` de agosto.
- **Smoke de sync/offline/multi-usuario en PR** (hoy solo semanal), y arreglar los 3 `@smoke` inalcanzables.
- **Tests directos** de `pending-overlay`, `wipe-user-data`, `charts`, `reports-api`, `ContributionWorkflowPanel`, `BudgetTable`.
- **Accesibilidad:** no hay `axe`; solo contraste de tokens y algunos `toHaveAccessibleName`. Faltan foco atrapado, teclado, `aria-live` y roles dinámicos.
- **Fechas:** solo 14 de 44 specs congelan reloj; 18 usan literales 2026 sin `page.clock`; el seed usa 2026. El informe de agosto ya registró 12 fallos por fixtures sensibles a fecha.
- **Integración más rápida:** `createTestDb()` aplica 22 migraciones en cada test (45 puntos, la mayoría `beforeEach`); una plantilla migrada por worker + copia por test reduciría decenas de miles de statements.

**No borrar:** los guards de documentación/estilos (`docs-links`, `documented-paths`, `style-isolation`, `styles-guards`, `component-boundaries`) parecen burocracia pero atrapan drift real; los `any`/`eslint-disable` están justificados; `legacyId` y `wipeLegacyClientData` no son deuda v1.

---

## 9. CI, jobs y GitHub

**Workflows:** `playwright.yml` (CI de PR/push: lint, check, vitest, migraciones, build en PR, smoke), `browser-regression.yml` (semanal: vitest + 4 shards E2E + sync + auth + presupuesto 6 min), `deploy.yml` (workflow_run de CI en main → Tailscale + SSH a Oracle + Docker), `audit.yml` (semanal), `enrich-web-issue.yml` (OpenCode sobre reportes web). El patrón de reutilizar la validación de PR por árbol (`reuse-pr-validation.mjs`) es bueno.

**Problemas:**

- **Cobertura no ejecutada** (ver §8). `pnpm gate` = `check:deps && lint && check && test`; no incluye build, coverage ni E2E.
- **3 `@smoke` inalcanzables** (ver §8): `bitvavo.spec.ts` y `movement-commands.spec.ts` están en `testIgnore` de chromium/firefox/webkit; el proyecto móvil solo matchea specs móviles. El PR puede mezclar cambios de sync/offline sin E2E.
- **Presupuesto incoherente:** 360 s de reloj para todo el workflow (incluye cola de runners, setup, docker pull) mientras `sync` tiene timeout de 10 min y `workers: 1`; si sync tarda 7 min, el budget falla aunque el job pase. Los shards tienen 6 min y las duraciones cubren 18/44 specs; tras mergear la épica, el número de specs y proyectos sube y el presupuesto es probable que reviente.
- **Fallos Dependabot concretos:** #501 (better-auth 1.7.18→1.7.23) falla `tests/integration/auth/access.test.ts:275`: el registro devuelve `ok` aunque el envío de correo lanza; es una regresión de la garantía de admisión, no un simple test flaky. #497 (Astro/Vite/Sentry) falla el build con `virtual:astro:app-entrypoint/@astrojs/vue`; no mergear el grupo a ciegas.
- **Auditoría que no falla:** `pnpm audit --prod --audit-level high` devuelve 11 advisories (3 low, 8 moderate) y sale con código 0. Astro 7.3.5 tiene advisories corregidos en 7.4.5/7.4.7; `fast-uri` 3.1.8 → 3.1.9; `vitest` 4.1.11 → 4.1.12. Bajar el umbral a `moderate` o separar job informativo/bloqueante.
- **Jobs sin owner/alerta:** `browser-regression` no abre issue ni notifica al fallar; `deploy` solo termina en error; `audit` solo crea issue si no hay una abierta con el mismo título, así que un fallo nuevo queda silenciado por una issue vieja; además `audit.yml:27` usa `continue-on-error: true`, así que el workflow queda verde aunque la auditoría falle.
- **`main` sin gobierno:** `GET /branches/main/protection` da 404, no hay rulesets, ni checks obligatorios, ni CODEOWNERS, ni revisores en el entorno `production`; `workflow_dispatch` de deploy solo exige `ref == main`, no un CI verde del SHA. Hay **2 alertas CodeQL altas abiertas desde el 29-oct** (#1/#2) y un secret `CLAUDE_CODE_OAUTH_TOKEN` sin ninguna referencia en el repo.
- **Dependabot ciego a Astro/Cloudflare:** los parches por versión exacta (`@cloudflare/vite-plugin@1.63.1`, `http-cache-semantics@4.2.0`) hacen que el update de `astro`/`@astrojs/cloudflare` falle con `dependency_file_not_resolvable`; el grupo #497 mezcla core, renderer, Vite, Wrangler y Sentry y un fallo de compatibilidad tumba 9 updates. Dependabot solo cubre npm, no `github-actions` ni Docker.
- **Push/dispatch no construyen ni hacen E2E:** `playwright.yml` solo ejecuta `pnpm build` si el evento no es `push` y solo hace smoke en `pull_request`; un push directo a `main` pasa lint/tipos/Vitest/migraciones y despliega sin build ni E2E (o sin nada, si `reuse` acierta).
- **E2E solo Chromium:** `test:e2e:cross-browser` (Firefox/WebKit) existe pero ningún workflow lo invoca; no hay smoke WebKit para móvil. El histórico reciente de `browser-regression` tiene 2 de 4 programadas en rojo (26-oct y 2-nov).
- **`enrich-web-issue`:** instala `@opencode/cli@2.2.0` global con `OPENCODE_GO_API_KEY` en el entorno; los lifecycle scripts de dependencias transitivas corren con red y esa clave. `npm install -g --ignore-scripts` o tarball con integridad reduciría el riesgo.
- **Acciones por tag, no por SHA:** todo el repo usa `@v7`, `@v3`, etc.; el job de deploy maneja clave SSH y OAuth de Tailscale. Fijar a SHA completo.

**GitHub/gestión:**

- **PRs abiertas:** #494 (feat #487, 71 ficheros, +13 307/−1 600, CI verde, `MERGEABLE/CLEAN`, 0 reviews y 0 comentarios, 5 días), #496–#501 (Dependabot; #497 y #501 failing).
- **#494 vs épica:** 10 conflictos, incluidos `src/stores/sync.ts`, `tests/unit/live-market-recurring.test.ts`, `docs/testing.md`, `CODING_STANDARDS.md`, `playwright.md` y `scripts/test-all.mjs`. Conviene revisarlo y mergearlo **antes** de la épica para resolver el conflicto una vez.
- **Épica vs main:** 12 detrás, 94 delante, 8 conflictos (`browser-regression.yml`, `CODING_STANDARDS.md`, `CONTRIBUTING.md`, `docs/playwright.md`, `docs/testing.md`, `scripts/test-all.mjs`, `scripts/e2e-visual-linux.sh` modify/delete, `tests/e2e/layout-visual.spec.ts` modify/delete).
- **#454 no tiene PR:** es una issue `ready-for-human`; su AC («rama al día, checks verdes») hoy es falso. **#448 sigue abierta** aunque su PR #485 se mergeó (el `Closes` no cierra contra rama no-default). **#453 sí está bloqueada por #440, #444, #445, #447, #448, #449, #450, #451 y #452** (la lista está completa; el informe 12 se equivocaba al decir que faltaban #450–#452).
- **Ramas:** 108 locales, 69 remotas; 49 locales ya en `main`, 76 borrables sin pérdida, 57 remotas de PRs mergeados; `delete_branch_on_merge=false`. 3 worktrees, uno locked/detached desde el 9-11.
- **Producto:** 0 milestones, 0 project board propio, 1 tag (`v2.0.0`, 9-10) y ~240 PRs sin release posterior; `package.json` 2.0.0 congelado. Sin milestone no se puede responder «qué falta para cerrar la épica» sin leer 30 sub-issues.
- **Issues:** 27 abiertas, 21 `ready-for-agent`, 12 `ui-change`; #330 (bug, 28 días) y #350 (24 días) llevan mucho tiempo; #191 sigue bloqueada por #190 cerrada; #389 y #480 se solapan; #264 se solapa con #492/#493. 5 issues sin criterios de aceptación claros.

---

## 10. Configuración, build y dependencias

- **`node_modules` no está instalado** en este checkout: `pnpm run check:deps` falla con «node_modules missing». Para reproducir el análisis hay que `pnpm install --frozen-lockfile` y `pnpm setup:worktree`. No es un defecto del repo, pero invalida cualquier conclusión de «los tests pasan» basada en ejecución local.
- **Rama detrás de main:** `package.json` de la épica tiene Playwright 1.64.1, Vite 8.3.5, Sentry 11.9, jose 6.2.14, wrangler 4.152, Vue 3.5.44; `main` tiene 1.65.0, 8.3.6, 11.11, 6.2.15, 4.158, 3.5.45. El merge de `package.json` es automático (la épica no tocó esas líneas), pero el lockfile y los workflows sí chocan. No es un «downgrade» real: es la épica sin actualizar.
- **Prettier no se aplica:** `.prettierrc` existe, pero no hay script `format`/`format:check` ni paso en CI; `eslint-plugin-prettier` está instalado y no se importa. Hay drift real (`db/schema/accounts.ts` con `"`/`;` vs `transactions.ts` con `'`/sin `;`). `eslint.config.ts` solo importa `eslint-config-prettier` (desactiva reglas), no formatea.
- **`tsconfig` sin alias** (ver §4); `strict` heredado de Astro, pero sin `paths` ni `noUncheckedIndexedAccess` explícito (Astro strict puede no incluirlo).
- **`pnpm check` no typechequea los SFC Vue.** `astro check` no incorpora el servicio de lenguaje Vue y no hay `vue-tsc`; los **241 `.vue`** (incluido `src/neon/`) quedan fuera del typecheck, y ESLint tampoco es type-aware. CI puede estar verde con errores de tipo en `script setup` y plantillas.
- **Overrides que rompen el semver de sus padres:** `picomatch: 2.3.2` frente a `^4.0.x` de Vite/Astro/tinyglobby; `postcss: 8.5.26` frente a `^8.5.30` de Vite; `yaml: 2.8.3` frente a `^2.9.1` de `@astrojs/internal-helpers`; `svgo: 4.1.0` frente a `^3.3.5` de `vite-svg-loader`. `esbuild@0.18.20` ya no existe en el lock y `rollup` solo lo consume Sentry: sobran.
- **Node desalineado:** `.node-version` y Docker fijan `24.16.0`; CI usa `node-version: 24` (resuelve el último 24.x, hoy 24.22); `@types/node` es `^26.6.6`. CI y producción corren parches distintos y los tipos permiten APIs que Node 24 no tiene.
- **Build de producción sin sourcemaps/release de Sentry:** `astro.config.ts` los desactiva si falta `SENTRY_AUTH_TOKEN` y `Dockerfile` no lo pasa; los stack traces del Node llegarán minificados y sin release.
- **Shim de auth expuesto en la red local (solo dev):** `astro.config.ts` usa `host: true` (0.0.0.0), `.dev.vars.example` activa `TEST_AUTH_ENABLED=true` y `setup-worktree.sh` lo añade siempre; un cliente de la LAN puede enviar `Host: localhost` y usar `X-Test-User-Email`. Producción no se ve afectada, pero una laptop en red compartida sí.
- **Dependencias:** `jose` solo lo usan tests/`authentication/server.mjs` y viaja en producción; `eslint-plugin-prettier` no se usa; `prettier-plugin-*` se autocargan (no es deuda); `@types/pdfmake` está pinneado.
- **Overrides/parches:** 19 overrides, 2 parches (`@cloudflare/vite-plugin`, `http-cache-semantics`) y `ignoreGhsas` atado al parche. Están justificados, pero son deuda de mantenimiento: revisar si siguen vigentes y no dejar overrides que rompan semver.
- **Wrangler:** `AUTH_ENFORCED` está en `[vars]` y no se lee en `src/`; `main` apunta a `sentry.server.config.ts` para el wrapper de Sentry. Producción real es Docker + SQLite; `wrangler.toml` solo dev/test. El client ID/DSN son públicos, correcto.
- **Docker:** base `node:24.16.0-bookworm-slim` fijada por tag, no por digest; `apt-get` sin versiones; usuario `node`; healthcheck en compose, no en la imagen. La imagen final poda devDependencies, así que `db:repair`/`reports:backfill` (tsx) no se pueden ejecutar dentro del contenedor.
- **Higiene:** `.DS_Store` versionados en varias carpetas (`src`, `docs`, `scripts`, `tests`), `.atl` (40 K), `.bunshin` (vacío), `odd` (solo `.DS_Store`), `.scratch` con cientos de MB de trazas; `dist`/`coverage`/`playwright-report` están ignorados. No hay secretos hardcodeados; `.env.selfhost` es 0600, `.dev.vars` es 0644 y contiene claves de mercado de desarrollo.

---

## 11. Seguridad

**Veredicto:** no hay un crítico explotable hoy. El núcleo de auth y el aislamiento multi-usuario están por encima de lo habitual. Los riesgos son de defensa en profundidad y de configuración del operador.

| # | Sev. | Hallazgo | Estado |
|---|---|---|---|
| A1 | Alto (latente) | El shim `X-Test-User-Email` confía en el `Host` de la petición; con `TEST_AUTH_ENABLED=true` y un proxy que reenvíe `Host: localhost`, crea identidades sin invitación. El comentario de `cloudflare-env.ts` dice que un flag desplegado no permite suplantación; no es cierto en self-hosted. Además `astro.config.ts` escucha en `0.0.0.0` y `.dev.vars.example`/`setup-worktree.sh` activan el flag por defecto: en una LAN compartida, otro equipo puede suplantar un email. | No explotable en producción (flag no desplegado); sí en dev |
| A2 | Medio | `pnpm audit:prod` usa `--audit-level high`; 8 moderados (Astro 7.3.5, fast-uri, glob, minimatch, vitest) no hacen fallar la auditoría. | No demostrado |
| A3 | Medio | `useSessionSettings` guarda los `token` de todas las sesiones en estado reactivo para revocar; un XSS/extensión roba todas las sesiones, no solo la actual. | Defensa |
| A4 | Medio | Rate limit por IP: `CLIENT_IP_HEADER` cae a `cf-connecting-ip`, falsificable fuera de Cloudflare; el `.env` de producción debe definir `x-real-ip`. | Condicional al `.env` |
| A5 | Medio | Sentry `urlQueryParams.deny` recibe nombres de **cabeceras** (`forwarded`, `-ip`, …), no parámetros; el token de invitación viaja en `/login?invitation=...` y puede acabar en un evento. | Si se captura la URL |
| A6 | Medio | Sin CSP, `X-Frame-Options`/`frame-ancestors`, HSTS, `Permissions-Policy` ni `Referrer-Policy` global; solo `Cache-Control` y `nosniff` en APIs. | Defensa |
| A7 | Medio | Endpoints caros sin límite (market/quotes 50 instrumentos, search, stockevents 100 símbolos, import sin tope); cachés en `Map` sin poda. | Autenticado |
| A8 | Bajo | `sync_commands.id` PK global; colisión entre usuarios da 500 y permite oráculo de existencia. | Con id ajeno |
| A9 | Bajo | Enumeración de correo en registro por mensaje específico. | Con registro público |
| A10 | Bajo | `.dev.vars` 0644 con claves de mercado de desarrollo. | Local |
| A11 | Bajo | Solo `integration_credentials` está cifrado; finanzas, sesiones y payloads de sync en claro; backups en el mismo host. | Defensa |
| A12 | Medio | Acciones de GitHub por tag, no por SHA; deploy maneja clave SSH y OAuth de Tailscale. | Cadena de suministro |

**Lo sano (verificado):** auth con sesión de 30 días, `updateAge` 1 h, sin caché de cookie, linking implícito desactivado, passkeys con `userVerification`, OTP hasheado de 6 cifras con 5 intentos/10 min, contraseña mínima 12, reset que revoca sesiones, rol admin desde `auth_role`. Multi-usuario con `userId` explícito y `assertOwnedReferences`; no hay IDOR explotable. SQLi: Drizzle parametriza, el único `sql.raw` es `begin` fijo. XSS: no hay `v-html`/`set:html`/`innerHTML`; el Markdown se renderiza por AST con enlaces solo `http(s)`. CSRF correcto. SSRF/open redirect/path traversal: todos los `fetch` van a hosts fijos; adjuntos validan bytes, tamaño (2 MB), cantidad (3) y base64. Secretos: no hay tokens hardcodeados; `.env.selfhost` 0600; `wrangler.toml` solo valores públicos; el enricher separa el token de GitHub del proceso del modelo.

---

## 12. Rendimiento

**Lo que más pesa no es el bundle, es el arranque autenticado y el coste cuadrático con historial.**

- **`data-finance-ready` espera una cascada** sesión → caché IndexedDB → `/api/bootstrap` → `/api/changes` → flush → `/api/changes`; `/api/session` se pide dos veces. El flag solo lo consume la bienvenida, no el dashboard. (A1)
- **`/api/bootstrap` trae todo el historial** y el cliente nunca envía `?year`; el servidor carga todas las filas y filtra en JS. Con 10 000 movimientos, el JSON y la transacción de caché dominan el arranque. (A2)
- **Sondeo cada 5 s con dos `/api/changes` por ciclo** (12 ciclos/min, ~24 peticiones/min por pestaña visible) aunque el outbox esté vacío; cada una pasa por middleware y valida sesión/principal contra la DB. En móvil es batería y red constantes. (A3)
- **`client:only` deja el `<main>` vacío** y el dashboard pinta ceros con `EMPTY_STATE_SEED` hasta que termina el sync; no hay skeleton ni puerta de carga. (A4)
- **Cada pull reescribe toda la caché IndexedDB** (`clear()` + `put()` de todas las entidades) y reproyecta el estado completo; cualquier cambio remoto invalida todos los computeds. (A5)
- **Los dos dashboards se importan estáticamente**; el viejo arrastra chart.js al arranque aunque el diseño sea neón (el nuevo dibuja SVG). (B1)
- **El prefetch ocioso descarga los dos árboles** de diseño (7 secciones viejas + 7 nuevas + reportes). (B2)
- **`NeonEntrySheet` (649 líneas) y el panel de reportes se cargan al inicio** aunque no se abran; hay 6–8 islas `client:only`. (B3)
- **El «precalentado» del PDF descarga pdfmake y 460 KB de fuentes TTF en cada carga de producción** tras el service worker, aunque nunca se genere un informe. (B4)
- **Agrupación O(n²) en el registro:** `buildMonthGroups` hace `[...anterior, tx]` por movimiento, se ejecuta dos veces por cambio y otra por cada tecla del buscador, sin debounce. Con 5 000 movimientos/mes son ~12,5 M copias por pasada. (C1)
- **Sin paginación/virtualización:** la tabla renderiza todas las filas de los meses visibles; al filtrar, todos los meses. (C2)
- **Dashboard recalcula 12 meses recorriendo todas las transacciones por cuenta;** `getWealthByMonth` se llama 12 veces y el computed se invalida en cada sync/cotización/edición. (C3)
- **`patchState` clona todo el estado con JSON** en cada mutación, incluidas cotizaciones cada 5 min. (C4)
- **Export con N+1** por snapshot/aportación; **import/borrado fila a fila**; **`/api/changes` sin límite**; **middleware valida sesión y principal en cada request**. (D1–D4)

**Mediciones existentes:** el benchmark `scripts/benchmark-performance.mjs` navega a `/?demo=1` (sin login, sin bootstrap, sin IndexedDB, sin sync) y para cuando `#dashboard-title` es visible, que se pinta con el estado vacío. Los 818 ms del informe de agosto **no** son «dashboard usable con datos»; el informe es previo al dashboard neón y su sección de Session Replay ya no describe el código (`replayIntegration` no existe, muestras a 0). No hay puerta de rendimiento en CI.

**Lo sano:** los planes de consulta usan índices (`transactions_user_id_idx`, `sync_changes_user_id_revision_idx`, `budget_entries_user_id_year_month_idx`, `snapshot_balances_user_id_snapshot_id_idx`, `contribution_allocations_user_id_contribution_id_idx`); la caché de mercado tiene memoria + edge + deduplicación en vuelo; el bootstrap agrupa consultas hijas por lote. El problema es volumen y arranque, no el esquema.

---

## 13. Documentación

La documentación no está abandonada: `CODING_STANDARDS`, `docs/testing`, `docs/playwright`, `docs/architecture/frontend` y `sync-v2` están alineados; no hay enlaces locales rotos. El problema es **gobierno**: solo `CODING_STANDARDS` declara precedencia; no hay índice, dueño ni fecha de revisión. Drift concreto:

- **`docs/operations/authentication.md:3-8`** dice Better Auth 1.7.7, passkey 1.7.7, Resend 6.32.1, `@better-auth/utils` 0.4.2 y Drizzle 0.45.3; el repo tiene 1.7.18, 1.7.18, 6.37.0, 0.5.1 y 0.45.4.
- **`docs/performance-report.md`** es del 2026-08-08, mide el build Cloudflare (producción es Node + SQLite), habla de 95 tests y no tiene banner histórico.
- **`docs/migration/remediacion-v2-runbook.md:53,109`** usa `pnpm d1:migrate:remote:v2`, que no existe; opera sobre D1 y «Workers Builds» cuando producción es Docker + SQLite; el emisor ya no vuelca tablas enteras.
- **`DESIGN.md:5`** anuncia «cuatro temas seleccionables»; el selector actual solo ofrece claro/oscuro/sistema y `neon.css` dice que el selector llegará en otro ticket. `DESIGN.md:723` define `--spacing: 2px`, que no está en `neon.css`.
- **`docs/architecture/frontend.md:10`** dice que `NeonPopover` lo usa `NeonPendingMenu`; ya no se importa en ningún sitio de producción. `frontend.md:14` dice «el resto sigue con su contenido antiguo», falso: las 8 secciones están migradas.
- **`README.md:39`** dice que la imagen de `local:up` es la misma que corre en producción; `local:up` usa el target `development` y producción el stage final. README conserva 40 líneas de deploy Cloudflare y usa `pnpm astro check` en vez de `pnpm check`.
- **`docs/architecture/bitvavo.md:47-52`** dice Effect 4.0.0 y «solo en `src/lib/server/bitvavo/`»; el repo tiene 4.1.2 y 54 ficheros importan Effect; ADR 0006 adopta Effect de punta a punta.
- **ADR 0009** justifica el PDF con Syne/DM Sans/DM Mono; la web nueva usa Unbounded/Manrope y el PDF sigue con Syne. **ADR 0004** se contradice sobre si `global.css` es «la única hoja» o la entrada de tres.
- **`docs/archive/onboarding-296.md:3`** dice «documento en curso»; la funcionalidad está implementada desde #296.
- **`GLOSSARY.md:3`** sitúa D1 «en el destino Cloudflare»; D1 solo queda para dev/test.

**Recomendación:** `docs/README.md` con tabla «tema → documento autoritativo → estado → dueño → última revisión»; `docs/adr/README.md` con estado/supera a; archivar performance/onboarding/remediación/retention/issue-340 con banner uniforme; corregir las frases de auth/DESIGN/README; y un `docs:check` que valide enlaces, rutas citadas, scripts de `package.json` y tokens de DESIGN.

---

## 14. Operaciones, backups y jobs

**Lo sano:** `db:repair` simula por defecto, exige backup para ejecutar, aplica en una transacción y tiene plan determinista; `reports:backfill` es idempotente y valida el bloque `### Reportero`; `archive-local` verifica el propietario de contenedores y protege el checkout principal; `setup-local` crea secretos 0600; los tests de reparación cubren plan, ejecución, SQL e idempotencia; `test-all` conserva logs por fase y falla por presupuesto.

**Riesgos:**

- **Deploy sin red** (ver §3/§9): migraciones automáticas, una etiqueta, sin backup/rollback; si el healthcheck falla, deja el contenedor nuevo posiblemente roto.
- **Backups en el mismo servidor**, 14 copias, sin copia externa, sin alerta si el timer falla, sin simulacro de restauración. El compose de producción y las unidades systemd no están versionados.
- **El runbook de remediación está obsoleto** y apunta a D1; el `db:repair` no valida que el backup sea anterior al corte; el SQL remoto se genera después de mutar la copia local; `openLocalV2Db` no migra bases existentes.
- **Retención infinita** de `audit_events`, `sync_changes`, `sync_commands`; la base y los backups solo crecen; no hay `VACUUM`/`PRAGMA optimize` programado.
- **Contenedor sin límites de logs/recursos**; healthcheck solo `/login`, no comprueba DB/migración; `Dockerfile` fija tag, no digest; `apt-get` sin versiones.
- **Jobs sin owner/alerta** (ver §9); `audit` silencia fallos nuevos si hay una issue vieja abierta; `browser-regression` no notifica.
- **Recurring no tiene cron de servidor:** las ocurrencias se generan al abrir la app (`generatePendingMovements`) y se pueden acumular hasta 3 660 por regla (daily). No se pierden, pero un usuario que no abre la app durante meses genera una avalancha de pendientes la próxima vez.

---

## 15. Plan de acción priorizado

### Esta semana (bajo riesgo, alto valor)

1. **Revisar y mergear #494** con foco en `sync.ts`, outbox y los 10 ficheros que chocan con la épica; después actualizar `origin/epic` desde `main`. Es el mayor riesgo de integración y el PR más grande sin revisión.
2. **Arreglar los 3 `@smoke` inalcanzables** (sacar `bitvavo`/`movement-commands` del `testIgnore` para smoke o añadir un job sync-smoke) y **añadir cobertura al CI** (`pnpm test:coverage` con `include` ampliado).
3. **Cerrar #448** (PR #485 mergeado) y **abrir el PR de #454**; verificar que #453 tiene TODOS sus bloqueos (hoy sí) y que #454 no se dispara antes.
4. **Corregir los bugs de corrección de sync** que se puedan aislar: `userSettings` con `version`, `ORDER BY`/`LIMIT` en `/api/changes`, filtro por año en agregados, FK de Bitvavo en wipe/`isReferenced`.
5. **Bajar el riesgo de deploy:** backup + `integrity_check` antes de recrear, tag por SHA, retención de imágenes y rollback automático si no llega a `healthy`.
6. **Limpiar ruido:** borrar `PanelHeading`/`NeonPopover` y sus tests, `tcp-proxy.mjs`, `AUTH_ENFORCED`, snapshots visuales untracked, `logout.spec.ts` de duraciones; quitar `eslint-plugin-prettier` o usarlo; mover `jose` a dev.
7. **Corregir docs que inducen a error:** versiones de auth, performance (banner), remediación (banner), DESIGN (4 temas), README (local:up vs prod, `pnpm check`), frontend (`NeonPopover`).
8. **Typecheck real de Vue:** añadir `vue-tsc --noEmit` a `pnpm check` (hoy 241 SFC sin comprobar) y valorar `recommendedTypeChecked` en ESLint.
9. **Gobernar `main`:** ruleset con PR + checks obligatorios, CODEOWNERS, revisores en `production`, resolver/asignar las 2 alertas CodeQL y retirar el secret sin uso; fijar actions por SHA empezando por `tailscale/github-action`.
10. **Cerrar los bugs de dominio que el usuario ve** (F3 inversión a coste, F5 precio en céntimos, F6 TWR, F9 fin de mes, F12 Stock Events) o, como mínimo, añadir los tests que los reproducen antes de tocar la UI. Sin esto, el rediseño cambia la piel pero no la contabilidad.
11. **Endurecer el entorno dev:** `host: 127.0.0.1` o no activar `TEST_AUTH_ENABLED` por defecto; `.dev.vars` 0600; no copiar credenciales de producción a worktrees.

### Antes del merge de la épica

12. **Refrescar `functional-durations.json`** desde CI (hoy 18/44) y alinear el presupuesto de 6 min con los timeouts reales; decidir si sync entra en el reloj.
13. **Revisar Dependabot #501 y #497:** no mergear #501 mientras rompa la garantía de entrega de correo; #497 necesita un fix de Astro/Vite o dividir el grupo.
14. **Cerrar los tickets móviles/login/onboarding** (#440, #444, #445, #447, #449–#452) y hacer una pasada manual de paridad; sin login/onboarding no se puede borrar el árbol viejo.
15. **Medir antes de #453:** % de sesiones `legacy`, errores por diseño, cobertura móvil y delta de bundle/CI. Umbral sugerido: <1 % legacy y cero bugs abiertos exclusivos del viejo.

### Después del merge

16. **#453:** borrar `src/components`, `legacy.css`, los dos toggles, `design.ts`, `section-design.ts`, `data-ui`, `chart-theme.ts` y los guards de convivencia; simplificar shell/workspace. ~20 500 líneas.
17. **Capa de dominio única:** `domain/model`, un solo `Transaction`, `command-schemas` compartido, `chart-theme` fuera del dominio, `apply-command`/`import.ts` partidos, test de grafo de dependencias.
18. **Rendimiento:** bootstrap por año + SQL, polling 30–60 s y un solo pull, no precargar el árbol inactivo, async dashboard viejo, memoizar dashboard/registro, virtualizar filas, no precalentar PDF sin intención.
19. **Seguridad:** CSP/frame/HSTS/Referrer-Policy, `urlQueryParams` correcto, rate limit por usuario en market/import/stockevents, sesiones sin tokens en JS, shim de test con `BETTER_AUTH_URL` loopback y `NODE_ENV !== 'production'`, acciones por SHA, audit a `moderate`.
20. **Operaciones:** compose/unidades versionados, backup externo cifrado + alerta + simulacro, retención de audit/sync, healthcheck con DB/migración, herramientas de reparación en una imagen `tools`.
21. **Gestión:** `delete_branch_on_merge=true`, borrar 76 ramas locales + 57 remotas, podar worktrees, milestone «neón de garaje», release `v2.1.0` con changelog al mergear #454.

---

## 16. Lo que está sano (no tocar)

- **Auth y multi-usuario:** trigger de admisión atómico, sesión sin caché, linking implícito desactivado, passkeys con `userVerification`, OTP hasheado, `assertOwnedReferences`, `userId` en todos los repositorios. No hay IDOR/SQLi/XSS/CSRF/SSRF explotable.
- **Sync base:** identidad del cliente, dedupe por `id`/`legacyId`, replay por `sync_commands`, `baseVersion`, round-trip real contra SQLite. Los bugs son de bordes multi-dispositivo, no del diseño.
- **Dinero/fechas:** `money.test.ts` (44 casos de `format`), `month.test.ts`, tests de inversión, presupuesto y recurrencia; el problema es el filtro por año, no la aritmética.
- **ADR 0010:** aislamiento de imports real (`neon → components` = 0; seams declarados); `style-isolation`/`styles-guards` lo vigilan.
- **Effect contenido** y sin sobre-abstracción; pocos barrels y huérfanos.
- **Mercado:** caché memoria + edge + deduplicación en vuelo; Yahoo/Twelve Data/CoinGecko con timeouts; no se envía la librería al navegador.
- **índices y consultas del bootstrap** (salvo el filtro en JS y el N+1 del export): los planes usan índices, no table scans.
- **Tests meta** de documentación/estilos: baratos y han evitado drift real; no borrar.
- **Operación local:** `db:repair` dry-run por defecto + transacción + backup obligatorio; `reports:backfill` idempotente; `archive-local`/`setup-local` con guardas; `test-all` con logs por fase.

---

## 17. Anexos

| Informe | Contenido |
|---|---|
| `00-contexto.md` | Contexto, cifras y reglas usadas por los subagentes |
| `01-arquitectura-estructura.md` | Capas, ciclos, god files, fronteras, navegabilidad |
| `02-doble-diseno.md` | Legacy vs neón, duplicación, retirada #453 |
| `03-dominio-stores-sync.md` | 17 riesgos de dominio/sync, tests que los ocultan |
| `04-servidor-api-db.md` | Rutas, auth, D1/SQLite, migraciones, 20 hallazgos |
| `05-tests.md` | Inventario, tests sin valor, huecos, CI de tests |
| `06-ci-github.md` | Workflows, protección de main, Dependabot, deploy, ramas |
| `07-config-build-deps.md` | Overrides, typecheck Vue, Node, Docker, tooling |
| `08-seguridad.md` | 12 hallazgos, áreas sanas, modelo de amenaza |
| `09-rendimiento.md` | Arranque, bundle, listas, DB, mediciones |
| `10-docs-drift.md` | 13 drift, mapa de autoridad, veredicto por documento |
| `11-scripts-operaciones.md` | Deploy, backups, reparación, jobs, migraciones |
| `12-producto-github.md` | Backlog, PRs, épica, ramas, releases |
| `13-codigo-muerto-deuda.md` | Borrado seguro, duplicación, top 10 |
| `14-dominio-financiero.md` | 16 bugs de dinero/fechas/inversión, tests que faltan |

> Los 14 informes están completos. El maestro se escribió con el árbol ya actualizado a `c066124c`; los informes 01, 04 y 05 contienen alguna cifra del árbol previo (431 módulos, 120 unit) y se corrigen aquí con las cifras actuales (539 ficheros, 133 unit).

---

## 18. Nota final

No hay que reescribir el proyecto. Hay que **cerrar la integración** (main/épica/#494), **recuperar la red de seguridad** (cobertura real, smoke de sync, deploy con backup/rollback) y **terminar la retirada del diseño viejo**. Ese orden evita que el coste de mantener dos productos y tres ramas largas se coma el buen trabajo que ya hay.
