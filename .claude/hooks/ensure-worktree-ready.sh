#!/usr/bin/env bash
# SessionStart: un worktree de T3 Code nace sin node_modules ni .dev.vars (están en .gitignore) y
# sin SQLite local, así que el primer `bun run check`, Prettier o Vitest del agente fallaba con
# «Cannot find package». Prepara el worktree si falta algo; si ya está listo no cuesta nada.
# Después imprime `bun run dev:status`. Lo que sale por stdout entra en el contexto de la sesión.
set -uo pipefail
cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" || exit 0
export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
command -v bun >/dev/null || exit 0

log=".data/agent-setup.log"
mkdir -p .data

if [[ ! -d node_modules || ! -f .dev.vars || ! -f .data/finance.sqlite ]]; then
  if bun run setup:worktree >"$log" 2>&1; then
    echo "Worktree preparado al empezar la sesión (bun run setup:worktree): dependencias, .dev.vars y SQLite local."
  else
    echo "bun run setup:worktree ha fallado al empezar la sesión; revisa $log antes de usar dev, tests o lint."
  fi
elif ! cmp -s bun.lock node_modules/.installed-bun.lock; then
  if bun install --frozen-lockfile >"$log" 2>&1; then
    echo "bun.lock había cambiado: dependencias reinstaladas al empezar la sesión."
  else
    echo "bun install --frozen-lockfile ha fallado al empezar la sesión; revisa $log."
  fi
fi

# Desde aquí, format-edited.sh formatea lo que cambie un comando de Bash.
.claude/hooks/format-edited.sh --mark

# Orientación: worktree, rama, servidor de este worktree y cómo entrar (bun run dev:status).
node scripts/dev-status.mjs 2>/dev/null
exit 0
