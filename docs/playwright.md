# Playwright

Las reglas de test y E2E están en [TESTING_STANDARDS.md](../TESTING_STANDARDS.md);
este documento es el runbook de la suite de navegador. Si hay contradicción, manda el estándar.

La suite de navegador se divide en recorridos funcionales, smoke, escenarios especializados
de sync y la suite aislada de Bitvavo. Todo cliente autenticado usa sync. Todas ejecutan el build
Node + SQLite de producción sobre una base temporal; autenticación añade proveedores simulados.
`playwright.shared.ts` configura funcional, sync y Bitvavo. Todas conservan usuarios aislados y
las APIs reales de inicialización/importación.

## Comandos

```bash
bun run test:all               # Vitest + funcional + sync + auth; máximo 360 s
bun run test:e2e:install       # instala Chromium una vez
bun run test:e2e:smoke         # recorridos críticos etiquetados @smoke
bun run test:e2e               # funcional, con 2 navegadores; --workers=4 si la máquina está libre
bun run test:e2e:final         # funcional, sin parar al primer fallo; resume los que hay
bun run test:e2e:shuffle       # funcional, en orden aleatorio; imprime la semilla
bun run test:e2e:install:all   # instala también Firefox y WebKit
bun run test:e2e:cross-browser # smoke opcional en Firefox y WebKit
bun run test:e2e:webmcp       # herramientas de la app, en Chromium experimental
bun run test:e2e:shard 1/4    # shard funcional equilibrado por tiempos históricos
bun run test:e2e:sync       # offline, multiusuario y comandos de sync
bun run test:e2e:headed        # navegador visible sobre el build Node
bun run test:e2e:ui            # interfaz interactiva de Playwright
```

`test:all` ejecuta Vitest y después los navegadores con el Chromium local. Nunca hay más de dos a la
vez: la funcional abre dos y después van sync y auth, con uno cada una.

Para investigar un fallo que solo sale en CI, `bun run test:all --linux` mueve Chromium a la imagen
Linux oficial de Playwright, con la versión instalada de `@playwright/test`; el runner, los
servidores y SQLite siguen en el host. En un Mac tarda más del doble (492 s frente a 208 s los
navegadores) y la máquina virtual ocupa 3,5 GB: no es para el uso diario. Requiere Docker arrancado
y la imagen:

`docker pull mcr.microsoft.com/playwright:v$(node -p 'require("@playwright/test/package.json").version')-noble`

En CI cada job de navegador descarga el Chromium sin ventana de la versión de `@playwright/test` del
lockfile; las librerías del sistema ya están en la imagen del runner.

El comando devuelve error si hay fallos o supera 360 segundos. Guarda el resultado, los tiempos
por fase, las fases fallidas y la carga media de la máquina (al empezar y al acabar) en
`.scratch/test-suite/last-run.json`; con `--linux`, los de navegador están en `browser-run.json`.
También conserva un JSON fechado por invocación para demostrar ejecuciones consecutivas y, junto a
él, la salida completa de cada fase (`<fecha>-<fase>.log`): un fallo se diagnostica desde ahí.
No incluye lint/typecheck: para el gate de contribución sigue aplicando `bun run gate`.
Los comandos acotados sirven para iterar.

Tras un fallo, `bun run test:e2e <specs> --last-failed` repite solo los tests que fallaron; la pasada
completa del spec va una vez, al final, porque en local el primer fallo deja los demás sin ejecutar.

Para probar una URL ya arrancada:

```bash
PLAYWRIGHT_BASE_URL=http://127.0.0.1:<puerto> bun run test:e2e:smoke
```

Para buscar dependencias accidentales entre escenarios, usa `bun run test:e2e:shuffle`. Repite el
orden pasando la semilla que imprime Playwright: `bun run test:e2e:shuffle 271828182`. También puedes
acotar la comprobación a smoke: `bun run test:e2e:smoke --shuffle 271828182`.

