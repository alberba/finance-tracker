#!/usr/bin/env bash
# `scripts/deploy.sh <sha>`: lo ejecuta deploy.yml en el servidor de producción, desde el árbol ya
# enviado. La imagen nueva solo sustituye a la que atiende si antes migra y arranca sobre una copia
# de la base; si después no queda sana, vuelve la anterior. Los datos nunca se restauran solos: se
# perdería lo escrito entre tanto. Pasos y recuperación: docs/operations/self-hosting.md.
# La salida acaba en un log público de Actions: los logs de la app, que pueden llevar secretos o
# datos personales, se quedan en el servidor.
set -euo pipefail
umask 077

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PRODUCTION="${DEPLOY_PRODUCTION:-$HOME/finance-prod}"
BACKUPS="${DEPLOY_BACKUPS:-$HOME/finance-backups}"
IMAGE="${DEPLOY_IMAGE:-finance-tracker}"
VOLUME="${DEPLOY_VOLUME:-finance-data}"
CHECK="${DEPLOY_CHECK:-finance-deploy-check}" # proyecto de Compose y volumen de la prueba
HEALTH_TIMEOUT="${DEPLOY_HEALTH_TIMEOUT:-150}"
MIN_FREE_KB=$((2 * 1024 * 1024))
KEPT_BACKUPS=5
LOG="$BACKUPS/ultimo-despliegue.log"

# Sin `|| true`, una conexión SSH cortada abortaría la sustitución a medias.
say() { printf '%s\n' "${*//"$HOME"/\~}" 2>/dev/null || true; }
die() {
  say "ERROR: $*"
  exit 1
}

sha="${1:-}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || die "Uso: scripts/deploy.sh <sha completo del commit>"
new_image="$IMAGE:$sha"

# Los avisos de Compose citan trozos de los valores de .env que llevan `$`: van al log privado.
production() {
  (cd "$PRODUCTION" && docker compose "$@" 2>>"$LOG")
}

check() {
  docker compose --project-directory "$PRODUCTION" -p "$CHECK" \
    -f "$PRODUCTION/compose.yaml" -f "$work/check.yaml" "$@" 2>>"$LOG"
}

remove_check() {
  local containers
  containers="$(docker ps -aq --filter "label=com.docker.compose.project=$CHECK")"
  # shellcheck disable=SC2086 # una lista de ids
  [[ -z "$containers" ]] || docker rm -f $containers
  docker volume rm -f "$CHECK"
}

cleanup() {
  remove_check >/dev/null 2>&1 || true
  rm -rf "$work"
}

free_kb() { df -Pk "$1" | awk 'NR == 2 { print $4 }'; }

require_space() {
  local path free
  for path in "$BACKUPS" "$(docker info --format '{{.DockerRootDir}}')"; do
    free="$(free_kb "$path")"
    ((free >= MIN_FREE_KB)) ||
      die "Espacio insuficiente en $path: quedan $free KB y hacen falta $MIN_FREE_KB KB."
  done
}

# Node de la imagen nueva con el volumen de producción en /origen, sin red ni secretos. El volumen va
# en escritura porque SQLite en modo WAL necesita su fichero -shm; la conexión es de solo lectura.
on_production_data() {
  docker run --rm --network none -v "$VOLUME:/origen" "$@"
}

COPY_DATABASE='
const Database = require("better-sqlite3")
const target = process.argv[1]
const source = new Database("/origen/finance.sqlite", { readonly: true, fileMustExist: true })
source.backup(target).then(() => {
  source.close()
  const copy = new Database(target)
  const integrity = copy.pragma("integrity_check", { simple: true })
  copy.close()
  if (integrity !== "ok") throw new Error("La copia de la base no supera integrity_check.")
}).catch((error) => {
  console.error(error.message)
  process.exit(1)
})'

wait_healthy() { # <contenedor>
  local state deadline=$((SECONDS + HEALTH_TIMEOUT))
  while ((SECONDS < deadline)); do
    state="$(docker inspect --format \
      '{{.State.Status}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}sin-healthcheck{{end}}' \
      "$1" 2>>"$LOG")" || return 1
    case "$state" in
      'running 0 healthy') return 0 ;;
      'running 0 starting' | 'running 0 unhealthy') sleep 2 ;;
      *) return 1 ;; # terminó, se reinicia en bucle o no tiene healthcheck
    esac
  done
  return 1
}

save_logs() { # <título> <contenedor>
  {
    printf '\n== %s ==\n' "$1"
    docker logs --tail 200 "$2" 2>&1
  } >>"$LOG" || true
}

