import Database from 'better-sqlite3'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findLocalD1 } from './dev-account.mjs'

// `bun run db:query "<sql>"`: consulta de solo lectura a la D1 local de este worktree (la de
// `bun run dev:worktree`). Los agentes buscaban a mano el .sqlite correcto entre los de miniflare
// y lanzaban sqlite3 o better-sqlite3 desde el scratchpad, donde no resuelve. Sin SQL, lista las
// tablas. La conexión es readonly: un UPDATE o DELETE falla.

function query(sqlite, sql) {
  const statement = sqlite.prepare(sql)
  return statement.reader ? statement.all() : statement.run()
}

function run([sql]) {
  const path = findLocalD1()
  if (!path) throw new Error('No hay D1 local: ejecuta bun run setup:worktree.')
  const sqlite = new Database(path, { readonly: true })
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
