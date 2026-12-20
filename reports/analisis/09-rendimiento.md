# 09 — Rendimiento y experiencia de carga

**Fecha:** 2026-11-17 · **Rama:** `epic/neon-de-garaje` · **Alcance:** arranque, bundle, listas, servidor, SQLite/D1 y mediciones.

Solo lectura: no ejecuté `build`, tests, Playwright ni el benchmark. Los planes se midieron con `sqlite3` 3.54 sobre `.data/finance-tracker-v2.sqlite` (esquema real, vacío). Las cifras de `docs/performance-report.md` son de agosto y de la ruta demo; no representan esta rama.

## Resumen

- El mayor coste no es el bundle: es el **arranque autenticado** (cascada de red y sondeo cada 5 s) y el **coste cuadrático** del dashboard y el registro con historial.
- El benchmark mide `?demo=1` y «título visible», no datos cargados; no sirve como puerta de rendimiento.
- Índices, caché de mercado y troceado de secciones están sanos. El problema es el **volumen** (bootstrap sin año, `/api/changes` sin límite) y la **escritura completa** de la caché.
- En móvil pesan sobre todo A4 (sin SSR), B2 (doble prefetch) y C2 (sin virtualización), no el CSS.

## 1. Arranque e hidratación

**A1. `data-finance-ready` espera una cascada y `/api/session` se pide dos veces** — `src/scripts/app.ts:41-85`, `src/scripts/shell.ts:255-268`, `src/stores/sync.ts:244-252,260-305`
**Alto · S · alta · código.** Antes del flag se encadenan sesión → IndexedDB → `/api/bootstrap` → `/api/changes` → flush → `/api/changes`; el shell pide otra sesión en paralelo. Son ~4 RTT en serie más IDB, y el flag solo lo consume la bienvenida (`src/composables/useFinanceReady.ts:10`), no el dashboard. Recomendación: promesa única de sesión, pasar la revisión a `init` y marcar listo tras la caché y el primer bootstrap.

**A2. `/api/bootstrap` trae todo el historial y el filtro por año no se usa** — `src/stores/sync.ts:311`, `src/pages/api/bootstrap.ts:38-43`, `src/lib/server/bootstrap-payload.ts:51-68`
**Alto · S · alta · código; tamaño no medido.** La ruta admite `?year`, pero el cliente nunca lo envía; además carga todas las filas y filtra en memoria. Payload e IndexedDB crecen con el historial; con 10 000 movimientos pueden dominar el arranque. Recomendación: enviar el año, empujar el filtro al SQL y añadir un resumen ligero para el dashboard.

**A3. Sondeo cada 5 s con dos `/api/changes` por ciclo** — `src/lib/client/sync-connection.ts:20`, `src/stores/sync.ts:244-252,706`
**Alto · S · alta · código.** Cada pestaña visible hace 12 ciclos/min con dos consultas idénticas aunque el outbox esté vacío: ~24 peticiones/min, cada una con validación de sesión. En móvil es batería y red constantes; en D1/Workers, CPU. Recomendación: 30-60 s más eventos de visibilidad, omitir el segundo pull sin envío y cargar Stock Events/reportes solo al abrir su panel.

**A4. `client:only` deja el `<main>` vacío y el dashboard pinta ceros antes de tener datos** — `src/components/FinanceTrackerShell.astro:113-145`, `src/stores/financial-state.ts:12-13`, `src/neon/dashboard/NeonDashboardSection.vue:60-72`
**Alto · M · alta · código; duración percibida, hipótesis.** El workspace no se renderiza en servidor: hasta que Vue hidrata no hay contenido. Después, el estado inicial es `EMPTY_STATE_SEED`: «0,00 €» y listas vacías hasta que termina el sync, sin skeleton. En móvil, la ventana en blanco es todo el parseo del bundle y el primer dato es falso. Recomendación: esqueleto SSR y cifras condicionadas a `status === 'ready'`.

**A5. Cada pull reescribe toda la caché IndexedDB y reproyecta el estado completo** — `src/stores/sync.ts:721-735`, `src/lib/client/idb-cache.ts:268-296`, `src/lib/client/v2-state-projection.ts:175-218`
**Medio · M · alta · código.** Ante cualquier cambio remoto (incluidos los propios tras un flush) se hace `clear()` + `put()` de todas las entidades y se reemplaza el `state` entero, invalidando los computeds. Con miles de movimientos es una transacción grande y un pico de GC por edición. Recomendación: escribir solo lo cambiado y memoizar la proyección por revisión.

