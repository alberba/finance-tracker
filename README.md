# Finance Tracker (Astro + bun)

Tracker financiero web para presupuestos, patrimonio, inversiones y objetivos.

## Qué incluye

- Dashboard mensual/anual (ingresos, gastos, inversión, patrimonio, crecimiento)
- Registro de movimientos por mes (ingreso/gasto/inversión)
- Presupuesto por categoría y comparación contra real
- Patrimonio total con snapshots mensuales (liquidez, inversión, pasivos)
- Módulo de inversión con distribución de activos y aportes
- Objetivos con barra de progreso y ritmo mensual necesario
- Configuración editable de cuentas, activos y categorías
- Exportación/importación JSON + exportación CSV de movimientos
- Informe mensual de movimientos por periodo, en PDF y CSV, desde Movimientos → Exportar, con los filtros puestos allí
- Persistencia autenticada en sync; la demo conserva su estado local aislado
- Cotizaciones server-side para instrumentos configurados y movimientos recurrentes con revisión explícita

En iPhone y iPad hace falta iOS 17 o posterior: los selectores usan `popover`, que Safari no tiene antes.

## Estructura principal

- `src/pages/index.astro`: página principal de Astro
- `src/scripts/app.ts`: runtime del tracker (TypeScript)
- `src/domain/`: modelo financiero (`model.ts`) y sus reglas, una carpeta por concepto
- `src/lib/`: piezas sin negocio (números, dinero, fechas) y entrada/salida de cliente y servidor
- `tests/fixtures/seed.json`: fixture de tests con datos semilla sintéticos y neutros (la app no lo importa)
- `src/data/demo-seed.ts` y `src/data/demo-bootstrap.json`: datos del modo demo
- `src/styles/`: `global.css` (entrada) y `common.css` (fuentes, reset); los tokens, en `src/neon/styles/neon.css`

## Ejecutar en OrbStack (Docker)

```sh
bun run local:setup
bun run local:up
```

`local:up` usa Astro en desarrollo con hot reload; `bun run local:up:prod` prueba la compilación de producción.
Abre la URL que muestra `local:up` y usa el correo y la contraseña de `.env.selfhost`.
Cada worktree usa su propio puerto y volumen; el checkout principal usa el puerto 4321.
SQLite se guarda en un volumen persistente. `local:up` usa el target `development`; `local:up:prod` usa la imagen de producción (Oracle).
Consulta [la guía de ejecución local y self-hosting](docs/operations/self-hosting.md).

## Ejecutar en local (Astro)

```bash
bun install
bun run setup:worktree
bun run dev
```

`bun run setup:worktree` crea `.dev.vars` (con el atajo de autenticación de test) y aplica las
migraciones a la SQLite local (`.data/finance.sqlite`). Sirve igual en el checkout principal que
en un worktree. `bun run dev` lee su configuración de `.dev.vars`.

En local `http://localhost:4321` carga, pero sus llamadas a `/api/*` responden 401 sin sesión de
Better Auth (los contratos están en [autenticación](docs/operations/authentication.md)). Para entrar:

- `http://localhost:4321/?demo=1`: la demo con datos sintéticos.
- Con la cabecera `X-Test-User-Email: developer@e2e.test`: tus datos locales, como en los E2E.
  Por ejemplo, `agent-browser open http://localhost:4321 --headers '{"X-Test-User-Email":"developer@e2e.test"}'`.
- Con tu cuenta y un export de producción: `bun run dev:account`.

Varios worktrees, capturas, consultas a la SQLite local y pruebas en el móvil:
[desarrollo local](docs/operations/dev-local.md).

### Mercado y reglas recurrentes

