# Contribuir

Cómo se trabaja en este repo: entorno, ramas, commits, PRs y qué tiene que pasar en verde antes de
mezclar. Las reglas sobre **cómo se escribe el código** están aparte, en
[`CODING_STANDARDS.md`](./CODING_STANDARDS.md).

## Entorno

Node según `.node-version`, bun como gestor de paquetes (el runtime sigue siendo Node).

```bash
bun install
bun run setup:worktree
bun run dev
```

`bun run setup:worktree` crea `.dev.vars` (con el `BETTER_AUTH_URL` del worktree) y aplica las migraciones a la SQLite local; cómo entrar en local
con identidad local de pruebas está en el [README](./README.md#ejecutar-en-local-astro). Para Playwright,
una sola vez: `bun run test:e2e:install`.

Con varios worktrees a la vez, usa `bun run dev:worktree` en lugar de `bun run dev`: elige un puerto propio
del worktree (4321 en el checkout principal) y ajusta `BETTER_AUTH_URL` en `.dev.vars` para que el
login de Better Auth coincida con él. Se para con `bunx astro dev stop`.
Para entrar con tu cuenta y tus datos (export JSON): `bun run dev:account <correo> [export.json]`,
detallado en [desarrollo local](docs/operations/dev-local.md).

Sesiones y proveedores de login: [autenticación](docs/operations/authentication.md).
Node/SQLite, Docker y arranque o archivado de worktrees en Orca:
[self-hosting](docs/operations/self-hosting.md).

## Dependencias

Los scripts se lanzan con `bun run <script>`, nunca `bun test` (es el runner de Bun, no el script
`test`), y los binarios con `bunx`. `bunfig.toml` usa el linker aislado: un paquete solo importa lo
que declara.

- `overrides` en `package.json` fija dependencias transitivas que los grupos de Dependabot no
  revisan. Quita una entrada solo cuando el rango del padre ya resuelva una versión corregida
  (compruébalo con `bun pm why <paquete>` y `bun run audit:prod` sin el pin).
- `patchedDependencies` parchea `http-cache-semantics`. `audit:prod` ignora el aviso que corrige
  el parche (GHSA-ch52-4w7c-c8xp); retira la excepción y el parche cuando haya versión corregida.
- `trustedDependencies` es la lista cerrada de paquetes que pueden ejecutar scripts de
  instalación; un paquete nuevo que los necesite se añade a mano.

## Dónde viven las issues

En [GitHub Issues](https://github.com/alberba/finance-tracker/issues). El vocabulario de triaje
(`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`) está descrito en
`docs/agents/triage-labels.md`, y el flujo con `gh` en `docs/agents/issue-tracker.md`.

## Ramas y commits

- Se sale de `main` con una rama por trabajo. No se commitea directo a `main`.
- Mensajes en formato **Conventional Commits**: `feat:`, `fix:`, `chore:`, `ci:`, `docs:`,
  `refactor:`, `test:`. Si el trabajo cierra una issue, referénciala (`Closes #123`).
- Un commit hace una cosa. Si el mensaje necesita una "y", probablemente son dos commits.

## Antes de abrir el PR

Si el cambio solo modifica texto documental, revisa los enlaces y las instrucciones, comprueba
el formato de los Markdown tocados y ejecuta `git diff --check`. Esa revisión basta para abrir
la PR; los cambios de código, configuración o contenido ejecutable requieren las comprobaciones
siguientes, aunque estén dentro de `docs/`.

Para esos cambios, ejecuta el gate de calidad y smoke en secuencia:

```bash
bun run gate                   # dependencias, docs, lint, tipos y Vitest, en ese orden
bun run test:e2e:smoke          # recorridos críticos
```

El CI de cada PR es un job, **Checks**. Pasa lint, tipos (`astro check` + `vue-tsc`) y los tests de
Vitest que el cambio puede romper (`scripts/test-affected.mjs`: los que lo importan, más los que leen
ficheros; si cambia el lockfile, la configuración o una migración, todos). A la vez compila la app de
producción, aplica las migraciones sobre una SQLite nueva y comprueba los recorridos `@smoke` de la app,
de autenticación y de sync; si esa misma app ya pasó en la PR, no los repite. Una PR que solo cambia
ficheros `.md` ejecuta `check:docs` y los tests de enlaces y rutas de la documentación; al mezclarla, el
push a `main` pasa los checks de respaldo.
Al empujar a `main`, un job breve busca el CI verde de la PR que produjo el merge y compara
el árbol Git del push con el árbol que realmente se probó. Si coinciden, reutiliza la validación
y solo pasa Vitest completo, porque la PR ejecutó una selección. Si difieren, es un push directo o no se puede verificar la evidencia, ejecuta
lint/tipos y Vitest completo. El build de CI solo corre en PR:
el despliegue construye la imagen Docker del commit mezclado. La evidencia caduca a los siete días;
su ausencia siempre activa los checks de respaldo.
La suite completa (Vitest, auth, funcional y sync) se ejecuta con `bun run test:all`.
**Browser regression** comprueba las mismas capas en CI, sin selección ni caché:
se ejecuta los lunes a las 05:00 UTC o a mano sobre la rama elegida. No bloquea entregas ni dispara
despliegues. Para una PR de riesgo, ejecútala manualmente antes de mezclar.

Antes de escribir, modificar o borrar un test, lee [TESTING_STANDARDS.md](./TESTING_STANDARDS.md):
allí viven el criterio de entrada, el rojo antes de verde, la poda y las reglas de E2E. Dónde van
los tests: `tests/unit` (lógica pura), `tests/component` (un `<Nombre>.test.ts` por componente Vue),
`tests/integration/server` (stores y repositorios contra SQLite) y `tests/e2e` (`<área>.spec.ts` con
Page Objects en `tests/e2e/pages`). Lista el directorio antes de abrir un fichero por nombre.

## Pull requests

- La base es la rama de la que saliste: si sale de una épica (`epic/*`) o de otra rama sin mezclar,
  la PR va contra esa rama, no contra `main`. `bun run pr:base` la calcula.
- Describe **qué** cambia y **por qué**; el diff ya cuenta el cómo.
- Enlaza la issue de origen. Un PR sin issue detrás debería explicar en su cuerpo qué lo motivó.
- Un cambio funcional de frontend llega con cobertura E2E nueva o actualizada.
- Las migraciones de base de datos no se editan una vez mezcladas: se añade una nueva.

## Agentes

Este repo está configurado para las skills de ingeniería descritas en [`AGENTS.md`](./AGENTS.md),
con los ajustes por repo en `docs/agents/`. Un cambio hecho por un agente pasa exactamente por el
mismo listón que uno hecho a mano: mismos estándares, mismos gates, misma revisión.