## 2. Bundle y recursos

**B1. Los dos dashboards se importan estáticamente y arrastran chart.js al arranque** — `src/components/FinanceWorkspace.vue:7,12,46,58`, `src/scripts/charts.ts:1-13`, `src/components/dashboard/DashboardNetWorthBand.vue:14`
**Alto · S · alta · código; tamaño no medido.** `DashboardSection` (diseño viejo) entra en el chunk inicial aunque el diseño sea `neon`, y con él chart.js. El dashboard nuevo dibuja SVG (`src/neon/ui/line-chart.ts`): chart.js es peso muerto para esos usuarios. Recomendación: `defineAsyncComponent` para el dashboard viejo y chart.js detrás de esa rama.

**B2. El prefetch ocioso descarga los dos árboles de diseño** — `src/components/FinanceWorkspace.vue:81-94`
**Alto · M · alta · código.** A los 3 s de inactividad se ejecutan los loaders de las 7 secciones viejas **y** las 7 nuevas (más reportes), aunque solo una rama se renderice: decenas de chunks duplicados. En móvil compite con el sync y llena la caché del SW. Recomendación: precargar solo el árbol activo; el otro, al cambiar de diseño.

**B4. El «precalentado» del PDF descarga pdfmake y 460 KB de fuentes en cada carga de producción** — `src/scripts/shell.ts:147-180`, `src/lib/client/monthly-report-pdf.ts:67-77`
**Medio · S · alta · medido (460 KB de `src/assets/fonts/report`).** Tras registrarse el SW, todo usuario descarga pdfmake y 6 TTF (424 KB) en idle aunque nunca genere un informe; contradice ADR 0009 y consume datos móviles. Recomendación: precalentar solo tras la primera apertura del panel, o con `saveData`/Wi-Fi.

## 3. Listas y vistas

**C1. Agrupación cuadrática, trabajo duplicado y búsqueda sin debounce** — `src/domain/transactions/registry.ts:143-161`, `src/stores/movements.ts:146-161`, `src/components/transactions/RegistryToolbar.vue:64`, `src/neon/sections/transactions/NeonRegistryFilters.vue:75`
**Alto · S · alta · complejidad medida en código.** `buildMonthGroups` hace `byMonth.set(month, [...anterior, tx])` por movimiento: O(n²) dentro del mes. Se ejecuta dos veces por cambio (grupos y `yearCount`, que recalcula lo mismo) y otra por tecla, sin debounce. Con 5 000 movimientos/mes son ~12,5 M copias por pasada. Recomendación: `push`, `yearCount` desde `monthGroups` sin filtros y debounce de 150 ms.

**C2. Sin paginación ni virtualización en el registro** — `src/components/ui/LedgerTable.vue:105-129`, `src/neon/sections/transactions/NeonLedger.vue:54-81`
**Alto · M/L · alta · código.** Se renderizan todas las filas visibles; al filtrar, todos los meses y coincidencias, sin ventana. Miles de `<tr>` elevan layout y scroll móvil; el plegado solo ayuda sin filtros. Recomendación: virtualizar o paginar por mes con «cargar más».

**C3. El dashboard recalcula 12 meses recorriendo todas las transacciones por cuenta** — `src/domain/dashboard/view-model.ts:191-201,503`, `src/lib/finance-core.ts:156-204,287-325`, `src/neon/dashboard/view-model.ts:385`
**Alto · M · alta · complejidad en código; latencia no medida.** `getWealthByMonth` recorre todas las transacciones por cada cuenta y activo, 12 veces; el dashboard nuevo repite el patrón y ordena el histórico para recientes. Con 10 cuentas y 10 000 movimientos son ~1,2 M iteraciones por recálculo, invalidado en cada sync o edición. Recomendación: saldos en una pasada mensual, memoización por revisión y top-N.

## 4. Servidor y base de datos