Configura el símbolo de cada activo en la columna «Cotización» de `Configuración → Activos`. Si sus movimientos llevan símbolo y el activo aún no tiene uno, la columna propone el de Yahoo («Usar XDWH.DE», «Usar BTC-EUR»): la misma acción en una bolsa en euros antes que en EE. UU. o Londres, y una criptomoneda en euros. Yahoo Finance es el proveedor por defecto y no necesita clave: usa símbolos de Yahoo como `VWCE.DE`, `AGED.MI` o `BTC-EUR`. Un fondo también se puede enlazar por su ISIN o su código de Morningstar (`0P…`): si Yahoo no lo cotiza, el valor liquidativo diario sale de Morningstar, también sin clave. Las cotizaciones y la búsqueda se consultan en el servidor mediante `yahoo-finance2`; la librería no se envía al navegador. CoinGecko, opcional, requiere `COINGECKO_API_KEY` en el `.env` de producción ([self-hosting](docs/operations/self-hosting.md#producción-en-oracle)) o en `.dev.vars` en local.

`MARKET_DATA_PROVIDER`, `MARKET_QUOTE_STALE_MINUTES` y `MARKET_QUOTE_CACHE_SECONDS` son variables públicas de runtime (en producción, del `.env`; en desarrollo, de `.dev.vars`). La caché local está en 300 segundos para no consumir créditos innecesariamente en el plan gratuito. Los vencimientos de reglas se generan al abrir la aplicación y permanecen fuera de balances hasta confirmarlos.

Para probar Yahoo en local, ejecuta `bun run setup:worktree` y arranca `bun run dev`; no hace falta configurar una API key. El símbolo visible y el ticker de consulta son independientes: puedes mostrar `BTC` y consultar `BTC-EUR`. Cada resultado y el ticker elegido tienen un enlace a su ficha de Yahoo para comprobar el activo, el mercado y la moneda antes de guardarlo. Ambos símbolos y el proveedor se sincronizan por usuario y sobreviven a las recargas.

Los precios se refrescan cada cinco minutos mientras la aplicación está visible y conectada. Las peticiones se cachean y deduplican, y se conserva el último precio válido si falla el proveedor. La fecha mostrada corresponde al dato de mercado; se marca como retrasado si Yahoo declara retraso o el precio es antiguo. Yahoo es una fuente no oficial y su disponibilidad, cobertura y retraso dependen del mercado: actualizar el panel no convierte un dato retrasado en tiempo real. La licencia MIT de la librería no sustituye las condiciones de uso de los datos de Yahoo.

Una posición que cotiza en otra divisa se convierte a la moneda base con el tipo de Yahoo (`USDEUR=X`) o, si falla, con el del Banco Central Europeo; si fallan los dos, con el último guardado, marcado como atrasado. Sin ninguno, la posición se estima con el último cierre de su cuenta: nunca se aplica 1. Los tipos se guardan contra el euro, uno por divisa y día y comunes a todos los usuarios, y de ahí se cruza cualquier otra moneda base.

El detalle de un activo con símbolo dibuja su cotización de 1 día (cada 5 minutos, unos 15 minutos tarde) a 5 años (`/api/market/history`); un fondo empieza en una semana, porque solo tiene un precio al día. Twelve Data ya no se usa: su plan gratuito no permite mostrar sus precios a personas, y los instrumentos guardados con él se cotizan desde Yahoo. CoinGecko es otra opción para instrumentos cripto. Las fuentes estudiadas están en [cotizaciones gratuitas](docs/research/cotizaciones-gratuitas-2026-11-28.md). [yahoo-finance2](https://github.com/gadicc/yahoo-finance2) · [Simple Price de CoinGecko](https://docs.coingecko.com/reference/simple-price)

Para una clave CoinGecko Demo usa `COINGECKO_API_PLAN=demo`; para una clave Pro usa `COINGECKO_API_PLAN=pro`. Los instrumentos existentes se pueden cambiar de proveedor desde Configuración.

## Base de datos y despliegue

El servidor es Astro con Node y SQLite (`better-sqlite3`), en desarrollo, tests y producción.
`SQLITE_PATH` elige el fichero (por defecto `.data/finance.sqlite`). Al cambiar `src/db/schema/`,
la migración se escribe a mano en `migrations/` con el siguiente número libre tras la base
(`0000_base.sql` contiene el esquema completo); `scripts/local-init.mjs` las aplica por orden de
nombre: `bun run db:migrate:local` en local, y el arranque de los E2E y de la imagen Docker.

Producción corre la imagen Docker en un servidor propio (Oracle ARM), detrás de Nginx Proxy
Manager, con la base en un volumen: ver [self-hosting](docs/operations/self-hosting.md#producción-en-oracle).
`.node-version` y `packageManager` fijan Node y bun (gestor de paquetes; el runtime es Node).

La aplicación usa Better Auth y roles persistidos en la base. Configura las claves y proveedores
según [autenticación](docs/operations/authentication.md).

## Validación

```bash
bun run build
bun run check
```

## Sentry

Los errores llegan a Sentry por dos caminos independientes:

- Cliente: `@sentry/astro` inyecta `sentry.client.deferred.js`, que carga
  `sentry.client.config.js` tras `load` + idle (o al primer fallo de API,
  vía `src/lib/client/sentry-loader.ts`): el SDK no compite con el arranque.
  La pieza compartida de cliente (`src/lib/client/error-reporting.ts`) marca cada fallo
  de API que no provocó quien usa la app con `api.endpoint` (sin query string),
  `api.category` y `api.status`.
- Servidor: el middleware inicializa `@sentry/node` en la primera petición si
  `SENTRY_DSN` está en el entorno (`src/lib/server/error-tracking.ts`).
  `withApiErrorHandling` (`src/lib/server/api-auth.ts`) marca los fallos de ruta
  no controlados con `api.route` y `http.response.status_code`. La integración
  `@sentry/astro` de `astro.config.ts` queda con `server: false`.

En local no se envía nada: ni desde el servidor de desarrollo, ni desde una compilación
abierta en `localhost` o `127.0.0.1` (E2E, `bun run local:up:prod`), ni desde un servidor
cuyo `BETTER_AUTH_URL` sea una de esas direcciones. Cualquier otra dirección cuenta como
producción, también la IP de Tailscale: una compilación local abierta desde otro
dispositivo por la IP del equipo sí envía los errores del navegador.

Contrato de privacidad: con `dataCollection.userInfo` desactivado y sin cuerpos
HTTP en ninguno de los dos SDK —y con la integración `Console` fuera del SDK
del servidor, así sus eventos tampoco llevan los argumentos de `console.*`—,
ningún evento lleva credenciales, cuerpos de petición ni datos financieros; los
eventos de servidor llevan solo nuestros tags (`api.route` y
`http.response.status_code`) y la excepción, cuyo mensaje nunca repite el cuerpo
de una respuesta de proveedor aunque su stack sí viaje.

## Testing (Vitest + Playwright)

```bash
bun run test            # unitarias, componentes e integración
bun run test:e2e:smoke  # recorridos críticos en el navegador
```

La estrategia de Vitest y sus comandos están en
[`TESTING_STANDARDS.md`](TESTING_STANDARDS.md). La configuración y el diagnóstico de los
flujos de navegador están en [`docs/playwright.md`](docs/playwright.md). El flujo de integraciones,
conciliación y cómo añadir un proveedor están en
[`docs/architecture/integrations.md`](docs/architecture/integrations.md); lo específico de Bitvavo,
en [`docs/architecture/bitvavo.md`](docs/architecture/bitvavo.md).

## Reportes web

Desde **Reportar**, o desde la hoja «Más» en móvil, se señala el bloque de la pantalla que falla o
que se mejoraría y se envía un error o una mejora, con un diagnóstico opcional. El formulario avisa
de que el texto y las capturas se publican en GitHub junto con una referencia opaca. El diagnóstico y las
aclaraciones se guardan en la app.

**Tus reportes** (`/reportes`) conserva el seguimiento del estado de GitHub y permite retirar un
diagnóstico. Las capturas caducan a los 30 días. El equipo de soporte consulta el caso por número
desde `/soporte/reportes`, con un permiso explícito y registro de acceso. Consulta el
[flujo y las operaciones de soporte](docs/context/tabs/reportes.md).

El workflow **Triage issue** evalúa cada issue nueva que no tenga ya un estado decidido, también los
reportes web: le pone tipo y estado, propone prioridad y deja un comentario con lo que falta. Vuelve a
evaluarla cuando alguien responde mientras está en `needs-triage` o `needs-info`. Solo se dispara con
issues y comentarios de quien mantiene el repositorio. No programa ni cierra nada. El diagnóstico y las
aclaraciones de un reporte viven en la app y el análisis no los ve; sus comentarios tampoco se enseñan en
«Mis reportes», así que una pregunta a quien reportó la tiene que trasladar quien mantiene el repositorio.

La skill `create-issue` se instala con `bunx skills` en `.agents/skills/create-issue/` (fijada en
`skills-lock.json`) y OpenCode la descubre desde ahí. Para adoptar cambios de la skill, actualízala
con `bunx skills`. La configuración restringida de `.github/opencode-issue-enricher.json` fija el
modelo, no concede shell y limita la lectura al checkout (`/*` deny, `{GITHUB_WORKSPACE}*` allow,
`..`, `~`, `.git`, `.env` y `.dev.vars` denegados); `grep`/`glob` rechazan `/*`, `~*` y `*..*`, y la
escritura solo permite `.scratch/enricher/`. El prompt fija `body.md`, `comment.md` y `labels.txt`.
El token de GitHub solo se expone a los pasos previo y posterior; el paso de OpenCode únicamente
recibe `OPENCODE_GO_API_KEY`. `issue.json` elimina los marcadores
`<!-- finance-tracker:reporter-comment user=... -->` y los logins de los comentarios. La tabla
ALLOW/DENY vive en `tests/unit/opencode-permissions.test.ts` y la publicación en
`.github/scripts/publish-web-report.mjs` con sus pruebas; el workflow se comprueba en
`tests/unit/enrich-workflow.test.ts`.

Riesgo residual: `OPENCODE_GO_API_KEY` está en el proceso de OpenCode; sin shell y sin lectura fuera
del checkout no hay una vía conocida para leerla. El `GH_TOKEN` solo existe en los pasos previo y
posterior, es efímero y tiene `issues:write` en este repositorio. El cuerpo original (incluido
`### Reportero`) se guarda fuera del workspace y solo lo usa el script de publicación; el agente no
lo ve. Si el agente escribe `body.md`, el script elimina cualquier `### Reportero` inyectado, añade
al final el bloque auténtico y completa los adjuntos, imágenes y contexto que falten, de modo que
`bun run reports:backfill` sigue leyendo el identificador correcto. El script escapa imágenes y HTML
en todo el texto, también en código; solo reinserta imágenes inline exactas del cuerpo original con
URL `user-attachments` o `assets` del repositorio, nunca referencias, y no reescribe los enlaces
normales (incluidos `localhost`, enlaces del reportero y `user-attachments`). Las menciones se
neutralizan en todo el texto, también en código: el coste es un U+200B invisible en identificadores
como `@types/node`, mientras correos y URLs con host válido se respetan. `<details>` y
`<https://...>` se muestran como texto. Los labels se limitan a la allowlist de triage, tipo,
prioridad (sin cambiar la que ya haya) y `ui-change`; `ready-for-agent` se mantiene porque es el resultado esperado del flujo, y el
estado/tipo anterior del mismo eje se sustituye. El código del repositorio y el contenido del
reporte se envían al proveedor al leerlos durante el análisis.

### Variables y secrets requeridos

En el runtime (en producción, el `.env` del servidor):

- `GITHUB_ISSUE_TOKEN` o `GITHUB_TOKEN`: token personal o de una GitHub App con acceso de escritura
  a issues.
- `GITHUB_OWNER`
- `GITHUB_REPO`
- `GITHUB_BOT_LOGIN` (opcional): login de la cuenta que publicó las aclaraciones históricas.
  Necesario con un token de GitHub App, porque `/user` no está disponible para ellas.

En GitHub → Settings → Secrets and variables → Actions:

- `OPENCODE_GO_API_KEY`: clave de OpenCode Go usada por el análisis con DeepSeek en Actions. El
  servidor ya no la usa; solo se configura como secret del workflow.
- El token para publicar lo proporciona GitHub con `issues: write`; no requiere otro secret.

El workflow tiene que estar en la rama por defecto para recibir `issues.opened`. Para reintentar un
fallo o evaluar una issue anterior, ejecuta **Triage issue** con `issue_number` desde Actions,
o `gh workflow run enrich-web-issue.yml --repo alberba/finance-tracker -f issue_number=123`. Con
`-f dry_run=true` solo enseña el resultado en el log.
Cada ejecución vuelve a analizar la issue con la skill; no hay un estado de «ya enriquecida» que
omita el análisis. La versión de OpenCode está fijada en el workflow.

### Labels en GitHub

La app crea cada issue con `source:web-report`, `needs-triage` y `bug` o `feature`. La lista completa
está en [`triage-labels.md`](docs/agents/triage-labels.md).
