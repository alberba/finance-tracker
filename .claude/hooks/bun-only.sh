#!/usr/bin/env bash
# PreToolUse (Bash): el repo usa bun desde #543. Un `pnpm`/`npm` instala un segundo árbol
# (node_modules/.pnpm, package-lock.json) que rompe los parches de patchedDependencies, y los
# agentes lo seguían lanzando por costumbre. Rechaza la llamada y nombra el equivalente.
command="$(jq -r '.tool_input.command // empty')"
if [[ "$command" =~ (^|[;&|\(\`]|\$\(|[[:space:]]then|[[:space:]]do)[[:space:]]*(pnpm|npm|npx)[[:space:]] ]]; then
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
