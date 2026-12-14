#!/usr/bin/env bash
# PostToolUse (Edit|Write): formatea con Prettier el fichero que el agente acaba de tocar. Sin esto,
# lint fallaba por formato al final del trabajo (33 veces en 20 sesiones) y cada arreglo era otra
# vuelta de prettier --write + lint. Un fichero que aún no parsea se deja tal cual, sin error.
file="$(jq -r '.tool_input.file_path // empty')"
root="${CLAUDE_PROJECT_DIR:-$PWD}"
[[ -n "$file" && -f "$file" && "$file" == "$root"/* ]] || exit 0
case "$file" in
  */node_modules/* | */.scratch/* | */.data/*) exit 0 ;;
  *.ts | *.mts | *.js | *.mjs | *.vue | *.astro | *.css | *.md | *.json | *.yml | *.yaml) ;;
  *) exit 0 ;;
esac
prettier="$root/node_modules/.bin/prettier"
[[ -x "$prettier" ]] || exit 0
cd "$root" && "$prettier" --write --log-level silent --ignore-unknown "$file" >/dev/null 2>&1
exit 0
