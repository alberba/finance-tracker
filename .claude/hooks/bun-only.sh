#!/usr/bin/env bash
# PreToolUse (Bash): el repo usa bun desde #543. Un `pnpm`/`npm` instala un segundo árbol
# (node_modules/.pnpm, package-lock.json) que rompe los parches de patchedDependencies, y los
# agentes lo seguían lanzando por costumbre. Rechaza la llamada y nombra el equivalente.
command="$(jq -r '.tool_input.command // empty')"
# Solo cuenta lo que se ejecuta: fuera el texto entre comillas (`grep "pnpm\|npx"`) y el cuerpo
# de los heredocs (un fichero o un script que se escribe y menciona pnpm).
command="$(printf '%s\n' "$command" | awk '{ print } /<</ { exit }' |
  perl -0777 -pe 's/\x27[^\x27]*\x27//g; s/"(?:[^"\\]|\\.)*"//gs')"
pattern=$'(^|[\n;&|(`]|\\$\\(|[[:space:]]then|[[:space:]]do)[[:space:]]*(pnpm|npm|npx)[[:space:]]'
if [[ "$command" =~ $pattern ]]; then
  tool="${BASH_REMATCH[2]}"
  # Consultar el registro no instala nada.
  [[ "$command" =~ npm[[:space:]]+(view|info|show)[[:space:]] ]] && exit 0
  case "$tool" in
    npx) hint='bunx <binario>' ;;
    *) hint='bun run <script> (scripts de package.json), bunx <binario>, bun install --frozen-lockfile' ;;
  esac
  echo "Este repo usa bun, no $tool. Usa: $hint. Nunca \`bun test\` (es el runner de Bun); los tests son \`bun run test\`." >&2
  exit 2
fi
exit 0
