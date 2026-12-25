# Desarrollo local

Lo que se usa a diario sin Docker: preparar el worktree, arrancar Astro, entrar, mirar los datos y
capturar la app. Docker, SQLite de producción y Oracle están en [self-hosting](self-hosting.md).

## Preparar y arrancar

```sh
bun run setup:worktree   # una vez por worktree: .dev.vars (con su BETTER_AUTH_URL), dependencias y SQLite local
bun run dev:worktree     # Astro con hot reload en el puerto del worktree
bun run dev:status       # worktree, rama, servidor de este worktree, cuentas locales (solo lee)
bunx astro dev stop      # para el servidor de este worktree
```

`dev:worktree` usa 4321 en el checkout principal y un puerto propio en cada worktree, y ajusta
`BETTER_AUTH_URL` en `.dev.vars` a ese puerto (o al de la variable `PORT`, que usa la vista previa
de `.claude/launch.json`). Un servidor en el puerto de otro worktree usa otra SQLite: tu contraseña no
vale allí, y `dev:status` lo distingue.

Lanzado por un agente, `dev:worktree` vuelve en cuanto el servidor está listo y lo deja en segundo
plano (Astro lo detecta). En T3 Code ese servidor muere al acabar el turno del agente.

En una sesión de Claude Code, el hook `SessionStart` de `.claude/settings.json` ejecuta
`setup:worktree` solo si al worktree le faltan dependencias, `.dev.vars` o la SQLite local, reinstala si
`bun.lock` cambió (salida en `.data/agent-setup.log`) e imprime `dev:status`.

## Entrar con tu cuenta y tus datos

`/demo` enseña la app con datos ficticios, sin login. Para tus datos, exporta un JSON desde Datos →
Exportar (por ejemplo, el de producción) y:

```sh
bun run dev:account tu@correo.example ~/Downloads/finance-tracker-AAAA-MM-DD.json
```

Crea la cuenta (o le pone contraseña nueva si ya existe) en la SQLite local, guarda la contraseña en
`.data/dev-account-password` e importa el JSON sustituyendo los datos de esa cuenta; sin JSON solo
deja la cuenta. Necesita el servidor en marcha para importar, y si el login falla dice por qué (401:
el servidor de ese puerto es de otro worktree; 403: `BETTER_AUTH_URL` no es la del puerto). Las
credenciales de integraciones no viajan en el export, y los instrumentos propios cuyo instrumento de
mercado no exista en la SQLite local se omiten. Producción no se toca.

## Mirar la app y los datos

- `bun run shot <ruta…>` captura páginas de este worktree a 1512 y 390 px en `.scratch/shots/`, con
  los datos de la demo o, con `--account <correo>`, con la cuenta de `dev:account`; en tema oscuro y
  sin la animación de entrada (`--help` para tema, anchos, alto y página completa). `--empty` entra con
  un usuario nuevo sin datos y `--click "<nombre>"`, repetible, pulsa un control antes de capturar (una
  hoja, un diálogo), también si el nombre accesible lleva un contador («Conexiones 2»). Si no hay
  servidor, sirve la compilación del código actual, la misma que usan los E2E, y la para al acabar: la
  primera captura tras un cambio compila y las siguientes la reutilizan. Pide todas las rutas en una
  sola llamada. Para interacciones, `--step` repetible (`click:<nombre>`,
  `drag:x1,y1>x2,y2` o `wait:<ms>`) y `--video captures/x.webm` graba un WebM con el puntero visible.
- `bun run db:query "<sql>"` consulta en solo lectura la SQLite local de este worktree (sin SQL, lista
  las tablas).

## Evidencia visual antes y después

Un cambio de interacción (abrir una hoja, arrastrar, cerrar) se evidencia con un vídeo por estado.
El después sale de este worktree; `--video` exige una ruta y un `--width`, usa 1440×900 en escritorio
y 390×844 si cambia la maquetación:

```sh
bun run shot /configuracion --width 1440 --height 900 \
  --step "click:Conexiones" --step "click:Bitvavo" --step "drag:1210,150>260,300" \
  --video captures/bitvavo-despues.webm
```

El antes sale de la rama base con los mismos datos, viewport y pasos. Crea un worktree temporal y
usa `--base` con la URL de su servidor:

```sh
git worktree add ../finance-antes origin/main
(cd ../finance-antes && bun run setup:worktree)
# arranca allí su servidor (bun run dev:worktree) y mira su URL con bun run dev:status
bun run shot /configuracion --width 1440 --height 900 \
  --step "click:Conexiones" --step "click:Bitvavo" --step "drag:1210,150>260,300" \
  --base http://localhost:<puerto> --video captures/bitvavo-antes.webm
```

`captures/` está ignorado por git. Las coordenadas de `drag` son píxeles CSS del viewport; el vídeo
empieza y acaba con una pausa para que se vea el estado de reposo.

## Probar en un móvil real

- Misma Wi-Fi (iPhone o Android): `bun run dev:worktree --lan` escucha en la red y pone
  `BETTER_AUTH_URL` en la IP local (`http://192.168.x.y:<puerto>`). Usa esa URL también en el
  ordenador: con `localhost` el login da «invalid origin». `/demo` no necesita login.
- Android por USB: `adb reverse tcp:<puerto> tcp:<puerto>` y abre `http://localhost:<puerto>` en el
  móvil, con `bun run dev:worktree` normal.
