# 07 — Configuración, build y dependencias

Fecha: 2026-11-17. Alcance: `package.json`, `pnpm-workspace.yaml`, `tsconfig.json`, `eslint.config.ts`, `astro.config.ts`, `wrangler.toml`, Docker, compose, ignore/env y scripts de tooling. Método: lectura estática y consulta de metadatos npm; no se ejecutó `install`, `build`, `lint` ni tests. Los rangos de los padres se verificaron contra el registro npm.

## Resumen

- Cuatro **overrides globales** fuerzan versiones fuera del rango declarado por Vite, Astro o `vite-svg-loader`.
- `pnpm check` no cubre los 143 SFC Vue, y Node está desalineado: CI usa el último 24.x, Docker y `.node-version` usan 24.16.0, y `@types/node` es 26.
- El shim de auth de test queda activo por defecto en un servidor que escucha en todas las interfaces.

## Hallazgos

### 1. Overrides que rompen el semver de sus consumidores — alto · M · confianza alta

`pnpm-workspace.yaml:28-40` fija versiones globales que no satisfacen a sus padres:

- `picomatch: 2.3.2` (línea 28): Vite 8.3.5, Astro 7.3.5, `tinyglobby` y `@astrojs/internal-helpers` declaran `picomatch ^4.0.x`. Se fuerza un major inferior en todo el toolchain.
- `postcss: 8.5.26` (línea 29): Vite 8.3.5 declara `postcss ^8.5.30`; queda por debajo del mínimo.
- `yaml: 2.8.3` (línea 34): `@astrojs/internal-helpers@0.13.0` declara `yaml ^2.9.1`.
- `svgo: 4.1.0` (línea 40): `vite-svg-loader@5.1.3` declara `svgo ^3.3.5`; svgo 4 además es ESM-only.

Impacto: el build puede funcionar por tolerancia de API, pero una actualización de Vite/Astro puede romper sin que el lockfile lo explique. Recomendación: selectores de major (`picomatch@2`, `postcss@8`, `yaml@2`, `svgo@3`) o retirarlos y dejar que pnpm mantenga dos versiones; añadir a CI una comprobación de rangos. `esbuild@0.18.20` (línea 35) ya no existe en el lock y `rollup` (línea 30) solo lo consume `@sentry/bundler-plugins` (`>=3.2`): ambos sobran.

### 2. `pnpm check` no typechequea los SFC Vue — alto · M · confianza media-alta

`package.json:19` define `check` como `astro check`. No hay `vue-tsc` en devDependencies (`package.json:53-87`) y `@astrojs/check` no incorpora el servicio de lenguaje Vue. Los 143 `.vue` (incluido `src/neon/`) quedan fuera del typecheck; ESLint tampoco es type-aware. CI puede estar verde con errores de tipo en plantillas y `script setup`.

Recomendación: añadir `vue-tsc --noEmit` al script `check`, incluyendo `src/neon` y `src/components`.

### 3. El shim de auth de test queda expuesto en la red local — alto (solo dev) · S · confianza media

`astro.config.ts:52-54` pone `host: true` (escucha en 0.0.0.0). `.dev.vars.example:18` activa `TEST_AUTH_ENABLED=true` y `scripts/setup-worktree.sh:27` lo añade siempre. `src/middleware.ts:61` acepta `X-Test-User-Email` si `isLocalTestRequest`; esa función solo mira el hostname de `new URL(request.url)` (`src/lib/server/request-security.ts:49-50`), derivado de la cabecera `Host`. Un cliente de la LAN puede enviar `Host: localhost` y suplantar cualquier email.

Impacto: acceso a datos financieros en una laptop de desarrollo en red compartida; producción no se ve afectada. Recomendación: escuchar en `127.0.0.1`, validar la dirección remota real y no activar el shim por defecto. Además `.dev.vars` está en 0644 (`.env.selfhost` en 0600) y `setup-worktree.sh:13-20` copia sin `chmod`.

### 4. Node desalineado y tipos de Node 26 — alto/medio · S · confianza alta

`.node-version:1` y `Dockerfile:1,29` fijan `24.16.0`; `.github/actions/setup/action.yml:20` usa `node-version: 24`, que resuelve el último 24.x (24.22.x); `package.json:60` instala `@types/node ^26.6.6`. CI y producción corren parches distintos, y los tipos permiten APIs que Node 24 no tiene.

Recomendación: elegir 24 o 26 y aplicarlo en los tres sitios; `node-version-file: .node-version` en CI, `engines.node` en `package.json` y `@types/node` de la misma major.

