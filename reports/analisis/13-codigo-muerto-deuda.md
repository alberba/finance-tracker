# 13 — Código muerto, deuda técnica y complejidad innecesaria

**Snapshot:** `epic/neon-de-garaje`, commit `c066124c` (17/11/2026 11:10). A las 11:06 aparecieron las secciones nuevas de las ocho áreas y `MIGRATED_SECTIONS` pasó a listarlas; las cifras son de ese commit. No se ha modificado nada.

**Método:** grafo de imports (relativos, alias, `import()` y `<script>` de Astro) y reachability desde páginas, middleware, `vue-app`, configs y CLI; verificación con `rg` de cada candidato, incluidas plantillas. Los tests no cuentan como producción.

## Resumen

- **56 funciones de ≥60 líneas**; las cinco mayores suman 1.561 líneas. No hay `TODO/FIXME/HACK`, código comentado, `debugger` ni `console.log` en `src/`.
- **15 `any`/casts** y **5 `eslint-disable`**, todos con justificación escrita. Zona sana: no requiere campaña.
- **16 exports de repositorios sin una sola referencia** y ~15 símbolos muertos más (tipos, helpers). ~300 líneas.
- **Dos componentes viven solo por su test** (`PanelHeading`, `NeonPopover`): 223 líneas, 0 uso en producción.
- **La migración está completa**: el árbol antiguo (`src/components`, 137 ficheros, 16.426 líneas) sigue accesible por el toggle. Es el mayor borrado posible, pero no es «código muerto» todavía.
- **17 tests meta** (1.676 líneas) y **44 tests de componentes antiguos** (3.733 líneas) son deuda transitoria, no permanente.

## Zonas sanas

Dinero y fecha: una sola implementación en `lib/format.ts` (20 exports, todos con uso) y `lib/number.ts` para entrada; no hay formateadores paralelos. Validación: cliente y servidor comparten `server/sync/command-schemas.ts` y `lib/schema.ts`, sin esquemas duplicados. La deuda real es de convivencia de diseños y de código one-off, no de fundamentos.

## Hallazgos

