# Ejecución local

## Desarrollo diario: `bun run dev:worktree`

Preparar el worktree, arrancar Astro sin Docker, entrar con tu cuenta, capturar la app y probar en
el móvil: [desarrollo local](dev-local.md).

## Docker en OrbStack

Para probar la imagen y SQLite como en producción. Con OrbStack arrancado, desde la raíz del repositorio:

```sh
bun run local:setup
bun run local:up
```

`local:up` muestra la URL de la instancia (4321 en el checkout principal, otro puerto
estable en cada worktree), con hot reload y un volumen SQLite propio por worktree. Los
datos empiezan vacíos; se cargan con una copia JSON desde Datos. `bun run local:up:prod`
prueba la compilación de producción con el mismo puerto y volumen. Si cambias las
dependencias, vuelve a ejecutar `bun run local:up`; `bun run local:down` lo para.

El correo y la contraseña inicial están en `.env.selfhost` (privado, fuera de Git y de
la imagen), compartido entre worktrees por enlace simbólico al checkout principal.
Selecciona «Contraseña» y entra con correo y contraseña: el administrador inicial ya
tiene el correo verificado.

El volumen `finance-data` conserva la base de datos al parar, recrear o actualizar el
contenedor. No uses `docker compose down -v` si quieres conservarla. Las migraciones
se aplican una sola vez al arrancar. Cambiar la contraseña inicial en `.env.selfhost`
no sustituye la de una cuenta existente; se cambia desde la aplicación.

Guarda también `.env.selfhost`: contiene la clave de cifrado de credenciales de
integraciones. Para copiar SQLite, detén primero el servicio o usa su API de backup;
copiar solo el archivo `.sqlite` en caliente puede omitir datos del journal WAL.

El correo de verificación, OTP y recuperación requiere `RESEND_API_KEY` y
`RESEND_FROM` en `.env.selfhost`. Google/GitHub necesitan credenciales propias y
callbacks para este origen. Las passkeys se pueden usar en `localhost`.

## Migrar los instrumentos a símbolo + mercado (#622)