try_new_image() {
  say "Probando la imagen nueva sobre una copia de la base…"
  docker volume create "$CHECK" >/dev/null
  on_production_data -v "$CHECK:/app/data" "$new_image" \
    node --input-type=commonjs -e "$COPY_DATABASE" /app/data/finance.sqlite ||
    die "No se pudo copiar la base. Producción sigue como estaba."

  # Sin variables de entorno: su salida se puede publicar.
  docker run --rm --network none -v "$CHECK:/app/data" "$new_image" \
    node scripts/local-init.mjs --migrate-only 2>&1 ||
    die "Las migraciones fallan sobre una copia de la base. Producción sigue como estaba."

  # El servicio de producción con su entorno y su healthcheck, pero con la copia y sin red: ni
  # atiende tráfico ni puede enviar correos o llamar a proveedores.
  cat >"$work/check.yaml" <<YAML
services:
  app:
    image: $new_image
    container_name: !reset null
    restart: 'no'
    ports: !reset []
    networks: !reset null
    network_mode: none
    volumes: !override
      - copia:/app/data
volumes:
  copia:
    name: $CHECK
    external: true
YAML
  local container mounts
  check up --no-start --no-deps --no-build app >>"$LOG" ||
    die "No se pudo crear el contenedor de prueba (detalle en $LOG). Producción sigue como estaba."
  container="$(check ps -aq app)"
  mounts="$(docker inspect --format '{{range .Mounts}}{{.Name}}{{.Source}} {{end}}' "$container")"
  [[ "$mounts" == "$CHECK"* && "$mounts" != *"$VOLUME"* ]] ||
    die "El contenedor de prueba montaría datos de producción. Producción sigue como estaba."
  docker start "$container" >/dev/null
  if ! wait_healthy "$container"; then
    save_logs "Prueba de $sha" "$container"
    die "La imagen nueva no queda sana sobre una copia de la base (logs en $LOG). Producción sigue como estaba."
  fi
  remove_check >/dev/null
}

backup_database() { # <fichero>
  # shellcheck disable=SC2016 # lo expande el sh del contenedor
  on_production_data "$new_image" \
    sh -c 'node --input-type=commonjs -e "$1" /tmp/copia.sqlite && gzip -c /tmp/copia.sqlite' \
    sh "$COPY_DATABASE" >"$1.parcial" 2>>"$LOG" &&
    gzip -t "$1.parcial" 2>>"$LOG" && mv "$1.parcial" "$1"
}

recreate() { # <imagen>
  docker tag "$1" "$IMAGE:selfhost" >>"$LOG" 2>&1 &&
    production up -d --no-build --force-recreate app >>"$LOG" &&
    wait_healthy "$(production ps -aq app)"
}

leave_stopped() { # <motivo>
  production stop app >>"$LOG" || true
  say "$1"
  say "PRODUCCIÓN QUEDA PARADA. No se ha restaurado ningún dato."
  say "Copia de la base justo antes de este despliegue: $backup"
  say "Logs de la app: $LOG"
  die "Cómo seguir: docs/operations/self-hosting.md, «Un despliegue que falla»."
}

replace_production() {
  # Desde aquí el despliegue termina aunque se corte la conexión o se cancele el workflow.
  trap '' HUP INT TERM PIPE
  backup="$BACKUPS/$(date -u +%Y%m%dT%H%M%SZ)-antes-de-${sha:0:12}.sqlite.gz"
  say "Parando la app para la copia previa y la sustitución…"
  production stop app >>"$LOG" || true
  if ! backup_database "$backup"; then
    rm -f "$backup.parcial"
    [[ "$was_running" != true ]] || production start app >>"$LOG" ||
      die "Falló la copia previa y la app no volvió a arrancar (detalle en $LOG)."
    die "Falló la copia previa (detalle en $LOG). No se ha sustituido nada."
  fi
  say "Copia previa: $backup"

  if recreate "$new_image"; then return; fi
  save_logs "Producción con $sha" "$(production ps -aq app)"
  say "La imagen nueva no quedó sana en producción."
  [[ "$was_running" == true ]] ||
    leave_stopped "La app ya estaba parada antes del despliegue: no se arranca la versión anterior."
  if recreate "$IMAGE:anterior"; then
    say "Copia de la base justo antes de este despliegue: $backup"
    die "Se ha vuelto a la imagen anterior, que atiende con los datos actuales (logs en $LOG)."
  fi
  local container
  container="$(production ps -aq app)"
  save_logs "Vuelta a la imagen anterior" "$container"
  # Sin `grep -q`: corta la tubería, `docker logs` falla y `pipefail` ocultaría el rechazo.
  if docker logs "$container" 2>&1 |
    grep 'local_migrations contiene migraciones que ya no existen' >/dev/null; then
    leave_stopped "La migración ya se aplicó y la imagen anterior rechaza la base migrada."
  fi
  [[ "$(docker inspect --format '{{.State.Running}}' "$container")" == true ]] ||
    leave_stopped "La imagen anterior no ha llegado a arrancar."
  # Puede ser lenta o recuperarse en un reinicio: sigue en marcha con su política de reinicio.
  say "Copia de la base justo antes de este despliegue: $backup"
  die "Se ha vuelto a la imagen anterior y sigue en marcha, pero aún no está sana (logs en $LOG)."
}

