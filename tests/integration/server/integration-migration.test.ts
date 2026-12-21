import Database from 'better-sqlite3'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateLocalDatabase } from '../../../scripts/local-init.mjs'

/**
 * #659: la migración 0005 añade las tablas genéricas de integraciones sobre
 * una base existente sin tocar sus filas, aplica idempotente y respeta los
 * índices únicos/FKs que necesita el modelo.
 */

const MIGRATION = '0005_integraciones_genericas.sql'
const NOW = '2026-06-15T10:00:00.000Z'

let sqlite: Database.Database | undefined
let preMigrationDir: string | undefined

afterEach(() => {
  sqlite?.close()
  sqlite = undefined
  if (preMigrationDir) rmSync(preMigrationDir, { recursive: true, force: true })
  preMigrationDir = undefined
})

function seedExistingData(db: Database.Database) {
  db.prepare(
    'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)',
  ).run('owner', 'owner@example.test', NOW, NOW)
  db.prepare(
    `INSERT INTO accounts (id, user_id, name, kind, currency, opening_balance_minor, created_at, updated_at, version)
     VALUES ('account-1', 'owner', 'Cuenta', 'cash', 'EUR', 0, ?, ?, 1)`,
  ).run(NOW, NOW)
  db.prepare(
    `INSERT INTO transactions
       (id, user_id, account_id, type, date, amount_minor, currency, created_at, updated_at, version)
     VALUES ('tx-1', 'owner', 'account-1', 'expense', '2026-06-14', -1000, 'EUR', ?, ?, 1)`,
  ).run(NOW, NOW)
}

function tableNames(db: Database.Database): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
  ).map((row) => row.name)
}

describe('migración de integraciones genéricas (#659)', () => {
  it('crea las tablas e índices sobre datos existentes y se reaplica sin cambios', () => {
    preMigrationDir = mkdtempSync(join(tmpdir(), 'pre-659-'))
    const migrationsDir = resolve(process.cwd(), 'migrations')
    for (const file of readdirSync(migrationsDir).filter(
      (name) => name.endsWith('.sql') && name < MIGRATION,
    )) {
      copyFileSync(resolve(migrationsDir, file), join(preMigrationDir, file))
    }

    sqlite = new Database(':memory:')
    migrateLocalDatabase(sqlite, preMigrationDir)
    seedExistingData(sqlite)

    migrateLocalDatabase(sqlite)

    expect(tableNames(sqlite)).toEqual(
      expect.arrayContaining(['integration_connections', 'provider_operations', 'movement_links']),
    )
    expect(sqlite.prepare('SELECT id, amount_minor FROM transactions').all()).toEqual([
      { id: 'tx-1', amount_minor: -1000 },
    ])

    sqlite
      .prepare(
        `INSERT INTO integration_connections
           (id, user_id, provider, account_id, created_at, updated_at)
         VALUES ('conn-1', 'owner', 'broker-x', 'account-1', ?, ?)`,
      )
      .run(NOW, NOW)
    sqlite
      .prepare(
        `INSERT INTO provider_operations
           (id, user_id, connection_id, provider, external_id, executed_at, time_zone, side,
            symbol, quantity, unit_price, fee, amount, currency, created_at, updated_at)
         VALUES ('op-1', 'owner', 'conn-1', 'broker-x', 'ext-1', ?, 'Europe/Madrid', 'buy',
                 'ABC', '2.5', '12.34', '0.5', '31.35', 'EUR', ?, ?)`,
      )
      .run(NOW, NOW, NOW)
    sqlite
      .prepare(
        `INSERT INTO movement_links
           (id, user_id, provider, connection_id, provider_operation_id, transaction_id, linked_at, created_at, updated_at)
         VALUES ('link-1', 'owner', 'broker-x', 'conn-1', 'op-1', 'tx-1', ?, ?, ?)`,
      )
      .run(NOW, NOW, NOW)

    expect(() =>
      sqlite!
        .prepare(
          `INSERT INTO provider_operations
             (id, user_id, connection_id, provider, external_id, executed_at, time_zone, side,
              symbol, quantity, unit_price, fee, amount, currency, created_at, updated_at)
           VALUES ('op-dup', 'owner', 'conn-1', 'broker-x', 'ext-1', ?, 'Europe/Madrid', 'buy',
                   'ABC', '2.5', '12.34', '0.5', '31.35', 'EUR', ?, ?)`,
        )
        .run(NOW, NOW, NOW),
    ).toThrow(/unique/i)
    expect(() => sqlite!.prepare('DELETE FROM accounts WHERE id = ?').run('account-1')).toThrow(
      /foreign key/i,
    )

    migrateLocalDatabase(sqlite)
    expect(sqlite.prepare('SELECT name FROM local_migrations ORDER BY name').all()).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: MIGRATION })]),
    )
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM provider_operations').get()).toEqual({
      count: 1,
    })
  })
})
