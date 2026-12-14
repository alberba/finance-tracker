#!/usr/bin/env bash
# PreToolUse (Bash): el repo usa bun desde #543. Un `pnpm`/`npm` instala un segundo árbol
# (node_modules/.pnpm, package-lock.json) que rompe los parches de patchedDependencies, y los
# agentes lo seguían lanzando por costumbre. Rechaza la llamada y nombra el equivalente.
#
# Solo cuenta lo que se ejecuta, evaluado por segmentos (separados por ; && || | & ( ) ` o un
# salto de línea): fuera el texto entre comillas y el cuerpo de los heredocs, pero el escaneo
# se retoma tras el terminador del heredoc. En cada segmento manda la primera palabra tras
# quitar prefijos (sudo, time, command…, keywords de control y asignaciones de entorno), así
# que `sudo pnpm …`, un `pnpm` a final de línea y la excepción de `npm view` acotada a su
# propio segmento (`npm view react; pnpm add …` sí bloquea) funcionan. Es una heurística para
# hábitos del agente, no una frontera de seguridad: `bash -c 'pnpm …'` no se ve porque el
# texto entre comillas se descarta antes.
command="$(jq -r '.tool_input.command // empty')"

# Fuera el cuerpo de los heredocs (hasta su terminador, inclusive): mencionar pnpm en un
# fichero que se escribe no es ejecutarlo, pero lo que siga al terminador sí puede serlo.
command="$(printf '%s\n' "$command" | perl -ne '
  if ($in_here) { $in_here = 0 if /^\s*\Q$delim\E\s*$/; next }
  if (/<<(-?)(?!<)\s*["\x27]?([A-Za-z_][A-Za-z0-9_]*)/) { $delim = $2; $in_here = 1 }
  print;
')"
# Fuera el texto entre comillas (`grep "pnpm\|npx"` no ejecuta nada).
command="$(printf '%s\n' "$command" | perl -0777 -pe 's/\x27[^\x27]*\x27//g; s/"(?:[^"\\]|\\.)*"//gs')"
# Un segmento por invocación posible: partes tras separadores y subcomandos.
segments="$(printf '%s\n' "$command" | perl -pe 's/[;|&()`]/\n/g')"

block() {
  local tool="$1" hint
  case "$tool" in
    npx) hint='bunx <binario>' ;;
    *) hint='bun run <script> (scripts de package.json), bunx <binario>, bun install --frozen-lockfile' ;;
  esac
  echo "Este repo usa bun, no $tool. Usa: $hint. Nunca \`bun test\` (es el runner de Bun); los tests son \`bun run test\`." >&2
  exit 2
}

while IFS= read -r segment; do
  segment="${segment#"${segment%%[![:space:]]*}"}"
  [[ -n "$segment" ]] || continue

  # Quita prefijos hasta quedarse con la palabra que manda en el segmento.
  after_prefix=0
  while [[ -n "$segment" ]]; do
    [[ "$segment" =~ ^[^[:space:]]+[[:space:]]*(.*)$ ]] || break
    first="${segment%%[[:space:]]*}"
    rest="${BASH_REMATCH[1]}"
    case "$first" in
      if | then | do | else | elif | while | until | '!' | '{')
        segment="$rest" ;;
      sudo | time | command | builtin | exec | nohup)
        segment="$rest"
        after_prefix=1 ;;
      -*)
        # Flags del prefijo (`sudo -E …`, `time -p …`); sin prefijo previo no se tocan.
        [[ "$after_prefix" == 1 ]] || break
        segment="$rest" ;;
      [A-Za-z_]*=*)
        segment="$rest"
        after_prefix=0 ;;
      *)
        break ;;
    esac
  done

  [[ "$segment" =~ ^(pnpm|npm|npx)([[:space:]]+|$) ]] || continue
  tool="${BASH_REMATCH[1]}"
  # Consultar el registro no instala nada: la excepción vale solo para este segmento.
  if [[ "$tool" == npm && "$segment" =~ ^npm[[:space:]]+(view|info|show)([[:space:]]+|$) ]]; then
    continue
  fi
  block "$tool"
done <<<"$segments"
exit 0
