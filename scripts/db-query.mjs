import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// `bun run db:query "<sql>"`: consulta de solo lectura a la SQLite local de este worktree (la de
// `bun run dev:worktree`). Los agentes lanzaban sqlite3 o better-sqlite3 desde el scratchpad,
// donde el import no resuelve. Sin SQL, lista las tablas. La conexión es readonly: un UPDATE o
// DELETE falla.

// La de `bun run setup:worktree`; `SQLITE_PATH` la mueve, como en dev-account.
const LOCAL_DB = process.env.SQLITE_PATH ?? '.data/finance.sqlite'

function query(sqlite, sql) {
  const statement = sqlite.prepare(sql)
  return statement.reader ? statement.all() : statement.run()
}

function run([sql]) {
  if (!existsSync(LOCAL_DB)) throw new Error('No hay SQLite local: ejecuta bun run setup:worktree.')
  const sqlite = new Database(LOCAL_DB, { readonly: true })
  try {
    const rows = query(
      sqlite,
      sql ??
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name",
    )
    if (Array.isArray(rows) && rows.length > 0) console.table(rows)
    else console.log(Array.isArray(rows) ? 'Sin filas.' : rows)
  } finally {
    sqlite.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    run(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
