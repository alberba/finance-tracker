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
  `node dist/server/entry.mjs` sigue arrancando, pero sin compresión, topes ni cabeceras.
- **Tope de los envíos**: `server/body-limit.mjs` responde 413 por encima de 1 MB; 16 MB en los
  reportes con imágenes y 64 MB en la importación de una copia.
- **Cabeceras de protección**: `server/security-headers.mjs` las pone en toda respuesta, así que NPM
  no necesita añadirlas. Con `BETTER_AUTH_URL` en HTTPS incluyen HSTS de 30 días sin subdominios: el
  navegador se niega a abrir el dominio por HTTP hasta 30 días después de la última visita.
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
  a todo menos al healthcheck, así que el contenedor sigue sano mientras se pueda leer la base.
  El aviso solo lo ve quien no tiene esa página guardada en el dispositivo: con copia, el service
  worker abre la app, que guarda los cambios en local y los envía al terminar.
  Quítalo antes de desplegar: con él, la prueba de la imagen nueva solo comprueba que arranca y lee la base
  (o no pasa, si el healthcheck de producción aún pide `/login`).
- **Healthcheck**: `GET /api/health` lee una fila de la base y responde 200, o 503 si no puede; el motivo
  solo sale en el log. No pide sesión ni escribe: con el disco lleno sigue sano, porque se puede leer. No
  recorre la base entera, así que no sustituye a `integrity_check`. `~/finance-prod/compose.yaml` no se
  actualiza al desplegar: si su healthcheck aún pide `/login`, cámbialo por `/api/health` cuando la imagen en
  marcha y `finance-tracker:anterior` ya tengan esa ruta, o una vuelta atrás no se dará por sana. Para
  desplegar después un commit que aún no la tenga, vuelve antes a `/login`: si no, no pasa la prueba.
- **Integraciones**: el propio proceso sincroniza las conexiones importadas (Bitvavo) un minuto
  después de la primera petición y luego cada 15 minutos; no hay cron que configurar. En mantenimiento no
  corre. El contenedor de prueba de un despliegue no llama a ningún proveedor: arranca sin red.
- **Copias**: un timer de systemd (`finance-backup.timer`) ejecuta cada día
  `sqlite3 .backup` sobre el volumen, comprueba la integridad y guarda 14 copias comprimidas en
  `/var/backups/finance`. Para volver a una: [Restaurar una copia](#restaurar-una-copia).
  Cada dispositivo adopta los datos restaurados al sincronizar y envía lo que tuviera pendiente;
  si una página abierta sigue mostrando datos viejos, recárgala.
  Están en el mismo servidor: añade una copia externa si los datos importan.
- **Copias JSON antiguas**: las exportadas antes del 14 de diciembre de 2026 (#627) no se importan si
  llevan activos.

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
  que la versión nueva llegara a escribir, así que lo decides tú; el despliegue nunca lo hace. Sigue
  [Restaurar una copia](#restaurar-una-copia) con la que indica el mensaje.

### Restaurar una copia

Pon en `copia` la ruta de la elegida (las diarias están en `/var/backups/finance`) y ejecuta el bloque entero:

```sh
(
  copia=~/finance-backups/<copia>.sqlite.gz
  set -e
  gzip -t "$copia"
  cd ~/finance-prod
  docker compose stop
  docker run --rm -i -v finance-data:/data alpine sh -c '
    set -e
    cd /data
    gunzip > restaurada.sqlite
    chown 1000:1000 restaurada.sqlite
    anterior=anterior-$(date -u +%Y%m%dT%H%M%SZ)
    mkdir "$anterior"
    for fichero in finance.sqlite-wal finance.sqlite-shm finance.sqlite; do
      if [ -e "$fichero" ]; then mv "$fichero" "$anterior/"; fi
    done
    mv restaurada.sqlite finance.sqlite
    echo "Base anterior apartada en $anterior"
  ' <"$copia"
  docker compose up -d
)
```

Si la copia está dañada, `gzip -t` falla antes de parar la app. Cualquier otro fallo corta el bloque con un
código distinto de 0 y puede dejar la app parada. Si aún no había salido «Base anterior apartada», mira el
volumen antes de arrancar: sin `finance.sqlite`, la app crearía una base vacía.

```sh
docker run --rm -v finance-data:/data alpine ls -l /data
```

La base anterior sigue en el volumen, en `anterior-<fecha>`, con sus `-wal` y `-shm`, y ocupa lo mismo que
antes. Cuando compruebes que lo restaurado está bien, bórrala:
`docker run --rm -v finance-data:/data alpine rm -r /data/anterior-<fecha>`.

Para volver a ella, pon su nombre en `anterior`. Lo restaurado queda en `descartada-<fecha>`. No muevas solo
`finance.sqlite`: los últimos cambios pueden estar en su `-wal`.

```sh
(
  anterior=anterior-<fecha>
  set -e
  cd ~/finance-prod
  docker compose stop
  docker run --rm -v finance-data:/data alpine sh -c '
    set -e
    cd /data
    test -e "$1/finance.sqlite"
    descartada=descartada-$(date -u +%Y%m%dT%H%M%SZ)
    mkdir "$descartada"
    for fichero in finance.sqlite-wal finance.sqlite-shm finance.sqlite; do
      if [ -e "$fichero" ]; then mv "$fichero" "$descartada/"; fi
    done
    mv "$1"/* .
    rmdir "$1"
  ' sh "$anterior"
  docker compose up -d
)
```

### Un 502 en el dominio

NPM devuelve 502 cuando el contenedor no responde en `<ip-tailscale>:4321`; casi siempre es que
la app está en bucle de reinicio al arrancar, no un fallo de una pantalla. Un dispositivo con la
página guardada no lo ve: ante 502, 503 o 504, o tras 5 s sin respuesta, el service worker
(`public/sw.js`) abre la copia, o la de `/` si esa sección no tiene. Antes de mirar código:

```sh
ssh servidor 'docker ps -a --filter name=finance-prod --format "{{.Names}} {{.Status}}"'
ssh servidor 'docker logs --tail 80 finance-prod-app-1'
```

`Restarting` con un error de arranque en los logs señala la causa: una migración que falla o una
`local_migrations` con migraciones que ya no existen, o una variable
que falta en `.env`. Diagnosticar es solo leer: reiniciar, migrar o tocar el volumen se le pregunta
antes al usuario. Si `docker ps` dice `Up (healthy)`, el problema está en NPM o en Tailscale.

## En otro servidor

La misma imagen y el mismo volumen sirven en cualquier servidor con Docker. Antes de publicar,
configura `BETTER_AUTH_URL` con tu URL HTTPS y usa `docker compose --env-file .env.selfhost up`;
prepara el correo y backups del volumen y de las
claves. El puerto de Compose solo escucha en loopback para conectar tu proxy inverso.
Detrás de un proxy inverso, define `CLIENT_IP_HEADER` como en Oracle. Para Sentry del
servidor, añade `SENTRY_DSN` al `.env`; sin él no se envía ningún evento del servidor.
Tampoco si `BETTER_AUTH_URL` apunta a `localhost` o `127.0.0.1`. El navegador envía sus errores
salvo que la app se abra en una de esas direcciones, por ejemplo con un túnel SSH: por el dominio
y por la IP de Tailscale sí.

## Orca

`orca.yaml` define los scripts de preparación y archivado de cada worktree. El archivado
(`bun run local:archive`) borra el contenedor y el volumen SQLite del worktree: sus datos
se pierden. El checkout principal está protegido.
