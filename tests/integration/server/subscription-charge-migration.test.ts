import Database from 'better-sqlite3'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { migrateLocalDatabase } from '../../../scripts/local-init.mjs'
import { runWithDb } from '../../../src/db/database'
import { createDb } from '../../../src/db/sqlite'
import { projectSyncState } from '../../../src/lib/client/state-projection'
import { parseSyncBootstrap } from '../../../src/lib/client/sync-read-model'
import { buildBootstrapPayload } from '../../../src/lib/server/bootstrap-payload'
import { materializeDueSubscriptions } from '../../../src/domain/subscriptions/schedule'

const NOW = '2026-09-14T08:00:00.000Z'
const MIGRATION = '0014_cargo_de_suscripcion.sql'

let sqlite: Database.Database | undefined
let previousDir: string | undefined

afterEach(() => {
  sqlite?.close()
  sqlite = undefined
  if (previousDir) rmSync(previousDir, { recursive: true, force: true })
  previousDir = undefined
})

it('la clave de los cargos conserva los movimientos guardados y no vuelve a cobrar ninguno', async () => {
  previousDir = mkdtempSync(join(tmpdir(), 'pre-cargo-'))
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
      VALUES ('cash', 'owner', 'Cuenta', 'cash', 'EUR', 0, '${NOW}', '${NOW}');
    INSERT INTO subscriptions (id, user_id, name, account_id, amount_minor, currency, start_date,
        next_charge_date, frequency, created_at, updated_at)
      VALUES ('netflix', 'owner', 'Netflix', 'cash', 1500, 'EUR', '2026-08-14', '2026-10-14',
        'monthly', '${NOW}', '${NOW}');
    INSERT INTO transactions (id, user_id, account_id, type, date, description, amount_minor,
        currency, created_at, updated_at)
      VALUES
        ('agosto', 'owner', 'cash', 'expense', '2026-08-14', 'Netflix', 1500, 'EUR', '${NOW}', '${NOW}'),
        ('septiembre', 'owner', 'cash', 'expense', '2026-09-14', 'Netflix', 1500, 'EUR', '${NOW}', '${NOW}'),
        ('duplicado', 'owner', 'cash', 'expense', '2026-09-14', 'Netflix', 1500, 'EUR', '${NOW}', '${NOW}');
  `)
  const movements = 'SELECT * FROM transactions ORDER BY id'
  const before = sqlite.prepare(movements).all() as object[]

  migrateLocalDatabase(sqlite)

  expect(sqlite.prepare(movements).all()).toEqual(
    before.map((row) => ({
      ...row,
      subscription_id: null,
      subscription_charge_date: null,
      not_imported: 0,
    })),
  )
  expect(sqlite.pragma('foreign_key_check')).toEqual([])

  // El primer arranque tras desplegar no cobra nada; el siguiente vencimiento, una vez.
  const payload = await runWithDb(createDb(sqlite), buildBootstrapPayload('owner'))
  const state = projectSyncState(parseSyncBootstrap(payload), 2026)
  expect(materializeDueSubscriptions(state, '2026-09-14').generatedCount).toBe(0)
  expect(materializeDueSubscriptions(state, '2026-10-14').generatedCount).toBe(1)
})