| # | Hallazgo | Evidencia | Sev. | Impacto | Esf. | Conf. |
|---|---|---|---|---|---|---|
| 1 | Borrar el diseño antiguo y la maquinaria de convivencia (#453) | `src/config/section-design.ts:11-20`; `src/components` 137 ficheros/16.426 líneas; `src/styles/legacy.css:1-306` | alta | ~20.500 líneas de código/tests y ~2.500 de E2E; un solo árbol y un solo juego de tokens | L | alta |
| 2 | Componentes solo usados por su test | `src/components/ui/PanelHeading.vue:1` (16) + `tests/component/PanelHeading.test.ts:1` (35); `src/neon/ui/NeonPopover.vue:1` (74) + test (98) | media | 223 líneas y 2 tests que no cubren producción | S | alta |
| 3 | 16 exports de repositorios sin referencias | `market.ts:436,438,439,445`; `sync.ts:253,255`; `users.ts:177`; `wealth.ts:329`; `accounts.ts:540`; `contributions.ts:387`; `integration-credentials.ts:133`; `stockevents-cash-mappings.ts:275-276`; `stockevents-symbol-mappings.ts:72,196`; `bitvavo.ts:335` | baja | ~150 líneas si se borran también los `*Sql` que solo ellos usan; superficie de API engañosa | S | alta |
| 4 | Símbolos muertos sueltos | `lib/server/http.ts:16` (`httpLayer`); `lib/client/command-mapping.ts:652`; `lib/client/demo-source.ts:21`; `scripts/types.ts:388,392,396,400,416`; `scripts/utils.ts:68`; `scripts/app/dom-helpers.ts:13`; `scripts/app/elements.ts:10`; `domain/reports/report-entry.ts:111`; `lib/server/issue-report-schema.ts:86`; `server/sync/command-schemas.ts:500`; `composables/useSnapshotEdit.ts:149` | baja | ~50 líneas | S | alta |
| 5 | Ficheros/artefactos muertos | `scripts/lib/tcp-proxy.mjs:1` (25, 0 referencias); `src/assets/icons/dashboard-stat-*.svg` (3 ficheros, 13 líneas); `wrangler.toml:22` `AUTH_ENFORCED` (0 lecturas en `src/`) | baja | ruido y configuración engañosa | S | alta |
| 6 | `TONE_TEXT` copiado en 11 componentes nuevos | `neon/dashboard/DashboardMonthCard.vue:13`, `DashboardPendingCard.vue:28`, `DashboardWealthCard.vue:14`, `DashboardInvestmentsCard.vue:18`, `DashboardMobile.vue:58`; `neon/sections/budget/NeonBudgetYear.vue:70`, `…YearGrid.vue:39`, `…YearMobile.vue:51`, `…YearMonth.vue:36`, `…PlanPanel.vue:50`; `neon/sections/wealth/NeonWealthHomeMobile.vue:48` | baja | ~25 líneas duplicadas y tres variantes que se desincronizan | S | alta |
| 7 | Helpers duplicados | `round2`: `lib/number.ts:1` vs `neon/ui/line-chart.ts:39`, `neon/dashboard/view-model.ts:157`, `neon/sections/investment/asset-view-model.ts:120`; `slug`: `scripts/utils.ts:10` vs `lib/finance-core.ts:57`; `todayISO`: `scripts/utils.ts:47` vs `domain/recurring/occurrences.ts:5` | baja | ~30 líneas; dos definiciones que pueden divergir | S | alta |
| 8 | Duplicación de flujo en el cliente API | `lib/client/api-client.ts:76` y `:113` repiten envío, parseo y clasificación (~25 líneas) | baja | una corrección hay que hacerla dos veces | S | alta |
| 9 | Duplicación transitoria gran escala | `domain/dashboard/view-model.ts:178` (550) vs `neon/dashboard/view-model.ts:176` (545); `TransactionPanel.vue:1` (324) vs `NeonEntrySheet.vue:1` (649); `NavIcon.astro` (78 vs 71); `DesignToggle.vue` (51 vs 31) | media | ~1.500 líneas duplicadas que desaparecen con #1; no refactorizar aparte | — | alta |
| 10 | `MonthTotals` designa dos formas distintas | `domain/transactions/registry.ts:25` (income/expense/…) vs `neon/sections/wealth/view-model.ts:27` (accounts/investments/…) | baja | confusión de tipos al cruzar módulos | S | alta |
| 11 | Tres parsers de importes | `lib/number.ts:11` (`parseDecimal`), `neon/sections/settings/view-model.ts:52`, `neon/sections/goals/view-model.ts:328`, `domain/wealth/view-model.ts:83` | baja | reglas distintas para «1.234,56»; consolidar solo con tests | M | media |
| 12 | `performMutation` y el bloque `settingsUpdate` | `lib/server/sync/apply-command.ts:523` (288 líneas, profundidad 7); conversión booleana repetida 7 veces en `:536-566` | media | riesgo al tocar sync; el bloque booleano se puede extraer a un helper | M | alta |
| 13 | Utilidades one-off de reparación | `scripts/lib/repair-plan.ts` 1.428 + `repair-corrupted-data.ts` 230 + tests 772; issue #148 cerrada el 18/09/2026 | media | ~2.400 líneas que ya no se ejecutan salvo emergencia | M | media |
| 14 | Dependencias y docs | `package.json:71` `eslint-plugin-prettier` no se importa en `eslint.config.ts`; `jose` (`:104`) solo lo usan tests; `docs/design/issue-340-mis-reportes.md` 1.027 líneas con #340 cerrada | baja | instalación y documentación más limpias | S | alta |

### Notas que cambian la decisión

**#1 no es mecánico.** `src/pages/login.astro:3` importa `AccessForm`; `FinanceWorkspace.vue:13`, `WelcomeLauncher`; `FinanceTrackerShell` usa `DemoBanner` y `FontPreloads`: hay que portarlos antes de borrar. Además, `domain/investment/view-model.ts:10,166` (código compartido que usa el diseño nuevo) llama a `seriesColor()`, que produce `var(--chart-series-N)`; esos tokens solo existen en `src/styles/legacy.css:107-116,175-184`. Hoy solo los consume la UI antigua —el diseño nuevo ignora `position.color`—, así que con #453 hay que retirar también `chart-theme.ts` y el campo `color`; si un consumidor nuevo empieza a usar `position.color`, heredará tokens que ya no existen. Es el único acoplamiento oculto relevante que he encontrado.

**#13 requiere confirmación, no grep.** El runbook `docs/migration/remediacion-v2-runbook.md` describe la reparación como una ventana única y la issue está cerrada, pero no hay un «ejecutado» explícito. Si el propietario confirma que no se repetirá, script, plan, fixtures y 3 tests se archivan; si no, mantener: es barato frente a rehacerlo.

**#14 `jose`:** no borrar; moverlo a `devDependencies`. Lo usan `tests/integration/auth/oauth.test.ts:2` y `tests/e2e/authentication/server.mjs:1`; hoy viaja en la imagen de producción porque se poda con `--prod`.

## Top 10 «borrar/simplificar»

1. **#453, árbol antiguo completo** — 16.426 líneas + `legacy.css` 306 + tests de componentes 3.733 + `charts.ts`/`chart-theme.ts`/`ChartCanvas.vue`/`math-expression.ts` 483 + guards (~600): **~20.500 líneas**. Añade 26 specs E2E sin override (5.313 líneas; ~2.500 de UI antigua, el resto a portar). Puerta: portar `AccessForm`, `Welcome*`, `DemoBanner`, `FontPreloads` y revisar `--chart-series-*`.
2. **#2, componentes test-only** — 223 líneas y 2 tests; además corrige el drift de `docs/architecture/frontend.md:10`, que afirma que `NeonPopover` lo usa `NeonPendingMenu`.
3. **#3, exports de repositorios** — empezar por `market.ts` (4), `sync.ts` (2) y los `*Sql` que queden huérfanos; ~150 líneas.
4. **#4, símbolos sueltos** — 15 exports, incluidos los guards `isEntityKey`/`isCategoryKey`/`isBudgetType`/`isSnapshotKind`/`isGoalKey` y `escapeAttr`, que es un alias de una línea.
5. **#6 y #7, helpers duplicados** — un `tone.ts` para el diseño nuevo, `round2` desde `lib/number`, y una sola definición de `slug`/`todayISO`; ~55 líneas y menos deriva.
6. **#13, utilidades de reparación** — ~2.400 líneas, solo tras confirmación del propietario.
7. **#14, dependencias** — quitar `eslint-plugin-prettier`, mover `jose`; y con #453, retirar `chart.js`.
8. **#5, basura de configuración** — `AUTH_ENFORCED`, `tcp-proxy.mjs`, tres SVG; 39 líneas y una variable que ya no significa nada.
9. **#12, bloque `settingsUpdate`** — extraer la conversión de 7 booleanos a un helper probado; ~25 líneas menos y mucha menos repetición. No partir `performMutation` sin tests de contrato por entidad.
10. **Docs y artefactos locales** — archivar `issue-340-mis-reportes.md` (1.027 líneas, #340 cerrada), corregir `frontend.md:14` («el resto sigue con su contenido antiguo» ya es falso) y borrar `.atl` (40 K), `.bunshin` (vacío), `odd` (solo `.DS_Store`), `.claude/worktrees/wf_*` y `.scratch` (cientos de MB de trazas y SQL de pruebas). Todo esto es local/ignorado salvo `.claude` y `.codex`, que son configuración de herramientas y no código.

## Falsos positivos descartados

- **`legacyId` (111 referencias) y `wipeLegacyClientData`**: no son deuda; `docs/migration/retention-checklist.md:41-50` los define como identidad de correlación e higiene de logout, no como protocolo v1.
- **`src/lib/schema.ts` (66 líneas)**: shim de Effect Schema usado por `bitvavo-types.ts`, `webmcp.ts` y validadores; no es abstracción vacía.
- **`src/lib/money.ts`**: usado por 12 repositorios; la duplicación de `round2` es otra cosa.
- **`docs/archive/*` y `docs/research/*`**: archivo histórico intencional; `documented-paths.test.ts` vigila las rutas citadas.
- **`OFL-*.txt` de `public/fonts` y `assets/fonts/report`**: licencias obligatorias.
- **`patches/` (2), 19 `overrides` y el `ignoreGhsas`**: los parches están declarados en `pnpm-workspace.yaml` y el ignore va atado a uno de ellos. Revisar, no borrar.
- **`@typescript-eslint/parser`, `vite`, `@better-auth/utils`**: dependencias peer/transitivas o usadas por CLI; no se tocan.
- **`test.skip` de `tests/e2e/webmcp.spec.ts:5`**: deliberado; WebMCP solo existe en Chromium experimental.
- **Tests meta (`style-isolation`, `styles-guards`, `component-boundaries`, `documented-paths`…)**: 1.676 líneas que parecen burocracia, pero atrapan drift real; los ~600 de aislamiento solo sobran tras #1.
- **Los 15 `any`/casts y los 5 `eslint-disable`**: todos llevan comentario que explica por qué; borrarlos esconde la deuda, no la elimina.

## Orden recomendado y ahorro

| Fase | Contenido | Líneas | Riesgo |
|---|---|---|---|
| 1 (esta semana) | #2, #3, #4, #5, #6, #7, #14 | ~600 | bajo; typecheck + tests |
| 2 | #453 con los ports previos | ~20.500 + E2E | medio; requiere E2E completo y revisión manual |
| 3 | #13 tras confirmación; #12 y #11 con tests | ~2.500 | medio |
| 4 | docs y artefactos locales | ~1.100 (docs) | nulo |

El ahorro grande no está en los `any` ni en los flags —ahí el código está limpio— sino en **cerrar la convivencia de diseños**: es la única partida que elimina decenas de miles de líneas sin pérdida funcional, y #453 ya existe. Las partidas 1 y 3-5 son borrado seguro en paralelo.
