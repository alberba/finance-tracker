import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import { availablePort, preferredPort, primaryCheckout } from './local-compose.mjs'

// `bun run dev:status`: dónde estoy y cómo veo la app. Los agentes lo descubrían a base de
// `git worktree list`, `lsof -i`, `ps` y `cat .dev.vars` en cada sesión, y confundían el servidor
// de otro worktree (otra SQLite) con el suyo. Solo lee: no arranca ni para nada.

// La SQLite local de este worktree (la de `bun run setup:worktree`); `SQLITE_PATH` la mueve,
// como en dev-account.
const LOCAL_DB = process.env.SQLITE_PATH ?? '.data/finance.sqlite'

/** The dev server Astro recorded for this checkout (`.astro/dev.json`), when its process lives. */
export function runningServer(lockFile = '.astro/dev.json', alive = processAlive) {
  if (!existsSync(lockFile)) return null
  try {
    const data = JSON.parse(readFileSync(lockFile, 'utf8'))
    return typeof data.pid === 'number' && alive(data.pid) ? data : null
  } catch {
    return null
  }
}

function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function authUrl() {
  if (!existsSync('.dev.vars')) return null
  return readFileSync('.dev.vars', 'utf8').match(/^BETTER_AUTH_URL=(.+)$/m)?.[1] ?? null
}

function localAccounts() {
  if (!existsSync(LOCAL_DB)) return null
  const sqlite = new Database(LOCAL_DB, { readonly: true })
  try {
    return sqlite
      .prepare('SELECT email FROM auth_user ORDER BY created_at')
      .all()
      .map((row) => row.email)
  } finally {
    sqlite.close()
  }
}

export async function devStatus() {
  const checkout = realpathSync(process.cwd())
  const main = primaryCheckout(checkout)
  const own = preferredPort(checkout, main)
  const branch = execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim()
  const lines = [
    `Worktree: ${checkout}${checkout === main ? ' (checkout principal)' : ''} · rama ${branch || '(detached)'}`,
  ]

  if (!existsSync('node_modules') || !existsSync('.dev.vars') || !existsSync(LOCAL_DB)) {
    lines.push(
      'Sin preparar: falta node_modules, .dev.vars o la SQLite local → bun run setup:worktree',
    )
    return lines
  }

  const server = runningServer()
  const auth = authUrl()
  if (server) {
    lines.push(`Servidor de este worktree: ${server.url} (pid ${server.pid}, log .astro/dev.log)`)
    if (auth && new URL(auth).port !== String(server.port))
      lines.push(
        `Aviso: BETTER_AUTH_URL=${auth} no es su puerto: el login dará 403. Reinicia bun run dev:worktree.`,
      )
  } else {
    const free = (await availablePort(own)) === own
    lines.push(
      `Servidor parado. Puerto propio ${own}${free ? '' : ' (ocupado por otro proceso: no es este worktree)'}: bun run dev:worktree`,
    )
  }

  const accounts = localAccounts() ?? []
  lines.push(
    accounts.length
      ? `Cuentas en la SQLite local: ${accounts.join(', ')}. Contraseña de dev:account: .data/dev-account-password`
      : 'Sin cuentas locales: bun run dev:account <correo> [export.json] crea una (o entra en /demo sin login).',
  )
  return lines
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  devStatus()
    .then((lines) => console.log(lines.join('\n')))
    .catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
}