El rediseño del Instrumento (ADR 0012) llega en dos migraciones de esquema y una de datos
(`bun run db:migrate-instruments`, con plan en seco previo como #558):

1. `0001_instrumento_identidad.sql` — el catálogo gana `market` y `quote_symbol`, el proveedor
   pasa a ser opcional y desaparece `market_quotes`. Se aplica sola al arrancar la versión nueva;
   la app funciona sobre esta forma intermedia (la ficha aún conserva su `quote_config`).
2. `db:migrate-instruments` — por usuario: fusiona los catálogos duplicados por
   (símbolo visible, mercado) en uno, reapunta cada operación a su instrumento (creándolo si el
   símbolo tecleado no existe), rellena la cuenta destino obligatoria (la `alias` de la ficha o la
   cuenta de inversión activa con el nombre de la categoría) y convierte los títulos
   iniciales/manuales en movimientos de apertura. Sin cuenta resoluble, la operación queda como
   `BLOQUEO` y no se puede ejecutar: resuélvelo antes (asigna la cuenta en la copia y repite).
3. `0002_instrumento_obligatorio.sql` — con los datos ya limpios: catálogo único por
   (símbolo, mercado), ficha sin `quote_config`/`alias`/`category_id`, `instrument_id` no nulo y
   sin columna de símbolo suelto, y CHECK de cuenta destino en las inversiones. Se aplica sola al
   arrancar la app sobre la base migrada.

> **Entre 2 y 3 no despliegues a medias sin congelar el uso.** El despliegue es automático al
> mergear a `main`: haz la ventana completa (comprobar colas a cero, copia, desplegar 0001,
> migrar datos, y solo entonces mergear 0002) con la app parada durante el paso 2.

Por defecto el script **solo simula**: imprime, por usuario, los catálogos que se fusionan, las
operaciones que cambian de instrumento o de cuenta (con su antes y su después), las aperturas que
se crean (títulos, fecha y cuenta) y los bloqueos. `--execute` aplica exactamente ese plan en una
sola transacción, tras dejar una copia (`<base>.antes-instrumentos-<fecha>`), aborta sin escribir
si algo cambió desde la simulación y publica cada cambio en `sync_changes`. Es idempotente: sobre
datos ya migrados el plan sale vacío. La fusión de catálogos es global (toca a todos los usuarios
que comparten esas filas); la cuenta destino y las aperturas se hacen por usuario, así que se
lanza **una vez por cuenta** antes de que arranque la versión con 0002.

La app en Docker no lleva `bun`, así que se lanza sobre una copia de la base y se devuelve al
volumen con el mismo procedimiento que la restauración de copias:

```sh
# 0) Prepara el despliegue con 0001 (la app nueva la aplica al arrancar) y congela el uso.
#    Comprueba antes en cada dispositivo que Datos no tiene nada pendiente (ver #615).

# 1) Copia de producción y simulación por usuario (la app puede seguir en marcha tras 0001).
#    Revisa el plan: fusiones BTC, reapuntados, cuentas y aperturas; ningún BLOQUEO.
scp servidor:/var/backups/finance/<última copia>.gz . && gunzip -c <última copia>.gz > finance.sqlite
bun run db:migrate-instruments --sqlite=./finance.sqlite --email=<email>

# 2) Ventana de mantenimiento: parar la app, copiar la base del volumen y migrar.
ssh servidor 'cd ~/finance-prod && docker compose stop'
ssh servidor 'docker run --rm -v finance-data:/data -v "$PWD":/out alpine cp /data/finance.sqlite /out/finance.sqlite'
scp servidor:finance.sqlite ./finance.sqlite
bun run db:migrate-instruments --sqlite=./finance.sqlite --email=<email>            # el plan revisado
bun run db:migrate-instruments --sqlite=./finance.sqlite --email=<email> --execute  # lo aplica
#    Repite el par simulación/ejecución para cada usuario con datos de inversión.

# 3) Comprobar que repetirlo no cambia nada (plan vacío) y devolver la base al volumen:
#    propietario UID 1000, borrar finance.sqlite-wal y -shm, y arrancar. Al arrancar se
#    aplica 0002; si algo sale mal, restaura la copia diaria como se indica en «Copias».
bun run db:migrate-instruments --sqlite=./finance.sqlite --email=<email>
scp ./finance.sqlite servidor:finance.sqlite
ssh servidor 'docker run --rm -v finance-data:/data -v "$PWD":/in alpine sh -c "cp /in/finance.sqlite /data/finance.sqlite && rm -f /data/finance.sqlite-wal /data/finance.sqlite-shm && chown 1000:1000 /data/finance.sqlite"'
ssh servidor 'cd ~/finance-prod && docker compose up -d'
```

Después, en Inversión, las unidades de BTC y ETH deben ser la suma de todas sus compras (con las
aperturas incluidas) y cada instrumento debe figurar en las cuentas de sus movimientos.

## Reglas recurrentes: instrumento y cuenta destino (#654)

`0004_recurrentes_instrumento_y_cuenta.sql` sustituye el `symbol` de texto de
`recurring_rules` y `pending_movements` por `instrument_id` (Instrumento del catálogo) y
conserva la Cuenta destino. La migración rellena los datos existentes de inversión resolviendo
el símbolo por coincidencia única del catálogo (símbolo visible o, si no, ticker de fuente
único como `VWCE.DE`), sin consultar proveedores ni crear instrumentos. Un símbolo que casa con
varios instrumentos (el mismo símbolo en mercados distintos) o con ninguno queda con
`instrument_id` NULL para reparación: no se adivina. Las reglas de ingreso, gasto y ahorro no
cambian.

Para listar las filas pendientes de reparar tras aplicar la migración:

```sql
SELECT 'recurring_rules' AS tabla, id, user_id, name AS descripcion
  FROM recurring_rules WHERE type = 'investment' AND instrument_id IS NULL
UNION ALL
SELECT 'pending_movements', id, user_id, description
  FROM pending_movements WHERE type = 'investment' AND instrument_id IS NULL;
```

Asigna a cada fila el `id` del instrumento correcto del catálogo antes de editarla o
confirmarla; toda escritura nueva de una regla u ocurrencia de inversión exige Instrumento y
Cuenta destino de inversión.

## Producción en Oracle

Producción corre desde octubre de 2026 en un servidor Ubuntu ARM con Docker, detrás de
Nginx Proxy Manager (NPM) en otra máquina. Los dos hablan por Tailscale: el servidor no
expone la app a Internet.

- **Servidor**: `~/finance-prod/compose.yaml` publica `<ip-tailscale>:4321` y monta el volumen
  externo `finance-data` con `finance.sqlite`. `docker.service` arranca después de `tailscaled`
  (drop-in de systemd) para que el puerto enlace tras un reinicio.
- **`.env`** (chmod 600): las variables públicas, los secretos (`BETTER_AUTH_SECRET`,
  `DATA_ENCRYPTION_KEY`, claves de Google/GitHub/Resend/mercado) y
  `BETTER_AUTH_URL=https://<dominio>`. Con `LOCAL_ADMIN_EMAIL` ya presente en la base, el
  arranque no crea otro administrador. `TEST_AUTH_ENABLED` no debe existir nunca.
- **NPM**: proxy host `<dominio>` → `http://<ip-tailscale>:4321`, certificado Let's Encrypt,
  Force SSL y Websockets. No hace falta configuración avanzada.
- **Compresión y caché**: la imagen arranca `server/node.mjs`, que envuelve el servidor
  standalone de `@astrojs/node` (mismo `HOST`, `PORT` y TLS). El build Node deja junto a cada
  fichero de `dist/client` sus variantes `.br` y `.gz`, y el servidor entrega la que acepte el
  navegador sin comprimir por petición; el HTML y el JSON que renderiza Astro salen en brotli o
  gzip con su `Content-Length`. `/_astro/*` es inmutable un año; fuentes, iconos y manifest, un
  día más una semana de `stale-while-revalidate`; `sw.js` y
  `build-files.json`, `no-cache`. NPM no necesita activar
  gzip: deja pasar las respuestas que ya traen `Content-Encoding` y no recomprime.
  `node dist/server/entry.mjs` sigue arrancando, pero sin compresión.
- **IP del cliente**: `CLIENT_IP_HEADER=x-real-ip`, que NPM sobrescribe con la IP real. Una
  cabecera `proxy_set_header` a nivel de servidor no sirve: nginx no la hereda en el
  `location /` de NPM.
- **Passkeys y OAuth**: el RP ID es el dominio de `BETTER_AUTH_URL`, así que cambiar de dominio
  exige registrar passkeys nuevas. Las callbacks son `/api/auth/callback/{google,github}`.
- **Despliegue automático**: `.github/workflows/deploy.yml`, cuando el CI de un push a `main`
  termina en verde (o a mano con `workflow_dispatch`). Envía el árbol a `~/finance-tracker` y
  ejecuta `scripts/deploy.sh` en el servidor (pasos en [Cómo despliega](#cómo-despliega)).
  Necesita un entorno `production` con los secretos que lee el workflow. El cliente OAuth de
  Tailscale lleva el tag `tag:ci`, y la ACL debe dejarle llegar por SSH al servidor.
- **Actualizar a mano**: enviar el árbol del commit (`git archive HEAD | ssh servidor 'tar -x -C
~/finance-tracker'`) y ejecutar allí `bash ~/finance-tracker/scripts/deploy.sh <sha completo>`.
  Las migraciones pendientes se aplican al arrancar.
- **Mantenimiento**: `MAINTENANCE_MODE=true` en el `.env` y recrear el contenedor responde 503
  a todo (el healthcheck de `/login` marcará el contenedor como no saludable, sin reiniciarlo).
  Quítalo antes de desplegar: con él, la imagen nueva no pasa la prueba y no se sustituye nada.
- **Copias**: un timer de systemd (`finance-backup.timer`) ejecuta cada día
  `sqlite3 .backup` sobre el volumen, comprueba la integridad y guarda 14 copias comprimidas en
  `/var/backups/finance`. Para restaurar: parar la app, descomprimir sobre
  `finance.sqlite` del volumen (propietario UID 1000), borrar `-wal` y `-shm` y arrancar.
  Cada dispositivo adopta los datos restaurados al sincronizar y envía lo que tuviera pendiente;
  si una página abierta sigue mostrando datos viejos, recárgala.
  Están en el mismo servidor: añade una copia externa si los datos importan.

### Cómo despliega

`scripts/deploy.sh <sha>`, en este orden:

1. Se niega a seguir si hay un `compose.override.yaml` o un `COMPOSE_FILE` en `.env`, que la prueba no
   incluiría. Comprueba que `compose.yaml` usa `finance-tracker:selfhost` y el volumen `finance-data`, etiqueta
   la imagen que atiende como `finance-tracker:anterior` y exige 2 GB libres.
2. Construye `finance-tracker:<sha>`.
3. Copia la base en caliente a un volumen temporal, aplica ahí las migraciones y arranca el servicio
   con el entorno de producción, sin red ni puertos, hasta que su healthcheck lo da por sano. Si algo
   falla, termina aquí: producción sigue atendiendo sin cambios.
4. Para la app y guarda la copia previa en `~/finance-backups/<fecha>-antes-de-<sha>.sqlite.gz`. Si la
   copia falla, vuelve a arrancar lo que había.
5. Etiqueta la imagen nueva como `finance-tracker:selfhost`, recrea el contenedor y espera a que esté
   sano. Después conserva las cinco copias previas más recientes.
6. Si no queda sano, vuelve a la imagen anterior con los datos actuales y la deja en marcha aunque
   tarde en estar sana. Solo queda parada si rechaza la base migrada o si la app ya estaba parada antes
   de desplegar.

Desde el paso 4 termina aunque se corte la conexión. Si el servidor se reinicia entre parar y arrancar,
la app queda parada: levántala con `cd ~/finance-prod && docker compose up -d`. La salida del workflow es pública y no lleva los
logs de la app: quedan en `~/finance-backups/ultimo-despliegue.log`, solo para tu usuario.

### Un despliegue que falla

Si el mensaje dice que producción sigue como estaba o que se ha vuelto a la imagen anterior, la app
atiende: corrige la causa y vuelve a desplegar. Si añade que aún no está sana, mira antes su log y si se
recupera sola. Si dice **PRODUCCIÓN QUEDA PARADA**, la migración ya se aplicó y la imagen anterior
rechaza la base, ninguna de las dos arranca o la app ya estaba parada. Hay dos salidas:

- **Desplegar un arreglo** que conserve la migración. No se pierde nada; el despliegue funciona con la
  app parada.
- **Volver a la copia previa** y a la imagen anterior, que ya tiene la etiqueta `selfhost`. Se pierde lo
  que la versión nueva llegara a escribir, así que lo decides tú; el despliegue nunca lo hace:

```sh
cd ~/finance-prod && docker compose stop
gunzip -c ~/finance-backups/<copia>.sqlite.gz | docker run --rm -i -v finance-data:/data alpine sh -c \
  'rm -f /data/finance.sqlite-wal /data/finance.sqlite-shm && cat > /data/finance.sqlite && chown 1000:1000 /data/finance.sqlite'
docker compose up -d
```

### Un 502 en el dominio

NPM devuelve 502 cuando el contenedor no responde en `<ip-tailscale>:4321`; casi siempre es que
la app está en bucle de reinicio al arrancar, no un fallo de una pantalla. Antes de mirar código:

```sh
ssh servidor 'docker ps -a --filter name=finance-prod --format "{{.Names}} {{.Status}}"'
ssh servidor 'docker logs --tail 80 finance-prod-app-1'
```

`Restarting` con un error de arranque en los logs señala la causa: una migración que falla o una
`local_migrations` con migraciones que ya no existen (ver el runbook de #615, abajo), o una variable
que falta en `.env`. Diagnosticar es solo leer: reiniciar, migrar o tocar el volumen se le pregunta
antes al usuario. Si `docker ps` dice `Up (healthy)`, el problema está en NPM o en Tailscale.

## Despliegue de la migración base (#615): marcar producción a mano

La cadena de migraciones anterior se ha unificado en una sola migración base,
`migrations/0000_base.sql`, con el esquema final. Las bases locales de desarrollo se
recrean. La base de producción **no** se recrea ni se migra con código nuevo: ya tiene
ese esquema aplicado por la cadena anterior, así que se _marca_ como migrada a la base
con un SQL de una sola vez. Sin este marcado, el arranque nuevo intentaría crear tablas
que ya existen y fallaría.

> **El merge a `main` despliega automáticamente.** El workflow de despliegue se
> ejecuta cuando el CI de `main` termina en verde tras un push, minutos después del
> merge. No hay paso intermedio: haz toda la comprobación previa **antes** de mergear,
> congela el uso durante la ventana y mergea solo cuando el marcado esté hecho.

### 1. Comprobación previa: ningún dispositivo con cambios pendientes

El servidor no puede saber qué cola tiene cada dispositivo: la revisión es por
usuario, no por dispositivo, y el servidor nunca registra qué ha visto cada cliente.
«0 pendientes» en Datos sí garantiza, para ese perfil concreto, que no queda nada
por enviar —la cifra cuenta los comandos en cola (incluidas las publicaciones de
movimientos) y las intenciones durables a medio aplicar—, pero solo con la lectura
hecha tras cargar bien, sin error y repetida tras recargar. Procedimiento, en cada
navegador, perfil y PWA donde se haya iniciado sesión alguna vez:

1. **Inventario.** Lista tú mismo todos los aparatos y perfiles (móvil, segundo
   navegador, perfil de trabajo…). Cruza la lista con Ajustes → Acceso y seguridad →
   Dispositivos y sesiones, que es solo un recordatorio parcial: las sesiones caducadas
   (30 días) ya no salen, y una sesión viva no dice si su cola está vacía.
2. **Centinela en el servidor.** Anota la revisión actual (`user_revisions.revision`).
   Si durante la ventana sube, alguien ha enviado desde algún dispositivo: vuelve a
   comprobar ese dispositivo antes de desplegar.
3. **Congela el uso.** Nada de editar en ningún dispositivo entre el paso siguiente y
   el fin del despliegue. Si surge una edición urgente, repite la comprobación de ese
   dispositivo.
4. **En cada dispositivo, en una sola pestaña** (cierra las demás del mismo perfil):
   abre la app con conexión y espera a que cargue del todo (la primera pantalla
   muestra un 0 provisional sin haber leído la base). Ve a Datos → Sincronización y
   pulsa «Sincronizar ahora». Exige: **0 / «nada pendiente»**, etiqueta
   «Sincronizado», punto verde y «hace pocos s/min». Comprueba además la barra
   lateral: sin aviso de intención fallida ni «Guardado local». Si hay filas en la
   lista, sincroniza y repite hasta llegar a 0 sin errores; si el contador es mayor
   que las filas, hay una intención a medio publicar: resuélvela en su sitio. Un
   error persistente significa un cambio que el servidor rechaza: arréglalo, no
   despliegues. **Recarga la página una vez** al llegar a 0 y repite la lectura de
   Datos. No cierres sesión para «limpiar»: cerrar sesión no envía nada. (Desempate
   opcional: DevTools → Application → IndexedDB, y confirmar que la base de la cola
   no guarda trabajo vivo.)
5. **Dispositivo inaccesible = decisión explícita o pausa.** No hay atajo desde el
   servidor: o se retrasa el despliegue hasta abrirlo y sincronizarlo, o se acepta
   por escrito que su cola anterior quedará huérfana y se perderá.

Conoce también el contexto: una vez desplegado, la base de cola nueva nace vacía, así
que ver «0 pendientes» tras el despliegue solo confirma que la app arranca; no
detecta colas viejas. Por eso manda la comprobación previa.

### 2. Copia de seguridad

Hecha la comprobación y con el uso congelado, copia fresca de la base de producción
(no vale solo la copia diaria: esta es la que permite volver atrás). Con la app
parada o con `sqlite3 .backup` en caliente, y verificada:

```sh
sqlite3 finance.sqlite "PRAGMA integrity_check;"   # debe decir: ok
```

Guarda esa copia fuera del paso de marcado (los procedimientos de este documento
copian `finance.sqlite` del volumen `finance-data` a un directorio de trabajo y la
devuelven al volumen con propietario UID 1000 y sin `-wal`/`-shm`).

### 3. Comprobar que la cadena anterior está aplicada entera

Antes de vaciar `local_migrations`, confirma que contiene **todas** las migraciones
de la cadena anterior (30 ficheros). Lista esperada, desde el commit anterior a la
unificación:

```sh
git ls-tree --name-only acee1925e9ca057bb98ab53b3f511da8b6720f5e migrations/ | grep '\.sql$' | sort > esperadas.txt
sqlite3 finance.sqlite "SELECT name FROM local_migrations ORDER BY name;" > aplicadas.txt
diff esperadas.txt aplicadas.txt   # sin salida: coinciden
```

Y como comprobación de esquema, `PRAGMA table_info(users);` debe mostrar solo
`id`, `email`, `display_name`, `created_at` y `updated_at` (la cadena llegó hasta el
final). Si falta alguna migración, para: la base nueva no contiene los datos que esa
migración habría transformado, y marcarla perdería ese paso.

### 4. Marcar la base, con la app parada

El marcado y el merge van seguidos, sin arrancar la versión anterior entre medias:
la versión anterior, al arrancar, echaría en falta «sus» migraciones en
`local_migrations` e intentaría reaplicarlas. Con la app parada
(`docker compose stop` en `~/finance-prod`), sobre la copia de trabajo devuelta al
volumen:

```sh
sqlite3 finance.sqlite <<'SQL'
.bail on
BEGIN IMMEDIATE;
DELETE FROM local_migrations;
INSERT INTO local_migrations (name) VALUES ('0000_base.sql');
SELECT name FROM local_migrations;
COMMIT;
SQL
```

La lectura final debe mostrar una única fila: `0000_base.sql`. Comprueba también
`PRAGMA integrity_check;` (`ok`). Devuelve la base al volumen (propietario UID 1000,
sin `-wal` ni `-shm`) y **mergea a `main` a continuación**: el despliegue automático
construye la imagen, recrea el contenedor y el arranque ve la base ya marcada, así
que no aplica ninguna migración. Si el despliegue falla, la app sigue parada: restaura
la copia del paso 2 en el volumen y vuelve a desplegar la versión anterior.

### 5. Verificación posterior y reexportación

- El contenedor está sano y `/login` responde.
- `SELECT name FROM local_migrations;` sigue mostrando solo `0000_base.sql` y la
  integridad es `ok`.
- Entra en la app: tus cuentas, movimientos y ajustes están como antes de la ventana.
  En cada dispositivo, la primera apertura muestra Datos en 0 / «Sincronizado» (cola
  nueva vacía), como se avisa en el paso 1.
- **Reexporta** una copia JSON de Datos y guárdala donde conserves las exportaciones:
  las exportaciones anteriores a la unificación ya no se importan. Tampoco las hechas después y
  hasta desplegar la #627, el 14 de diciembre de 2026, si llevan activos (`quoteConfig` en
  `userInstruments`): sus títulos iniciales se perderían.

Las bases locales de desarrollo (SQLite de `.data/` y de Docker en cada
worktree) no se marcan: se borran y se recrean con la migración base.

## En otro servidor

La misma imagen y el mismo volumen sirven en cualquier servidor con Docker. Antes de publicar,
configura `BETTER_AUTH_URL` con tu URL HTTPS y usa `docker compose --env-file .env.selfhost up`;
prepara el correo y backups del volumen y de las
claves. El puerto de Compose solo escucha en loopback para conectar tu proxy inverso.
Detrás de un proxy inverso, define `CLIENT_IP_HEADER` como en Oracle. Para Sentry del
servidor, añade `SENTRY_DSN` al `.env`; sin él no se envía ningún evento del servidor.

## Orca

`orca.yaml` define los scripts de preparación y archivado de cada worktree. El archivado
(`bun run local:archive`) borra el contenedor y el volumen SQLite del worktree: sus datos
se pierden. El checkout principal está protegido.
