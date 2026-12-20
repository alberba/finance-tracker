# 01 — Arquitectura y estructura global

Fecha: 2026-11-17. Base: 431 módulos bajo `src/`, 1 925 imports resueltos leyendo todos los `import`/`export … from` y resolviendo rutas relativas.

## Veredicto

Hay **una frontera que funciona** (el aislamiento de diseño de ADR 0010) y **ninguna otra**: no existe dirección de dependencias declarada ni verificada entre dominio, persistencia, servidor y cliente. El problema de fondo no son los ficheros grandes: es que `src/scripts` se convirtió en el kernel compartido sin serlo por diseño, y que el contrato de sync vive en `lib/server` mientras lo ejecuta el navegador. Los god files son síntoma.

## Mapa real

```
pages/ ─────────────► lib/server ──► db ──► schema
  │                        ▲  │
  │                        │  └──► domain
  ▼                        │
components(old) ─► scripts ─► stores ─► lib/client ─► (lib/server/…/command-schemas)
  │                  ▲  │       │  │
  ▼                  │  └► domain│  └► composables ─► lib/client
neon ────────────────┘          └► services ─► lib/client + tipos de lib/server
```

| Desde → hacia | Nº |
|---|---|
| `domain` → `scripts` | **37** |
| `pages/api` → `db` | **66** |
| `stores` → `lib/client` | 36 |
| `stores` → `composables` | **12** |
| `scripts` → `stores` | 11 |
| `components` → `services` | 8 |
| `db` → `lib/server` | **6** |
| `components` → `lib/client` | 6 |
| `lib/client` → `lib/server` | **5** (runtime) |
| `components` → `neon` | 3 (seams) |
| `neon` → `components` | 0 ✅ |

## Hallazgos

### A1 · `src/scripts` es el kernel de facto (crítico)

[`scripts/types.ts`](/Users/albertsalom/Proyectos/finance-tracker/src/scripts/types.ts:53) lo importan **121 módulos de 12 capas** (43 componentes, 21 dominio, 19 neón, 11 stores, 6 lib, 2 db). Ese mismo árbol guarda el arranque (`app.ts`, `shell.ts`), código DOM (`toast.ts`, `charts.ts`) y el modelo de estado. Arrastra tres inversiones: `db` importa tipos de aplicación (`db/repositories/market.ts:17`, `db/schema/market.ts:20` — el *schema* SQL depende del tipo del cliente), `lib/server` también (`lib/server/market-data.ts:3`) y `domain` depende de 37 símbolos del bootstrap.

**Impacto:** el modelo no tiene dueño; mover `State` son 121 ficheros. **M-L · alta.** Extraer `src/domain/model/` y las utilidades puras a `lib/`; en `scripts`, solo bootstrap y DOM.

### A2 · `domain` lee el DOM y los tokens del diseño antiguo (crítico)

[`domain/investment/view-model.ts:10`](/Users/albertsalom/Proyectos/finance-tracker/src/domain/investment/view-model.ts:10) usa `seriesColor` de `scripts/chart-theme.ts:23-24`, que hace `getComputedStyle(document.documentElement)` sobre `src/styles/legacy.css`. En Node devuelve cadenas vacías; en navegador, colores del diseño congelado. `CODING_STANDARDS.md` exige `domain/**` puro y que lo compartido no dependa de ningún diseño; **el lint no lo ve** porque es lectura de CSS, no un import.

**Impacto:** Inversión no puede migrar a neón sin reescribir sus view-models. **S-M · alta.** `domain` devuelve un índice de serie (`0..9`) y cada diseño resuelve el color.

### A3 · Tres ciclos reales (alto)

1. **Store ↔ lib/client**: [`stores/movements.ts:8`](/Users/albertsalom/Proyectos/finance-tracker/src/stores/movements.ts:8) → [`lib/client/command-mapping.ts:81`](/Users/albertsalom/Proyectos/finance-tracker/src/lib/client/command-mapping.ts:81) → `stores/sync.ts:318` (import dinámico de `./movements`).
2. **Cache ↔ proyección**: `lib/client/idb-cache.ts:20-21` ↔ `sync-read-model.ts:2-3` ↔ `v2-state-projection.ts:15`.
3. **Capa**: `db/client.ts:11` importa `lib/server/cloudflare-env`; y `db/repositories/authentication.ts:5,55` **ejecuta** `initializeNewUser` (flujo de negocio) desde el repositorio, que vuelve a `db/repositories/*`.

**Impacto:** el ciclo 1 impide testear `command-mapping` sin Pinia. **M · alta.** `command-mapping` recibe el enqueue como parámetro; `initializeNewUser` pasa a `lib/server/auth/`.

### A4 · El contrato de sync vive en `lib/server` pero lo ejecuta el cliente (alto)

Imports **en runtime** desde el navegador: `lib/client/idb-cache.ts:24` (`SYNC_ENTITY_TYPES`), `outbox.ts:24-27` y `pending-overlay.ts:18-21` (`syncCommandSchema`, `transactionOperationSchema`), más `stores/sync.ts:48`. Hoy es inocuo (solo importa `effect` y `lib/schema`), pero [`command-schemas.ts`](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/sync/command-schemas.ts:1) está a un import de `db` de meter Drizzle en el bundle, y el nombre dice lo contrario.