**D1. El middleware valida sesión y principal en cada petición** — `src/middleware.ts:99-112`
**Medio · M · alta · código.** `getSession({ disableCookieCache: true })` más `authenticatedPrincipal` son dos consultas por request; con A3, ~48 extra/minuto por pestaña. En SQLite es barato; en D1/Workers multiplica coste y latencia. Recomendación: caché de cookie o principal por sesión, y menos sondeo.

**D2. Exportación N+1 e importación/borrado fila a fila; en D1 no hay transacción** — `src/pages/api/data/export.ts:92-103`, `src/pages/api/data/import.ts:187-229`, `src/lib/server/wipe-user-data.ts:65-135`, `src/db/repositories/shared.ts:135-140`
**Alto para restauraciones grandes · L · alta · código.** Export lanza una consulta por snapshot y aportación (el bootstrap ya tiene versiones por lote). Importar 10 000 movimientos son 10 000 `INSERT`; el borrado previo va fila a fila. En D1 `runInTransaction` no abre transacción: un fallo deja datos parciales y se superan límites de sentencias/tiempo; en SQLite hay transacción, pero sigue lento. Recomendación: `bulkInsert` por lotes, `DELETE ... WHERE user_id` y restauración resumible en D1.

**D3. `/api/changes` sin límite y sin retención** — `src/db/repositories/sync.ts:173-182`, `src/pages/api/changes.ts:34-44`, `src/lib/server/sync/apply-command.ts:491-503`
**Medio · M · alta · código.** Devuelve todos los cambios desde el cursor, sin `LIMIT` y sin el `hasMore` que el cliente espera; un dispositivo offline semanas descarga el historial entero. `sync_changes`, `sync_commands` y `audit_events` no se purgan. Recomendación: `LIMIT` + cursor/`hasMore` y purga o compactación por revisión.

**D4. Lo que está sano:** los planes medidos usan índices (`transactions_user_id_idx`, `sync_changes_user_id_revision_idx`, `budget_entries_user_id_year_month_idx`, `snapshot_balances_user_id_snapshot_id_idx`, `contribution_allocations_user_id_contribution_id_idx`), sin *table scans* en el arranque. La caché de mercado tiene memoria + edge + deduplicación en vuelo (`src/lib/server/market-data.ts:52-110`) y el bootstrap agrupa las consultas hijas. El problema es el volumen, no el esquema.

## 5. Mediciones existentes

**E1. El benchmark no mide el arranque real** — `scripts/benchmark-performance.mjs:104-105,38-43`, `docs/performance-report.md:25-27,46`
**Alto para decidir · S · alta · código.** Navega a `/?demo=1`: sin login, sesión, bootstrap, IndexedDB ni sync. `appReadyMs` para cuando `#dashboard-title` es visible, y ese título se pinta con el estado vacío antes de los datos; los 818 ms no son «dashboard usable» con datos. El informe es del 2026-08-08, anterior al neón (#429), y su sección de Replay ya no describe el código (`sentry.client.config.js:20-25`). Recomendación: escenario autenticado, esperar `data-finance-ready` y el primer importe real, y publicar fecha/commit.

**E2. El presupuesto de 6 minutos mide el workflow, no la suite; las duraciones están caducadas** — `.github/workflows/browser-regression.yml:115-130`, `tests/e2e/functional-durations.json`
**Medio · S · alta · código.** El cálculo usa `run_started_at` hasta el job `budget`, incluyendo cola, runners y `docker pull`; puede fallar sin que la suite sea lenta. `functional-durations.json` cubre 19 de 35 specs (suma 389 s) y le faltan neón, startup y sync. No hay job que ejecute `benchmark:performance`. Recomendación: medir la duración real del runner desde el JSON de Playwright, refrescar duraciones y añadir un job nocturno con umbral de JS de arranque y p95 de bootstrap.

## Prioridad recomendada

1. **A1/A2**: menos peticiones y bootstrap por año; cambios pequeños, mejora percibida grande.
2. **A3**: bajar el sondeo y quitar el pull doble; batería y coste servidor.
3. **B1/B2**: dejar de cargar el diseño que no se usa; ahorro directo de red.
4. **C1/C3**: CPU del cliente con historial; lo que más degrada con los años.
5. **E1**: arreglar la medición antes de seguir optimizando a ciegas.
