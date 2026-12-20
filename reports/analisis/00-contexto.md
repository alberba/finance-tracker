# Contexto compartido — análisis exhaustivo del proyecto

Fecha: 2026-11-17. Repo: `/Users/albertsalom/Proyectos/finance-tracker` (`alberba/finance-tracker`).
Rama: `epic/neon-de-garaje`, actualizada por fast-forward a `origin/epic/neon-de-garaje` (`c066124c`) a las 11:06.
**Aviso:** el checkout local estaba 56 commits por detrás del remoto; los informes escritos antes de las 11:06 pueden describir el árbol antiguo. El árbol actual tiene 165 ficheros en `src/neon` y 24 572 líneas.

## Qué es

App personal de finanzas (movimientos, presupuestos, inversión, patrimonio, informes) con:

- Astro 7 (`output: 'server'`) + Vue 3 + Pinia 4 + Tailwind 4 + Effect 4.
- Dos diseños conviviendo (ADR 0010): `src/neon/` (nuevo; ya migradas las 8 secciones) y `src/components/` + `src/styles/` (antiguo, congelado, bugfixes). `pnpm lint` prohíbe imports cruzados salvo seams documentados.
- Runtime dual: Cloudflare Workers + D1 en dev/test; Node standalone + SQLite (better-sqlite3) en producción self-hosted (Docker + Oracle).
- Auth Better Auth 1.7.18; Sentry; informes vía GitHub Issues; mercado (Yahoo, Bitvavo); sync v2 con outbox; cifrado de datos privados.

## Estructura y tamaño (árbol actual)

| Zona | Ficheros | Líneas |
|---|---|---|
| `src/components` (diseño viejo) | 137 | 16 426 |
| `src/neon` (diseño nuevo) | 165 | 24 572 |
| `src/domain` | 32 | 5 380 |
| `src/stores` | 16 | 5 038 |
| `src/composables` | 27 | 1 382 |
| `src/lib` | 79 | 11 554 |
| `src/db` | 39 | 7 042 |
| `src/pages` | 31 | 2 057 |
| `src/scripts` | 24 | 3 211 |
| `tests/unit` | 136 | 20 730 |
| `tests/component` | 60 | 5 360 |
| `tests/integration` | 63 | 12 006 |
| `tests/e2e` | 73 | 10 625 |
| `scripts` | 27 | 3 579 |
| `docs` | 39 | 5 888 |

Ficheros más grandes: `src/stores/sync.ts` 1 011, `src/lib/server/sync/apply-command.ts` 997, `src/scripts/state.ts` 841, `src/neon/sections/investment/view-model.ts` 780, `src/stores/recurring.ts` 759, `src/lib/client/command-mapping.ts` 687, `src/lib/server/issue-reports/service.ts` 650, `src/neon/entry/NeonEntrySheet.vue` 649, `src/pages/api/data/import.ts` 643, `src/lib/server/issue-reports/github.ts` 619, `src/stores/movements.ts` 607, `src/neon/sections/wealth/view-model.ts` 588, `src/domain/dashboard/view-model.ts` 550.

## Migración de diseño (estado real)

- `src/config/section-design.ts` marca como migradas **las 8 secciones**: dashboard, transactions, budget, wealth, investment, goals, settings, data.
- `src/neon/sections/` contiene 165 ficheros: budget, data, goals, investment, reports, settings, transactions, wealth.
- Issues de migración abiertas: #440 (detalle activo móvil), #444 (Configuración móvil), #445 (temas), #447 (Datos móvil), #448/#449 (Mis reportes), #450 (detalle/hilo móvil), #451 (login), #452 (onboarding), #453 (borrado del diseño viejo), #454 (merge de la épica), #419 (épica).
- `DEFAULT_DESIGN = 'neon'`; el toggle sigue existiendo para el árbol antiguo.

## Tests y CI

