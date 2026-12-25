import Database from 'better-sqlite3'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { migrateLocalDatabase } from '../../../scripts/local-init.mjs'

const NOW = '2026-09-14T08:00:00.000Z'
const MIGRATION = '0017_no_es_la_importada.sql'

let sqlite: Database.Database | undefined
let previousDir: string | undefined

afterEach(() => {
  sqlite?.close()
  if (previousDir) rmSync(previousDir, { recursive: true, force: true })
})

it('las compras a mano que ya había quedan contestadas y lo demás no cambia', () => {
  previousDir = mkdtempSync(join(tmpdir(), 'pre-no-importada-'))
  const migrationsDir = resolve(process.cwd(), 'migrations')
  for (const file of readdirSync(migrationsDir)) {
    if (file.endsWith('.sql') && file < MIGRATION) {
      copyFileSync(resolve(migrationsDir, file), join(previousDir, file))
    }
  }
  sqlite = new Database(':memory:')
  migrateLocalDatabase(sqlite, previousDir)
  sqlite.exec(`
    INSERT INTO users (id, email, created_at, updated_at)
      VALUES ('owner', 'owner@example.test', '${NOW}', '${NOW}');
    INSERT INTO accounts (id, user_id, name, kind, currency, opening_balance_minor, created_at, updated_at)
      VALUES ('broker', 'owner', 'Broker', 'investment', 'EUR', 0, '${NOW}', '${NOW}');
    INSERT INTO transactions (id, user_id, account_id, destination_account_id, type, date,
        amount_minor, currency, created_at, updated_at)
      VALUES
        ('a-mano', 'owner', 'broker', 'broker', 'investment', '2026-08-14', 1500, 'EUR', '${NOW}', '${NOW}'),
        ('gasto', 'owner', 'broker', NULL, 'expense', '2026-08-14', 1500, 'EUR', '${NOW}', '${NOW}'),
        ('importada', 'owner', 'broker', 'broker', 'investment', '2026-08-14', 1500, 'EUR', '${NOW}', '${NOW}');
    INSERT INTO integration_connections (id, user_id, provider, created_at, updated_at)
      VALUES ('conexion', 'owner', 'broker-x', '${NOW}', '${NOW}');
    INSERT INTO provider_operations (id, user_id, connection_id, provider, external_id,
        compatibility, compatibility_reason, created_at, updated_at)
      VALUES ('registro', 'owner', 'conexion', 'broker-x', 'ext', 'incompatible', 'x', '${NOW}', '${NOW}');
    INSERT INTO movement_links (id, user_id, provider, connection_id, provider_operation_id,
        transaction_id, linked_at, created_at, updated_at)
      VALUES ('vinculo', 'owner', 'broker-x', 'conexion', 'registro', 'importada', '${NOW}', '${NOW}', '${NOW}');
  `)
  const movements = 'SELECT * FROM transactions ORDER BY id'
  const before = sqlite.prepare(movements).all() as { id: string }[]

  migrateLocalDatabase(sqlite)

  expect(sqlite.prepare(movements).all()).toEqual(
    before.map((row) => ({ ...row, not_imported: Number(row.id === 'a-mano') })),
  )
})