Firefox y WebKit están configurados con `default: false`: las ejecuciones habituales conservan
Chromium y Pixel 5. Tras instalar los navegadores con `bun run test:e2e:install:all`, selecciona uno
con `bun run test:e2e --project=firefox` o `bun run test:e2e --project=webkit`. Los proyectos opcionales
comparten los escenarios de desktop.
`bun run test:e2e --project='*'` incluye todos los proyectos.

Los navegadores piden movimiento reducido: cada clic esperaba a que acabara la animación. La regresión
semanal corre con las animaciones; para un fallo que dependa de ellas, `E2E_MOTION=full`.

## Diagnóstico

Las reglas de aislamiento, esperas, `@smoke` y reintentos están en
[TESTING_STANDARDS › E2E](../TESTING_STANDARDS.md#e2e). Para diagnosticar un fallo:

- Abre `playwright-report/index.html`. En local no se graban trazas (cuestan un tercio de la CPU):
  repite el spec que falla con `--trace on` y ábrela con
  `bunx playwright show-trace test-results-<puerto>/<test>/trace.zip`.
- El vídeo se graba en el primer reintento. En local no hay reintentos: añade `--retries=1` para
  grabar el de un fallo.
- En CI, el artifact `playwright-report` combina los blob reports cuando falla funcional o sync.

## CI

El reparto de jobs está en `.github/workflows/` (`playwright.yml` para PR y push,
`browser-regression.yml` para la regresión completa). Lo que no se ve en los YAML:

- En la PR, los navegadores solo ejecutan smoke. **Browser regression** (lunes 05:00 UTC y
  `workflow_dispatch`) ejecuta todo lo demás y no bloquea el despliegue: para cambios de riesgo,
  lánzalo sobre la rama de la PR antes de mezclar.
- El build de CI nunca corre en push: el despliegue ya construye la imagen Docker del commit
  mezclado. El despliegue espera el CI verde del push, que pasa Vitest completo sin repetir navegadores.
- Los jobs instalan el Chromium que corresponde a `@playwright/test` del lockfile: un bump del
  paquete trae su navegador solo. Las fuentes se sirven desde `public/fonts`, así que el render no
  depende de las del sistema.
- Autenticación corre con un solo worker: sus pruebas reescriben `auth_policy`, una fila global
  que comparten todos los usuarios.
- Antes de abrir la PR, aplica la [validación según el cambio](../CONTRIBUTING.md#antes-de-abrir-el-pr).

Los cuatro shards funcionales se asignan por duración con `tests/e2e/functional-durations.json`
(milisegundos totales y número de casos por spec). Un spec nuevo no necesita registrarse: se
estima con la media por caso. Para recalibrar, combina los blob reports de un run de CI con
`bunx playwright merge-reports --reporter json <directorio>` y actualiza los totales por spec.

## Mantener el presupuesto

Antes de añadir escenarios, aplica los [criterios E2E de los estándares](../TESTING_STANDARDS.md#e2e).
El coste dominante es repetir preparación y arranque, sobre todo las importaciones con muchas
consultas.

Los 360 s son de reloj: ejecuta la medición local con la máquina libre (otra sesión corriendo
Vitest basta para romperla) y comprueba la carga que anota el informe. Si local y CI discrepan,
manda CI, cuyo runner no comparte CPU. Si se excede el presupuesto, revisa primero los arranques
repetidos, la capa de prueba y el aislamiento antes de modificar concurrencia.

## Worktrees

- Antes de probar un worktree nuevo o después de cambiar de rama/lockfile, ejecuta
  `bun run setup:worktree`: sincroniza dependencias con `--frozen-lockfile`, prepara `.dev.vars`
  y aplica migraciones. El setup también sincroniza un `node_modules` que ya exista.
  El servidor de los E2E no lee `.dev.vars` (solo `COINGECKO_API_KEY`): activa él mismo
  `TEST_AUTH_ENABLED` y genera sus secretos. Las identidades de prueba no tienen privilegios especiales de propietario.
- `bun run test:e2e` arranca su propio servidor (`reuseExistingServer: false`) en un puerto derivado
  de la ruta del worktree. En CI usa 4321 (4322 para sync). Para un servidor ya arrancado,
  pásalo con `PLAYWRIGHT_BASE_URL`.
- Las compilaciones y las cachés Vite de los tests viven en `.scratch/playwright/`, separadas de
  `dist/` y del dev server del usuario. Se compila una vez por estado del código y la comparten
  funcional, sync, bitvavo y auth: repetir un spec sin tocar la app no vuelve a compilar. Para forzarlo,
  borra `.scratch/playwright/`. Llevan la compresión rápida de `server/precompress.mjs`, no la de
  producción: para medir pesos, usa `bun run build`. Las que llevan un día sin usarse se borran solas. Las bases de datos son temporales por invocación y se borran al salir.
  SQLite usa tmpfs en Linux para evitar fsync por fila al preparar datos; los contenedores reservan 1 GiB
  de memoria compartida. `PLAYWRIGHT_STORAGE_DIR` permite elegir otro directorio temporal.
- Auth arranca esa misma compilación con `--import tests/e2e/authentication/provider-network.mjs`, que
  desvía Google y GitHub al proveedor simulado. No pares el `bun run dev` del usuario.

Para saber si un fallo ya existía, lanza el spec en un worktree de `main`; `git stash` usa una
pila compartida entre worktrees y no se toca:

```bash
git worktree add ../baseline main && cd ../baseline && bun run setup:worktree
bun run test:e2e tests/e2e/<spec>.spec.ts
```

Playwright comprueba que `node_modules/.installed-bun.lock` (copia de `bun.lock` que graba el `postinstall`) coincide con el lockfile del repositorio
antes de lanzar tests. `bun run check:deps` permite comprobarlo sin abrir un navegador; si falla,
ejecuta `bun install --frozen-lockfile`.

## WebMCP

La app registra tres herramientas de consulta mediante `document.modelContext` después de cargar
la sesión o el demo. Leen la proyección actual del cliente, incluidos los cambios locales pendientes
de sincronizar. No modifican datos ni cambian filtros de la interfaz:

- `get_budget`: presupuesto del año configurado, con los mismos cálculos que la interfaz.
- `get_month_totals`: ingresos, gastos, inversión y neto de un año y mes contable.
- `search_movements`: búsqueda por descripción o categoría, con filtros opcionales de año contable,
  mes y tipo; paginación mediante `offset` y `limit` (25 por defecto, máximo 100).

Los parámetros y los resultados usan meses de 1 a 12 (enero = 1), también en las celdas de
`get_budget` (ADR 0008). Las monedas no se convierten; la búsqueda devuelve la moneda de cada
movimiento y los totales siguen el comportamiento del registro.

El navegador debe tener abierta la app con una sesión autenticada o el demo y soporte WebMCP
experimental. Sin esa API, la app funciona igual y omite el registro de herramientas. Al cerrar
sesión, la navegación al login elimina las herramientas del documento anterior.

Con el CLI incluido en Playwright, abre la app y luego consulta sus herramientas:

```bash
bunx playwright cli open 'http://127.0.0.1:4321/dashboard?demo=1'
bunx playwright cli webmcp-list
bunx playwright cli webmcp-call search_movements --params '{"query":"comida","limit":10}'
bunx playwright cli webmcp-call get_month_totals --params '{"year":2026,"month":1}'
bunx playwright cli webmcp-call get_budget
```

Usa el puerto real de tu dev server. El MCP y CLI de Playwright habilitan WebMCP por defecto.
La spec `webmcp.spec.ts` activa `--enable-features=WebMCP` en Chromium y comprueba consultas,
cambios desde la UI y cierre de sesión con la API real de Playwright. La referencia es la
[documentación oficial de WebMCP de Playwright](https://playwright.dev/docs/api/class-webmcp).