- `pnpm test` = Vitest con 3 proyectos: unit (node), component (happy-dom), integration (better-sqlite3 + migraciones D1 reales). 296 ficheros de test; ~2 000+ casos.
- Cobertura configurada con umbrales muy bajos: líneas 29 %, statements 29 %, funciones 28 %, ramas 26 %. `pnpm test` NO genera cobertura; CI tampoco ejecuta `pnpm test:coverage`. `include` excluye `src/neon`, `src/db`, `src/pages`, `src/scripts` y `middleware.ts`.
- E2E: `playwright.config.ts` (general), `playwright.sync-v2.config.ts`, `playwright.bitvavo.config.ts`, `playwright.auth.config.ts`, `playwright.browser.ts`.
- CI `.github/workflows/playwright.yml`: lint, check, vitest, migraciones, build en PR, smoke E2E; reutiliza validación de PR por árbol.
- `browser-regression.yml` (semanal: vitest + 4 shards E2E + sync + auth + presupuesto de 6 min).
- `deploy.yml` (workflow_run de CI en main → Tailscale + SSH a Oracle + Docker).
- `audit.yml` (semanal, `pnpm audit:prod`, abre issue); `enrich-web-issue.yml` (OpenCode analiza reportes web).
- Dependabot semanal con 5 grupos; PRs abiertas #497–#501 (dos failing).

## Estado GitHub observado (2026-11-17)

- PRs abiertas: #494 (feat 487, CI verde, 71 ficheros, +13 307/−1 600), #496–#501 (Dependabot; #497 y #501 failing).
- Issues abiertas: ~27, incl. épica #419, #454 merge de la épica, #453 borrado del diseño viejo, #480, #487–#493, #450–#452, #444–#449, #440, #407, #389, #350, #330, #270, #264, #191.
- 108 ramas locales, 49 ya mergeadas en main; 69 ramas remotas.
- `main` está 12 commits por delante de la épica (incluye TESTING_STANDARDS.md y bumps); la épica está 94 por delante de main.

## Señales ya detectadas (verificar, no dar por buenas)

- Duplicación estructural entre diseño viejo (137 ficheros) y nuevo (165 ficheros); coste de mantener dos árboles, dos view-models y tests duplicados.
- `as any` + `eslint-disable` localizados en sync y repositorios.
- Solo un `test.skip` (`tests/e2e/webmcp.spec.ts:5`), pero puede haber tests tautológicos, duplicados o que no cubren nada.
- Tests meta (`documented-paths`, `docs-links`, `style-isolation`, `styles-guards`, `sheet-drag`, `component-boundaries`, `balance-test-files`, `opencode-permissions`) que pueden ser valiosos o frágiles.
- Scripts one-off de reparación/backfill (`scripts/repair-corrupted-data.ts`, `scripts/reports-backfill.ts`) con lógica de 1 428 líneas en `scripts/lib/repair-plan.ts`.
- Docs abundantes (39) con riesgo de drift respecto al código.
- CI con presupuesto de 6 minutos para toda la suite; posible tensión entre cobertura y tiempo.
- `wrangler.toml` con vars no secretas (client IDs, DSN) — verificar si algo debería ser secret.
- El checkout local estaba 56 commits por detrás del remoto y la rama no avisaba de ello; el árbol de trabajo no era el de la épica real.

## Reglas para los subagentes

1. **Solo análisis. No modifiques código, configs, tests ni docs existentes.** El único fichero que puedes crear es tu informe asignado en `reports/analisis/`.
2. No ejecutes `pnpm install`, `pnpm test`, `pnpm build`, `pnpm lint`, ni Playwright: son caros y concurrentes. Sí puedes usar `git`, `gh` (lectura), `rg`/grep, `read`, `find`, `wc`, `node --check` y scripts de lectura puntuales.
3. Verifica cada afirmación con evidencia (`ruta:línea`). No inventes. Si no puedes confirmar algo, dilo como hipótesis.
4. Prioriza hallazgos accionables: severidad (crítico/alto/medio/bajo), impacto, esfuerzo (S/M/L), confianza (alta/media/baja) y recomendación concreta.
5. Nada de relleno ni elogios. Si un área está sana, dilo en una línea y pasa a lo demás. Máximo ~1 500 palabras por informe salvo que el área lo justifique.
6. Español.
