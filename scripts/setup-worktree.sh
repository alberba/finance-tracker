#!/usr/bin/env bash
# Prepara un worktree recién creado (o el checkout principal) para dev y E2E.
# `.dev.vars` está en .gitignore, así que un worktree nuevo no lo tiene: sin él
# el fixture E2E no puede inyectar una identidad local. Sin las
# migraciones locales, `bun run dev` arranca contra una SQLite vacía.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
main_checkout="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"

node scripts/setup-local.mjs

if [[ ! -f .dev.vars ]]; then
  if [[ -f "$main_checkout/.dev.vars" && "$main_checkout" != "$PWD" ]]; then
    cp "$main_checkout/.dev.vars" .dev.vars
    echo "setup-worktree: .dev.vars copiado de $main_checkout"
  else
    cp .dev.vars.example .dev.vars
    echo "setup-worktree: .dev.vars creado desde .dev.vars.example (sin claves de mercado)"
  fi
fi

# El atajo de identidad de los tests en el servidor de desarrollo (src/middleware.ts).
ensure_var() {
  grep -q "^$1=" .dev.vars || { printf '%s=%s\n' "$1" "$2" >> .dev.vars; echo "setup-worktree: añadido $1"; }
}
ensure_var TEST_AUTH_ENABLED true
# Better Auth no arranca sin secreto; cada worktree tiene el suyo.
ensure_var BETTER_AUTH_SECRET "$(openssl rand -base64 32)"
# Cifra las credenciales de integraciones (Stock Events, Bitvavo); sin ella no se pueden guardar.
ensure_var DATA_ENCRYPTION_KEY "$(openssl rand -base64 32)"

# Better Auth valida el origen contra esta URL: la del puerto propio de este worktree.
node scripts/dev-worktree.mjs --sync-url

# La instalación falla a veces en un worktree nuevo («EEXIST… failed to link package», clonefile) y
# pasa al repetirla: un reintento evita empezar la sesión sin dependencias.
bun install --frozen-lockfile || {
  echo "setup-worktree: bun install ha fallado; se reintenta una vez"
  bun install --frozen-lockfile
}

bun run db:migrate:local >/dev/null
echo "setup-worktree: migraciones de la SQLite local aplicadas"
