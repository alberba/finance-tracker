#!/usr/bin/env bash
# `docker` simulado para deploy-script.test.ts. Guarda en $FAKE: `serving` (imagen que atiende o
# «parada»), `created` (la del contenedor de producción), `tags/<etiqueta>` y `writes` (escrituras en
# el volumen de producción). $BREAKS dice qué falla, y una imagen «rota» no queda sana en producción.
set -euo pipefail
args="$*"
fails() { [[ " $BREAKS " == *" $1 "* ]]; }
case "$args" in
  compose*' config --images '*)
    echo 'aviso con CANARIO' >&2
    echo 'finance-tracker:selfhost' ;;
  compose*'-p finance-deploy-check'*' up '*) ;;
  compose*'-p finance-deploy-check'*' ps '*) echo prueba ;;
  compose*' ps '*) echo produccion ;;
  compose*' up '*)
    cp "$FAKE/tags/selfhost" "$FAKE/created"
    cp "$FAKE/tags/selfhost" "$FAKE/serving" ;;
  compose*' stop '*) echo parada >"$FAKE/serving" ;;
  compose*' start '*) cp "$FAKE/created" "$FAKE/serving" ;;
  tag*) if [[ -e "$FAKE/tags/${2#*:}" ]]; then cp "$FAKE/tags/${2#*:}" "$FAKE/tags/${3#*:}"
    else echo "$2" >"$FAKE/tags/${3#*:}"; fi ;;
  build*) echo nueva >"$FAKE/tags/${3#*:}" ;;
  info*) echo "$FAKE" ;;
  inspect*State.Running*) [[ "$(cat "$FAKE/serving")" == parada ]] && echo false || echo true ;;
  inspect*State.Status*' prueba') fails prueba && echo 'exited 0 unhealthy' || echo 'running 0 healthy' ;;
  inspect*State.Status*) fails "$(cat "$FAKE/created")" && echo 'restarting 3 starting' || echo 'running 0 healthy' ;;
  inspect*'{{.Image}}'*) cat "$FAKE/created" ;;
  inspect*Destination*) echo finance-data ;;
  inspect*Mounts*) echo 'finance-deploy-check ' ;;
  logs*)
    echo 'BETTER_AUTH_SECRET=CANARIO'
    [[ "$(cat "$FAKE/created")" != anterior ]] ||
      echo 'Error: local_migrations contiene migraciones que ya no existen (9999.sql).' ;;
  run*--migrate-only*) ! fails migracion || { echo 'SqliteError: no such table'; exit 1; } ;;
  run*statSync*) echo 100 ;;
  run*'gzip -c'*) # la copia previa solo es completa con la app parada
    [[ "$(cat "$FAKE/serving")" == parada ]] && ! fails copia || exit 1
    echo base | gzip -c ;;
  run*better-sqlite3*) ;;
  run*) echo "$args" >>"$FAKE/writes" ;;
esac
