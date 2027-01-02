#!/usr/bin/env bash
# PostToolUse (Edit|Write|Bash): formatea con Prettier lo que el agente acaba de tocar. Sin esto,
# lint fallaba por formato al final del trabajo (33 veces en 20 sesiones) y cada arreglo era otra
# vuelta de prettier --write + lint. Un fichero que aún no parsea se deja tal cual, sin error.
#
# Edit y Write dicen qué fichero es. Un comando de Bash no: son los cambiados sin commitear y más
# nuevos que la marca, que se renueva en cada pasada y al empezar la sesión (--mark).
root="${CLAUDE_PROJECT_DIR:-$PWD}"
cd "$root" || exit 0
mark=".scratch/cache/format-mark"
renew_mark() { mkdir -p "${mark%/*}" && touch "$mark"; }
if [[ "${1:-}" == --mark ]]; then
  renew_mark
  exit 0
fi

prettier="$root/node_modules/.bin/prettier"
[[ -x "$prettier" ]] || exit 0

files=()
add() {
  [[ -f "$1" ]] || return
  case "$1" in
    */node_modules/* | */.scratch/* | */.data/*) ;;
    *.ts | *.mts | *.js | *.mjs | *.vue | *.astro | *.css | *.md | *.json | *.yml | *.yaml)
      files+=("$1")
      ;;
  esac
}

file="$(jq -r '.tool_input.file_path // empty')"
if [[ -n "$file" ]]; then
  [[ "$file" == "$root"/* ]] && add "$file"
elif [[ -f "$mark" ]]; then
  # `find -newer` compara fracciones de segundo; `-nt` en el Bash de macOS, no.
  while IFS= read -r -d '' changed; do
    [[ -f "$changed" && -n "$(find "$changed" -newer "$mark")" ]] && add "$root/$changed"
  done < <(git ls-files --modified --others --exclude-standard -z 2>/dev/null)
fi

((${#files[@]})) && "$prettier" --write --log-level silent --ignore-unknown "${files[@]}" >/dev/null 2>&1
renew_mark
exit 0