**Impacto:** trampa latente de bundle. **S · alta.** Mover a `src/lib/sync-contract/` y prohibir `lib/server/**` desde `lib/client`, `stores`, `composables`, `services` y `neon`.

### A5 · Cuatro representaciones del mismo modelo (alto)

`Transaction` está definido literalmente dos veces — [`scripts/types.ts:53`](/Users/albertsalom/Proyectos/finance-tracker/src/scripts/types.ts:53) y [`lib/finance-core.ts:8`](/Users/albertsalom/Proyectos/finance-tracker/src/lib/finance-core.ts:8) — y una tercera en `db/schema/transactions.ts:22` y otra en `command-schemas.ts:169`. Ya hay deriva: `finance-core` usa `month`/`amount: number`; la tabla usa `accountingMonth`/`amountMinor`; el comando mezcla ambos.

**Impacto:** añadir un campo son 4 ediciones y 3 tests de contrato; el compilador no ve la deriva. **M · alta.** Una fuente en `domain/model` y `satisfies` en schema y command-schemas.

### A6 · God files con responsabilidades mezcladas (alto)

| Fichero | Líneas | Mezcla |
|---|---|---|
| `stores/sync.ts` | 999 | SSE, outbox, IndexedDB, proyección, lock, wipe y toasts (~20 imports, `:1-48`) |
| `lib/server/sync/apply-command.ts:523-812` | ~290 | `performMutation`: `switch` de **69 casos** |
| `pages/api/data/import.ts:78-593` | 515 | un handler POST con parseo, remapeo de ids, upserts y transacción |
| `scripts/state.ts` | 818 | seed, normalización de 15 entidades, localStorage y ordenación |
| `lib/client/command-mapping.ts` | 687 | 21 exports: ids, categorías, metas, presupuestos, patrimonio, stockevents |

Nueve ficheros pasan de 600 líneas y 26 de 400. **Impacto:** el `switch` de 69 casos es donde un tipo de movimiento nuevo se rompe en silencio. **M-L · alta.** Mapa `Record<SyncEntityType, {create,update,remove}>`; extraer `lib/server/data-transfer/`; partir `sync.ts` en engine + store.

### A7 · Dos accesos a datos y una regla que se incumple sola (alto)

[`db/client.ts:1-5`](/Users/albertsalom/Proyectos/finance-tracker/src/db/client.ts:1) dice «API routes must go through a repository, never call `getDb`». `getDb(` aparece en **26 sitios**, casi todos `pages/api/*` (`sync.ts:31`, `data/import.ts:93`, `changes.ts:33`). En paralelo, `db/database.ts` ofrece el modelo Effect que usa `lib/server`, y `pages/api → db` suma 66 aristas directas saltándose `lib/server`.

**Impacto:** no hay capa de aplicación; cada endpoint elige entre repositorio, `getDb` o servicio. **M · alta.** Aceptar `getDb` como inyección (es lo que hace) y corregir el docstring, o mover la lógica a `lib/server/<feature>/service.ts`. Lo que no vale es documentar lo contrario.

### A8 · Lógica de negocio en la capa de rutas (alto)

`pages/api/data/import.ts` (641) y `export.ts` (130) no tienen módulo de servidor: remapeo de ids, creación de categorías y snapshot viven en la ruta. De 26 ficheros en `pages/api`, solo 19 pasan por `runServer`. **Impacto:** import/export no es testeable sin HTTP ni reutilizable por los scripts. **M · alta.** `lib/server/data-transfer/{import,export}.ts`; las rutas, adaptadores.

### A9 · Frontera client/server sin enforcement y test cojo (alto)

No hay `dependency-cruiser`, `eslint-plugin-boundaries` ni `no-restricted-imports`: el único guard es `eslint-design-boundary.ts`, que solo mira diseño. [`tests/unit/component-boundaries.test.ts:16`](/Users/albertsalom/Proyectos/finance-tracker/tests/unit/component-boundaries.test.ts:16) escanea **solo `src/components`** contra 10 nombres de `lib/client`, no `src/neon` ni la dirección entre capas. Deriva ya presente: `components/auth/AccessForm.vue` importa `lib/client/authentication`; `components/reports/IssueReportPanel.vue:14` y `components/settings/SettingsInstrumentEditor.vue:14` importan `lib/client/runtime`.

**Impacto:** la frontera depende de memoria. **S · alta.** Un test de grafo (40 líneas, como el que produjo este informe) que falle ante `client→server` (salvo contrato), `domain→scripts|db|lib/server`, `db→lib/server` y ciclos.

### A10 · `src/services` no significa lo que dicen los docs (medio)