# `anterior` pasa a la imagen que atiende; la que la pierde se borra si no le queda otra etiqueta.
tag_previous() { # <imagen que atiende>
  local replaced
  replaced="$(docker image inspect --format '{{.Id}}' "$IMAGE:anterior" 2>/dev/null)" || replaced=''
  docker tag "$1" "$IMAGE:anterior"
  [[ -z "$replaced" ]] ||
    [[ "$(docker image inspect --format '{{len .RepoTags}}' "$replaced" 2>/dev/null)" != 0 ]] ||
    docker image rm "$replaced" >/dev/null 2>&1 ||
    say "Aviso: no se pudo borrar la imagen anterior a la anterior."
}

# Las etiquetas de despliegues anteriores sobran: lo que atiende conserva `selfhost` y `anterior`.
prune_images() {
  local tag
  docker image ls --format '{{.Tag}}' "$IMAGE" | while read -r tag; do
    [[ ! "$tag" =~ ^[0-9a-f]{40}$ ]] || docker image rm "$IMAGE:$tag" >/dev/null
  done
}

# Solo tras un despliegue sano: varios fallidos seguidos no pueden desplazar la copia buena.
prune_backups() {
  local -a backups=("$BACKUPS"/*-antes-de-*.sqlite.gz) # empiezan por la fecha: orden cronológico
  while ((${#backups[@]} > KEPT_BACKUPS)); do
    rm -f "${backups[0]}"
    backups=("${backups[@]:1}")
  done
}

mkdir -p "$BACKUPS"
chmod 700 "$BACKUPS"
exec 9>"$BACKUPS/.bloqueo"
flock -w 300 9 || die "Hay otro despliegue en curso."
# Con el bloqueo ya cogido: antes, borraría la prueba del despliegue en curso.
work="$(mktemp -d)"
trap cleanup EXIT
: >"$LOG"
remove_check >/dev/null 2>&1 || true

# La prueba solo lee compose.yaml: con más ficheros probaría algo distinto de lo que se despliega.
for override in "$PRODUCTION"/{docker-,}compose.override.{yaml,yml}; do
  [[ ! -e "$override" ]] || die "$override cambia producción y la prueba no lo incluye. No se ha tocado nada."
done
if [[ -n "${COMPOSE_FILE:-}" ]] ||
  grep -Eqs '^[[:space:]]*(export[[:space:]]+)?COMPOSE_FILE[[:space:]]*[=:]' "$PRODUCTION/.env"; then
  die "COMPOSE_FILE cambia producción y la prueba no lo incluye. No se ha tocado nada."
fi

[[ "$(production config --images app)" == "$IMAGE:selfhost" ]] ||
  die "$PRODUCTION/compose.yaml no usa la imagen $IMAGE:selfhost en el servicio app (detalle en $LOG)."
docker volume inspect "$VOLUME" >/dev/null || die "No existe el volumen $VOLUME."

was_running=false
current="$(production ps -aq app)" || die "No se pudo consultar la app en marcha (detalle en $LOG)."
if [[ -n "$current" ]]; then
  mounted="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' "$current")"
  [[ "$mounted" == "$VOLUME" ]] || die "La app no guarda sus datos en el volumen $VOLUME."
  was_running="$(docker inspect --format '{{.State.Running}}' "$current")"
fi

prune_images || say "Aviso: no se pudieron borrar imágenes de despliegues anteriores."
# Si lo que atiende no está sano, por un despliegue cortado a medias, la imagen a la que volver sigue
# siendo la que ya es `anterior`.
if [[ -n "$current" ]]; then
  health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$current")"
  if [[ "$health" == healthy ]] || ! docker image inspect "$IMAGE:anterior" >/dev/null 2>&1; then
    tag_previous "$(docker inspect --format '{{.Image}}' "$current")"
  fi
fi
require_space
docker build -t "$new_image" "$SOURCE"

try_new_image
replace_production
prune_backups
say "Producción atiende con $sha."
