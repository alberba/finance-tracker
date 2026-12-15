#!/usr/bin/env bash
# `bun run ci:wait [pr]`: espera a que terminen los checks de la PR (la de la rama actual si no se
# da número) y, si alguno falla, imprime la cola del log de cada job fallido. Los agentes esperaban
# el CI con `sleep` (que el harness bloquea) o con `gh pr checks` en bucle (28 seguidos en una
# sesión, y sale con código 8 mientras hay pendientes), y luego buscaban el log a mano.
# Lánzalo en segundo plano (run_in_background) para no bloquear el turno.
set -uo pipefail
pr="${1:-}"
gh pr checks $pr --watch --fail-fast --interval 20 >/dev/null 2>&1
checks="$(gh pr checks $pr --json name,bucket,link 2>/dev/null)" || {
  echo "No hay PR para esta rama (o gh no responde)." >&2
  exit 1
}
failed="$(jq -r '.[] | select(.bucket == "fail" or .bucket == "cancel") | "\(.name)\t\(.link)"' <<<"$checks")"
jq -r '.[] | "\(.bucket)\t\(.name)"' <<<"$checks" | column -t -s $'\t'
[[ -z "$failed" ]] && { echo "CI en verde."; exit 0; }
while IFS=$'\t' read -r name link; do
  job="${link##*/job/}"
  echo
  echo "── $name ($link) ──"
  # Sin colores ni marcas de tiempo, y hasta el error del paso: lo de después es limpieza del job.
  gh run view --job "$job" --log-failed 2>/dev/null | cut -f3- |
    perl -pe 's/(?:\e|\^\[)\[[0-9;]*m//g; s/^[0-9T:.-]+Z //' |
    awk '{ print } /Process completed with exit code/ { exit }' | tail -50
done <<<"$failed"
exit 1
