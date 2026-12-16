import Database from 'better-sqlite3'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'

export function migrateLocalDatabase(sqlite, directory = resolve('migrations')) {
  sqlite.pragma('foreign_keys = ON')
  sqlite.pragma('journal_mode = WAL')
  sqlite.exec('CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)')
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort()
  // A database recorded with migrations that are no longer on disk (the
  // pre-#615 chain, replaced by the base migration) cannot be migrated by
  // applying files over it: recreating it locally, or marking production
  // by hand for the base, is the only way forward.
  const recorded = sqlite
    .prepare('SELECT name FROM local_migrations ORDER BY name')
    .all()
    .map((row) => row.name)
  const stale = recorded.filter((name) => !files.includes(name))
  if (stale.length > 0) {
    throw new Error(
      `local_migrations contiene migraciones que ya no existen (${stale.join(', ')}). ` +
        'Recrea la base local o, en producción, márcala a mano con la migración base ' +
        '(ver el runbook de #615 en docs/operations/self-hosting.md).',
    )
  }
  for (const name of files) {
    if (sqlite.prepare('SELECT name FROM local_migrations WHERE name = ?').get(name)) continue
    // SQLite ignores `PRAGMA foreign_keys` inside a transaction, so the
    // `foreign_keys=OFF` at the top of a table-rebuild migration does nothing
    // there: the DROP TABLE of the old parent then fails on any row that
    // references it. Switch it off around the transaction instead and check the
    // result before committing (https://sqlite.org/lang_altertable.html#otheralter).
    sqlite.pragma('foreign_keys = OFF')
    try {
      sqlite.transaction(() => {
        sqlite.exec(readFileSync(resolve(directory, name), 'utf8'))
        const violations = sqlite.pragma('foreign_key_check')
        if (violations.length > 0) {
          throw new Error(
            `La migración ${name} deja ${violations.length} filas que violan una clave foránea.`,
          )
        }
        sqlite.prepare('INSERT INTO local_migrations VALUES (?)').run(name)
      })()
    } finally {
      sqlite.pragma('foreign_keys = ON')
    }
  }
  sqlite.exec(
    'CREATE TABLE IF NOT EXISTS app_state (id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0)',
  )
}

export async function provisionLocalAdministrator(sqlite, email, password) {
  if (!email || !password || password.length < 12) {
    throw new Error(
      'LOCAL_ADMIN_EMAIL y LOCAL_ADMIN_PASSWORD (mínimo 12 caracteres) son obligatorios.',
    )
  }
  email = email.trim().toLowerCase()
  if (sqlite.prepare('SELECT id FROM auth_user WHERE email = ?').get(email)) return
  const hash = await hashPassword(password)
  const id = randomUUID()
  const now = Date.now()
  sqlite.transaction(() => {
    sqlite
      .prepare(
        'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        id,
        email,
        'Administrador local',
        new Date(now).toISOString(),
        new Date(now).toISOString(),
      )
    sqlite
      .prepare(
        'INSERT INTO auth_user (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      )
      .run(id, 'Administrador local', email, now, now)
    sqlite
      .prepare(
        'INSERT INTO auth_account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(randomUUID(), id, 'credential', id, hash, now, now)
    sqlite.prepare('INSERT INTO auth_admission (user_id, created_at) VALUES (?, ?)').run(id, now)
    sqlite.prepare('INSERT INTO auth_role (user_id, role) VALUES (?, ?)').run(id, 'admin')
  })()
}

if (process.argv[1] && resolve(process.argv[1]) === resolve('scripts/local-init.mjs')) {
  const path = process.env.SQLITE_PATH ?? '.data/finance.sqlite'
  mkdirSync(dirname(path), { recursive: true })
  const sqlite = new Database(path)
  try {
    migrateLocalDatabase(sqlite)
    // `--migrate-only` (bun run db:migrate:local): the developer's database, whose
    // account comes from `bun run dev:account`.
    if (!process.argv.includes('--migrate-only')) {
      await provisionLocalAdministrator(
        sqlite,
        process.env.LOCAL_ADMIN_EMAIL,
        process.env.LOCAL_ADMIN_PASSWORD,
      )
    }
    console.log('Base de datos local preparada.')
  } finally {
    sqlite.close()
  }
}
