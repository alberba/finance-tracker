# 06 · CI, GitHub y procesos de entrega

**Fecha:** 2026-11-17. **Alcance:** `origin/main` (lo que corre) y `epic/neon-de-garaje` (lo que se mezclará), workflows, Dependabot, PRs, issues, ramas y despliegue. Solo lectura. Evidencia: `gh run view --log-failed` y API de GitHub.

## Resumen

- El CI de PR es rápido (~2 min), pero **producción no tiene rollback automatizado ni versión de imagen**: se reconstruye `finance-tracker:selfhost` en el servidor y se recrea el contenedor.
- **`main` no está protegida**: sin rulesets, checks obligatorios, CODEOWNERS ni revisores en `production`. Un merge sin checks puede entrar y desplegar; el deploy manual no exige CI.
- **Dependabot está ciego a `astro` y `@astrojs/cloudflare`** por dos `patchedDependencies` que atan versiones exactas; el grupo `astro-vite-cloudflare` (#497) además mezcla versiones incompatibles.
- La épica va **94 commits por delante y 12 por detrás** de `main` (447 ficheros), con 21 PRs integradas y **sin PR épica→main**; #501 es una **regresión de `better-auth` 1.7.23**, no un flake.

## Estado real (17-nov-2026)

| Área | Dato observado |
|---|---|
| CI de PR | ~2 min; 5 rojos, 2 por #497 y #501 |
| Browser regression | 2 de 4 programadas en `main` rojas (26-oct, 2-nov); última verde: 211 s |
| Deploy | 15 desde el 29-oct OK; total 44 OK / 7 skipped / 0 fallos; tag `v2.0.0` |
| PRs | 7 abiertas; #494 verde 4 días y **0 reviews**; #497/#501 rojas |
| Issues | 27 abiertas; 4 en `needs-triage` + 1 en `status:triage`; 5 sin movimiento >21 días |
| Ramas | 108 locales / 69 remotas; 49 mergeadas; 34 sin upstream |
| Épica | `origin/main...origin/epic/neon-de-garaje`: 12 detrás / 94 delante; 447 ficheros; 21 PRs mergeadas en `epic`; **ninguna PR `epic`→`main`** |

#454 es una **issue** (`ready-for-human task`), no una PR: pide actualizar la épica, abrir la PR final y hacer un recorrido manual tras el despliegue. El pipeline de enriquecimiento sí funciona tras el rewrite (2 éxitos el 31-oct: #407 y #408), pero de 64 ejecuciones 47 son `skipped`.

## Hallazgos

### H1 · Despliegue sin rollback automatizado ni trazabilidad de versión — Alto · M · alta
`.github/workflows/deploy.yml:65` construye siempre `finance-tracker:selfhost`; `:67` hace `compose up -d --force-recreate` y `:69-76` solo espera el healthcheck de `/login`. `Dockerfile:40` aplica migraciones al arrancar, sin migraciones «down». El `compose.yaml` de producción vive solo en el servidor (`docs/operations/self-hosting.md:126`). Si migración o arranque fallan, el contenedor anterior ya se paró y no queda imagen etiquetada; el rollback es manual (restaurar backup). **Recomendación:** tag por SHA, backup previo del SQLite, migración explícita, retención de la imagen anterior, rollback documentado y smoke autenticado.

### H2 · `main` sin protección y despliegue manual que salta el CI — Alto · S · alta
`GET /branches/main/protection` da 404, `rulesets` está vacío y `production` no tiene `protection_rules` (`can_admins_bypass: true`). `deploy.yml:8` permite `workflow_dispatch` y `:27` solo exige `ref == main`, sin comprobar que ese SHA tenga CI verde; un merge sin checks puede entrar en `main` y desplegarse si el CI de push pasa. No hay CODEOWNERS ni plantillas. **Recomendación:** ruleset en `main` (PR + checks obligatorios + sin force-push), revisores en `production`, CODEOWNERS para `.github/` y verificación del CI del SHA en el dispatch.

### H3 · Cadena de suministro: tags mutables, todas las actions permitidas y push protection off — Alto · M · alta
Todas las actions van por tag (`checkout@v7`, `cache@v6`, `github-script@v8` y sobre todo `tailscale/github-action@v3` en `deploy.yml:39`, que recibe `TS_OAUTH_SECRET`). La API declara `allowed_actions: all` y `sha_pinning_required: false`; Dependabot solo actualiza `npm` (`dependabot.yml:3`). `enrich-web-issue.yml:59` instala `@opencode/cli` global sin integridad ni `--ignore-scripts`, la base `node:24.16.0-bookworm-slim` (`Dockerfile:1`) va por tag y `secret_scanning_push_protection` está desactivado. Mitigación: `allowBuilds` limita scripts a 5 paquetes (`pnpm-workspace.yaml:1-6`). **Recomendación:** pinchar por SHA (Tailscale primero), activar `sha_pinning_required`, añadir `github-actions` a Dependabot, instalar OpenCode con integridad y fijar la base por digest.

### H4 · Dependabot no puede actualizar `astro` ni `@astrojs/cloudflare` por los parches — Alto · M · alta
El run [44050595288](https://github.com/alberba/finance-tracker/actions/runs/44050595288) falla con `dependency_file_not_resolvable`: actualizar `astro` deja `http-cache-semantics@4.2.0` sin paquete al que aplicar el parche, y actualizar `@astrojs/cloudflare` deja huérfano el parche de `@cloudflare/vite-plugin@1.63.1` (`pnpm-workspace.yaml:42-47`). Por eso `astro` sigue en 7.3.5 mientras el resto del grupo sí sube. Además `auditConfig.ignoreGhsas` (`:49-53`) oculta `GHSA-ch52-4w7c-c8xp` a `pnpm audit` de forma global. **Recomendación:** actualizar/retirar los parches junto con el bump, poner fecha de caducidad y un test que verifique que el parche sigue aplicando; eliminar el `ignoreGhsas` global en cuanto el upstream publique el fix.

### H5 · #497: grupo de Dependabot que cruza una incompatibilidad real — Medio · S · alta
La PR #497 sube `@astrojs/vue` 7.1.2→7.1.6, que arrastra `@astrojs/vue-renderer@0.1.2`, pero deja `astro` en 7.3.5. El [build](https://github.com/alberba/finance-tracker/actions/runs/44051185851) falla con `Rolldown failed to resolve import "virtual:astro:app-entrypoint/@astrojs/vue"`; el smoke falla por lo mismo. El grupo (`dependabot.yml:24-39`) mezcla core, renderer, Vite, Wrangler y Sentry: un fallo tumba 9 updates sin señalar al culpable. El límite de 10 PRs (`:8`) se llena con 5 grupos + majors individuales; no hay `ignore` de majors y el catch-all va último (`:81-86`), sin solapamientos entre grupos. **Recomendación:** cerrar #497, separar `astro` + `@astrojs/*` de Vite/Wrangler/Sentry y validar `pnpm build` con el grupo completo.

### H6 · #501: regresión de `better-auth`, no flake — Medio · S · alta
El run [44051854376](https://github.com/alberba/finance-tracker/actions/runs/44051854376) deja 1834/1835 tests en verde; el único fallo es `tests/integration/auth/access.test.ts:275`: el alta con entrega de correo fallida devuelve 200 (`expected true to be false`). El test existe desde el 6-oct y llevaba verde con 1.7.18; la variable relevante de #501 es `better-auth` 1.7.18→1.7.23 (con `@better-auth/passkey`). **Recomendación:** no mezclar #501; reproducir el caso con 1.7.23, revisar los hooks de `sendVerificationEmail`/alta y fijar 1.7.18 hasta tener el fix.

### H7 · La épica llega tarde, atrasada y con un CI distinto al de `main` — Alto · L · media-alta
`origin/main...origin/epic/neon-de-garaje` da 12 detrás / 94 delante; 447 ficheros y 36.694 inserciones contra el merge-base. Hay 21 PRs mergeadas en `epic`, pero **ninguna PR `epic`→`main`**; #454 sigue abierta. El CI de la épica es el antiguo: `main` resuelve Playwright y cachea por versión (`origin/main:.github/actions/setup/action.yml:24-37`); la épica cachea por lock (`.github/actions/setup/action.yml:40`) y usa `playwright: container` con imagen 1.64.1 (`playwright.yml:104-109`), mientras `main` está en 1.65.0 con `playwright: true` (`origin/main:.github/workflows/playwright.yml:107`). Al mezclar, `browser-regression.yml` choca y, si sobreviven los workflows de la épica con el lock de main, los contenedores buscarán Chromium 1254 en una imagen con 1248. **Recomendación:** rebasar la épica, abrir PR draft, lanzar `browser-regression` sobre la rama y pasar por staging antes de #454.

### H8 · En push y dispatch, el CI no construye ni ejecuta E2E — Medio · S · alta
`playwright.yml:84-86` ejecuta `pnpm build` solo si el evento no es `push`; `:98-100` ejecuta smoke solo en `pull_request`. Un push directo (o un `workflow_dispatch`) pasa lint/tipos, Vitest y migraciones, pero no build ni E2E; si `reuse` acierta, ni eso. Luego `deploy.yml` se dispara y el único control es el `docker build` del servidor y `/login`. Además, `smoke` reconstruye lo que ya hizo `build` y `e2e-report` reinstala todo. **Recomendación:** build en el fallback de push, smoke en `workflow_dispatch`, y que el deploy consuma el artefacto del SHA construido.

### H9 · El «presupuesto de 6 minutos» no mide lo que dice ni bloquea — Medio · S · alta
`browser-regression.yml:115-130` (árbol de la épica) calcula `Date.now() - run_started_at` (incluye cola de runner), tiene `timeout-minutes: 1` y `needs` de todos los jobs: si uno falla, `budget` se salta (pasó en [42867015609](https://github.com/alberba/finance-tracker/actions/runs/42867015609)). Solo corre en la semanal, nunca en PR; la última verde midió 211 s; los 4 shards van holgados y los timeouts de 6-10 min también. **Recomendación:** medir por duración de jobs vía API, usar `if: always()` y hacerlo gate de PR; si no importa, retirarlo.

### H10 · Auditoría semanal que no bloquea y deduplica mal — Medio · S · alta
`audit.yml:27` marca el paso `continue-on-error: true`: el workflow queda verde aunque `pnpm audit:prod` falle y el único rastro es una issue (`:30-44`). Solo se abre si no hay ninguna abierta con ese título, así que una vulnerabilidad nueva no se refleja, y no se cierra al volver a verde. No hay auditoría en PR. **Recomendación:** auditar cuando cambie el lockfile, actualizar la issue existente, cerrarla al pasar y etiquetar severidad.

### H11 · Cobertura configurada pero nunca ejecutada — Medio-bajo · S · alta
`vitest.config.ts:27-32` define umbrales (29/29/28/26 %), pero CI ejecuta `pnpm test` (`playwright.yml:70`), no `test:coverage`, y no sube resumen. `CONTRIBUTING.md:57` lo reconoce («No calcula cobertura»). **Recomendación:** ejecutar cobertura en el job de unit, publicar `json-summary` y subir umbrales por tramos; o borrar la configuración.

### H12 · E2E solo en Chromium; el cross-browser existe pero no se ejecuta — Medio · M · media
`package.json:35` define `test:e2e:cross-browser` (Firefox/WebKit), pero ningún workflow lo invoca: todo corre en Chromium. En `main` el job `visual` (`origin/main:.github/workflows/browser-regression.yml:67-93`) mantiene capturas; la épica lo elimina (decisión de #419) y el merge debe decidirlo. **Recomendación:** añadir un smoke WebKit móvil y decidir si las capturas siguen como gate semanal o se retiran con reemplazo explícito.

### H13 · Backlog, labels y ramas: deuda de higiene — Medio · S · alta
27 issues abiertas, 4 en `needs-triage` (#480, #407, #389, #270), #350 en `status:triage` y 5 paradas >21 días; sin duplicados claros, pero #264 y #191 no tienen label de tipo. Conviven `bug`/`type:bug`, `enhancement`/`type:enhancement`/`feature` y labels muertos (`run-e2e`, `enrich:*`). 108 ramas locales, 49 mergeadas, 34 sin upstream y `delete_branch_on_merge: false`. Hay 2 alertas CodeQL altas abiertas desde el 29-oct ([#1](https://github.com/alberba/finance-tracker/security/code-scanning/1), [#2](https://github.com/alberba/finance-tracker/security/code-scanning/2)) y un secret `CLAUDE_CODE_OAUTH_TOKEN` sin referencias. **Recomendación:** triage único, labels por ejes, borrar ramas obsoletas, auto-delete, resolver CodeQL y retirar secret/labels muertos.

### H14 · OpenCode: diseño defensivo, pero instalación y ruido — Bajo · S · media
El workflow desactiva credenciales de checkout (`enrich-web-issue.yml:29-31`), quita `GH_TOKEN` antes de OpenCode (`:68`) y publica con allowlist/sanitización (`publish-web-report.mjs`). Pero instala el CLI global sin integridad (`:59`) y cada issue abierta lanza un run casi siempre `skipped` (47 de 64). **Recomendación:** instalación íntegra/`--ignore-scripts`, disparar también en `labeled` y testear los permisos del JSON.

**Sano:** el `reuse` valida el árbol Git exacto contra una PR verde (`reuse-pr-validation.mjs`), `failOnFlakyTests` está activo (`playwright.shared.ts:114-117`), el deploy no se cancela y no hay `pull_request_target`.

## Acciones concretas esta semana

1. **Hoy:** rebasar `epic/neon-de-garaje`, abrir PR draft y lanzar `browser-regression` sobre la rama; no dar #454 por completada sin build + smoke + regresión (2-3 h).
2. **Hoy:** cerrar #497 y dividir el grupo astro; dejar #501 sin mergear y reproducir la regresión de `better-auth` (1 h).
3. **Esta semana:** ruleset en `main`, revisores en `production`, CODEOWNERS y plantillas (1 h).
4. **Esta semana:** pinchar actions por SHA (empezando por Tailscale), activar `sha_pinning_required` y añadir `github-actions` a Dependabot (1-2 h).
5. **Esta semana:** deploy con tag por SHA, backup, retención, rollback documentado y smoke autenticado (medio día).
6. **Esta semana:** actualizar/retirar parches y `ignoreGhsas`; verificar que `astro` y `@astrojs/cloudflare` vuelven a actualizarse (medio día).
7. **Esta semana:** cobertura y `pnpm audit:prod` en CI; arreglar o retirar el presupuesto de 6 min; build/smoke en el fallback de push (2-3 h).
8. **Esta semana:** triage de 27 issues, limpieza de labels/ramas y cierre/asignación de las 2 alertas CodeQL (1-2 h).