### 5. El build de producción no genera sourcemaps ni release de Sentry — medio · S · confianza alta

`astro.config.ts:119-121` desactiva sourcemaps y release cuando falta `SENTRY_AUTH_TOKEN`; `Dockerfile:27` ejecuta `pnpm build` sin pasarlo. El servidor Node inicializa Sentry (`src/lib/server/error-tracking.ts:51`), pero los stack traces llegarán minificados y sin release.

Recomendación: pasar el token como secreto de BuildKit solo en el build de producción, o documentar que se renuncia a sourcemaps.

### 6. Cobertura configurada pero no aplicada ni representativa — medio · M · confianza alta

`vitest.config.ts:12` tiene `enabled: false`; los umbrales (`:27-32`) son 29/29/28/26; el `include` (`:13-20`) excluye `src/neon`, `src/db`, `src/pages` y `src/scripts`. CI nunca ejecuta `test:coverage` (`package.json:31` es manual). El 29 % no mide el código nuevo ni el acceso a datos.

Recomendación: job de cobertura en CI, incluir `src/neon` y `src/db`, y subir umbrales por tramos.

### 7. Clasificación de dependencias: build/test en producción — medio · S · confianza alta

- `prettier-plugin-tailwindcss` está en `dependencies` (`package.json:107`) pero solo lo usa `.prettierrc:2`; `tailwindcss` y `@tailwindcss/vite` (`:97,109`) son de build.
- `jose` (`:104`) solo se importa en tests (`tests/integration/auth/oauth.test.ts:2`, `tests/e2e/authentication/server.mjs:1`); better-auth ya lo trae en producción.
- `eslint-plugin-prettier` (`:71`) no se importa en `eslint.config.ts`; dependencia muerta.
- `chart.js` (`:100`) solo lo usa el árbol viejo (`src/scripts/charts.ts:8`, importado desde `src/components/`); desaparece con #453.

Recomendación: mover a devDependencies, borrar `eslint-plugin-prettier` y retirar chart.js con el diseño viejo.

### 8. ESLint sin reglas type-aware y Prettier no aplicado — medio · M · confianza alta

`eslint.config.ts:22` usa `tseslint.configs.recommended`, sin `projectService`/`project`: no hay `no-floating-promises` ni `no-misused-promises`, relevantes con Effect y código async. `prettierConfig` (`:121`) solo desactiva reglas; no hay `format:check` y `eslint-plugin-prettier` no está conectado. El formato no se verifica en CI.

Recomendación: `recommendedTypeChecked` para `src/` y `scripts/`, y `prettier --check` en `gate`/CI.

### 9. Parches y excepción de auditoría frágiles — medio · M · confianza alta

`pnpm-workspace.yaml:42-47` fija parches por versión exacta: `@cloudflare/vite-plugin@1.63.1` (transitiva del adapter) y `http-cache-semantics@4.2.0` (de Astro). Si Astro/Cloudflare actualizan esas versiones, pnpm deja de aplicar el parche; el `ignoreGhsas` de `:49-53` sigue silenciando `GHSA-ch52-4w7c-c8xp` y la vulnerabilidad puede volver sin ruido. Con el plugin de Vite reaparecen además los “fetch failed” intermitentes del dev server.

Recomendación: test que verifique el comportamiento parcheado, comprobar en CI que el `patch_hash` sigue existiendo y retirar el `ignoreGhsas` solo con la corrección upstream.

### 10. Dependabot cubre solo npm; Actions, Docker y Playwright se desincronizan — medio · M · confianza alta

`.github/dependabot.yml:2-5` solo declara npm. Las workflows usan Actions por tag (`actions/checkout@v7`), no por SHA, y no hay actualizaciones de `github-actions` ni de la imagen Docker. `browser-regression.yml:39` y `playwright.yml:104` fijan `playwright:v1.64.1-noble`, mientras `@playwright/test` es `^1.64.1` (`package.json:58`): el próximo bump deja la imagen atrás. La base `node:24.16.0` tampoco se actualiza.

Recomendación: añadir ecosistemas `github-actions` y `docker`, fijar Actions por SHA y derivar o fijar la etiqueta de Playwright (como hace `scripts/run-browser-linux.mjs:7`).

### 11. `supportedArchitectures` con justificación que no se sostiene — bajo/medio · S · confianza media