ADR 0006:47 lo sitúa en el servidor; en realidad son 4 wrappers de cliente que importan `lib/client/http` y **tipos** de `lib/server/*` (`services/market-api.ts:4`, `stockevents-api.ts:13`). El embudo hacia `/api` está partido, y [`lib/client/api-client.ts:9-13`](/Users/albertsalom/Proyectos/finance-tracker/src/lib/client/api-client.ts:9) lo admite: «no es el único camino… `market-api`, `state-initialize` y `sync.ts` llaman a `ClientHttp` directamente». **Impacto:** no hay un sitio canónico para una llamada nueva. **S-M · alta.** Renombrar a `src/api/` y documentarlo, o absorberlo en `lib/client/api/`.

### A11 · Navegabilidad: 1 925 imports relativos, ningún alias (medio)

`tsconfig.json` solo hace `extends`. 686 imports suben un nivel, 645 dos, 197 tres o más (máximo: seis `../` en `pages/api/reports/[number]/comments/[commentId].ts:5-18`). `lib` (79 ficheros) mezcla utilidades puras, cliente y servidor. Y `lib/server` no es «solo servidor»: `market-search.ts`, `yahoo-finance.ts`, `stockevents.ts` y `http.ts` son clientes HTTP salientes que acaban en el bundle vía `services`. **Impacto:** cada movimiento de fichero genera ruido y el nombre de `lib/server` induce a error. **S-M · alta.** Alias `@/*`; renombrar `lib/server` a `lib/providers` donde no sea server-only.

### A12 · Duplicación de view-models durante la migración (medio)

`domain/dashboard/view-model.ts` (550) y `neon/dashboard/view-model.ts` (542) modelan lo mismo con vocabulario distinto (`DashboardHeroRange`/`WealthRange`, `DashboardTone`/`FigureTone`) y dos tests. Es el coste previsto de ADR 0010, sin fecha de caducidad. **Impacto:** dos verdades para el mismo cálculo. **S (documentar) / L (unificar) · alta.** Que el nuevo consuma `buildKpi`, `buildIncomeSplit` y `buildNetWorthBand` del dominio.

### A13 · Features sin vertical slice: «reports» toca 10 árboles (medio)

Informes reparte **47 ficheros en 10 árboles**: `components/reports` (14), `domain/reports` (9), `lib/server/issue-reports` (6), `pages/api/reports` (6), `composables` (4), `services` (2), `db` (2), `scripts` (2) y uno en `stores` y `pages/reportes.astro`. `recurring` e `investment` repiten el patrón. **Impacto:** el radio de un refactor es enorme. **L · alta.** Adoptar «misma carpeta por feature en cada capa» en el próximo dominio que se toque.

### A14 · Estado mutable a nivel de módulo en servidor (medio)

[`lib/server/market-data.ts:22-25`](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/market-data.ts:22): `memoryCache`, `inFlightQuotes`, `rateLimitedQuotes` viven en el módulo. Sin interfaz no se reinician entre tests. **Impacto:** estado compartido entre requests y tests, no aislable. **S · media** (no he medido presión real). Encapsular en `Layer` con `Ref`, como ya hace `Http`.

### A15 · Deuda menor

- `scripts/lib/repair-plan.ts` (1 428 líneas) importa `src/db/schema` y reimplementa reglas de reparación: un segundo modelo de negocio fuera de `src`.
- `db/repositories/index.ts` es un barrel de 18 namespaces usado **una vez** (`pages/api/stockevents/_helpers.ts:5`): arrastra todos los repositorios a un import.
- Huérfanos: solo 3 (`cloudflare-workers.d.ts`, `lib/server/local/runtime.ts` — aliasado en build — y `components/ui/PanelHeading.vue`).

## Lo que está sano

- **ADR 0010 se cumple**: `neon → components` = 0; `components → neon` = 3, los tres seams declarados; `neon` solo importa tipos y utilidades puras de `scripts`.
- **Effect contenido**: 0 imports en `domain`, `components`, `neon` y `composables`; `runPromise` solo en `lib/client/runtime.ts`, `lib/server/runtime.ts` y `sync.ts:946`.
- **Pocos barrels y pocos huérfanos**: 3 `index.ts`, 3 ficheros sin importadores; no hay sobre-abstracción. `lib/tone.ts` es el patrón a repetir: el tipo sube a compartido y cada diseño conserva sus clases.

## Riesgos de evolución, por orden

Añadir un campo a un movimiento son 4 modelos + `apply-command` (69 casos) + `command-mapping` + tests: el mayor coste marginal del repo. Migrar Inversión a neón choca con A2; mover cualquier tipo, con A1; añadir un endpoint no tiene sitio canónico (A7/A10); tocar sync exige entender un ciclo (A3) y un contrato al otro lado de la frontera (A4).

**Orden:** (1) test de grafo que congele lo sano y marque aristas prohibidas — S, sin tocar código; (2) `command-schemas` a compartido — S; (3) romper `command-mapping → stores/sync` — M; (4) extraer `domain/model` y matar el `Transaction` duplicado — M; (5) sacar `chart-theme` del dominio — S; (6) partir `apply-command` e `import.ts` — L. Los pasos 1-2 no cambian comportamiento y desbloquean el resto.