`pnpm-workspace.yaml:7-18` añade linux/x64/glibc a todas las instalaciones, incluso en macOS. El comentario dice que es para la imagen Linux de Playwright, pero `scripts/run-browser-linux.mjs:66-71` indica que solo Chromium corre en el contenedor: la app, los tests y SQLite nativo se quedan en el host. No hay evidencia de que se necesiten binarios linux en `node_modules`.

Impacto: descargas y disco extra en cada `pnpm install`, con riesgo de binarios nativos equivocados. Recomendación: retirar las entradas linux/x64 o justificarlas con un caso real.

### 12. `cf:types` genera un fichero que nadie usa — bajo · S · confianza alta

`package.json:8` expone `wrangler types`, pero `worker-configuration.d.ts` está en `.gitignore:12` y en `tsconfig.json:16`; no hay referencias a `Cloudflare.Env`. Los bindings se tipan a mano en `src/lib/server/cloudflare-env.ts:1-40`, duplicando `wrangler.toml:17-30`; riesgo de drift.

Recomendación: eliminar el script o generar el fichero, incluirlo en tsconfig y usar `Cloudflare.Env`; si se mantiene manual, test que compare claves con `RuntimeEnv`.

### 13. Docker: base sin digest, sin healthcheck de imagen y contexto ancho — bajo · S · confianza alta

`Dockerfile:1,29` usa tags mutables y no define `HEALTHCHECK` (solo `compose.yaml:12-23`), así que un `docker run` sin compose no tiene health. `.dockerignore:1-13` no excluye `.claude`, `.agents`, `.codex`, `tests`, `docs`, `reports` ni `odd`, lo que engorda el contexto.

Recomendación: fijar digest, añadir `HEALTHCHECK` o documentar que solo se usa con compose, y ampliar `.dockerignore`.

### 14. Tooling local: robusto en CI, con aristas — bajo · S/M · confianza media

`check-installed-dependencies.mjs:5-11` compara los lockfiles byte a byte; con otra versión de pnpm puede dar un falso negativo. `test-all.mjs:65` fija el presupuesto en 360 s y `:56-57` lanza las fases de navegador en paralelo, lo que añade contención local (CI usa shards). `e2e-server.mjs:15-23` hace `JSON.parse` de cada valor de `.dev.vars`: solo funciona con el fichero entrecomillado que genera `playwright.shared.ts:63`; apuntar `CLOUDFLARE_CONFIG_PATH` a un `.dev.vars` normal rompe.

Recomendación: parser de env tolerante, presupuesto configurable y modo secuencial opcional. No es urgente porque CI no usa estos caminos.

### 15. Higiene: secretos con permisos laxos y artefactos huérfanos — bajo · S · confianza alta

`.dev.vars` está en 0644 frente a `.env.selfhost` en 0600; `setup-worktree.sh:13-20` no corrige el modo. Hay 9 `.DS_Store` (ignorados), `dist/` obsoleto con `dist/server/.dev.vars` dentro, y `tests/e2e/layout-visual.spec.ts-snapshots/` (1,4 MB) sin spec: las pruebas visuales se retiraron en #420. `reports/` no está ignorado; `odd/` solo se ignora por `.git/info/exclude:19` (local, no compartido) y `.bunshin` no se ignora. `.claude/worktrees` se ignora en ESLint (`eslint.config.ts:49`) pero no en `tsconfig.json:7-17` ni en el watcher de Vite (`astro.config.ts:77-92`).

Recomendación: `chmod 600 .dev.vars`, borrar snapshots y `dist`, añadir `reports/`, `.bunshin/`, `odd/` y `.claude/worktrees/` a `.gitignore`, y excluir `.claude/worktrees` en tsconfig y Vite.

## Áreas sanas

No hay secretos versionados: `wrangler.toml:17-30` solo contiene IDs públicos, `RESEND_FROM` y el DSN; `.dev.vars` y `.env.selfhost` están ignorados y este último en 0600. El Dockerfile usa usuario no root, lockfile congelado y prune de producción; compose tiene healthcheck real contra `/login`; el `tsconfig` parte de `strict`; ESLint aplica la frontera de diseño (ADR 0010) y lint de CSS; los parches están documentados; `audit.yml` y `setup-worktree.sh` son razonablemente defensivos. Todos los scripts de `package.json` apuntan a ficheros existentes; no hay duplicados ni lockfiles alternativos. `wrangler.toml:7` mantiene una `compatibility_date` de febrero de 2026: conviene revisarla con la próxima actualización de Astro/Cloudflare.
