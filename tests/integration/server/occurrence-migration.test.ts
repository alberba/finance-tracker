import Database from 'better-sqlite3'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateLocalDatabase } from '../../../scripts/local-init.mjs'

/**
 * #656: la migración 0007 convierte `pending_movements` en ocurrencias con
 * clave natural única y enlace al Movimiento:
 * - deduplica por `(user_id, recurring_rule_id, due_date)` con prioridad
 *   determinista (cumplida con Movimiento válido primero),
 * - limpia `transaction_id` colgantes o repetidos entre ocurrencias,
 * - normaliza estados desconocidos y crea los índices únicos y FKs que impiden
 *   nuevos duplicados/enlaces colgando.
 */

const NOW = '2026-02-10T00:00:00.000Z'
const MIGRATION = '0007_ocurrencias_identidad_historial.sql'

let sqlite: Database.Database | undefined
let preMigrationDir: string | undefined

afterEach(() => {
  sqlite?.close()
  sqlite = undefined
  if (preMigrationDir) rmSync(preMigrationDir, { recursive: true, force: true })
  preMigrationDir = undefined
})

function seedBeforeMigration(db: Database.Database) {
  db.prepare(
    'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)',
  ).run('owner', 'owner@example.test', NOW, NOW)
  db.prepare(
    `INSERT INTO accounts (id, user_id, name, kind, currency, opening_balance_minor, created_at, updated_at, version)
     VALUES ('cash', 'owner', 'Cuenta', 'cash', 'EUR', 0, ?, ?, 1)`,
  ).run(NOW, NOW)
  db.prepare(
    `INSERT INTO recurring_rules
       (id, user_id, name, type, account_id, category_id, amount_minor, currency,
        frequency, next_run_date, status, created_at, updated_at, version, interval, start_date)
     VALUES ('rule-1', 'owner', 'Alquiler', 'expense', 'cash', NULL, 90000, 'EUR',
             'monthly', '2026-04-01', 'active', ?, ?, 1, 1, '2026-01-01')`,
  ).run(NOW, NOW)
  for (const id of ['tx-valid', 'tx-shared']) {
    db.prepare(
      `INSERT INTO transactions
         (id, user_id, account_id, type, date, amount_minor, currency, created_at, updated_at, version)
       VALUES (?, 'owner', 'cash', 'expense', '2026-04-01', -90000, 'EUR', ?, ?, 1)`,
    ).run(id, NOW, NOW)
  }
  const pending = (
    id: string,
    options: {
      ruleId?: string | null
      dueDate?: string
      status?: string
      transactionId?: string | null
      createdAt?: string
    } = {},
  ) => {
    db.prepare(
      `INSERT INTO pending_movements
         (id, user_id, recurring_rule_id, account_id, category_id, amount_minor, currency,
          due_date, status, created_at, updated_at, version, type, description, transaction_id)
       VALUES (?, 'owner', ?, 'cash', NULL, 90000, 'EUR', ?, ?, ?, ?, 1, 'expense', 'Alquiler', ?)`,
    ).run(
      id,
      options.ruleId === undefined ? 'rule-1' : options.ruleId,
      options.dueDate ?? '2026-04-01',
      options.status ?? 'pending',
      options.createdAt ?? NOW,
      NOW,
      options.transactionId ?? null,
    )
  }

  // Duplicados de la misma clave natural: gana la cumplida con Movimiento
  // válido aunque exista una cumplida colgante más antigua y una pendiente.
  pending('dup-pending', { status: 'pending', createdAt: '2026-02-01T00:00:00.000Z' })
  pending('dup-confirmed-dangling', {
    status: 'confirmed',
    transactionId: 'missing-tx',
    createdAt: '2026-01-01T00:00:00.000Z',
  })
  pending('dup-confirmed-valid', {
    status: 'confirmed',
    transactionId: 'tx-valid',
    createdAt: '2026-02-05T00:00:00.000Z',
  })

  // Dos ocurrencias distintas apuntando al mismo Movimiento: solo la más
  // antigua conserva el vínculo.
  pending('tx-dup-a', {
    dueDate: '2026-05-01',
    status: 'confirmed',
    transactionId: 'tx-shared',
    createdAt: '2026-02-03T00:00:00.000Z',
  })
  pending('tx-dup-b', {
    dueDate: '2026-06-01',
    status: 'confirmed',
    transactionId: 'tx-shared',
    createdAt: '2026-02-04T00:00:00.000Z',
  })

  // Ocurrencia histórica con enlace colgante y estado desconocido.
  pending('dangling-confirmed', {
    dueDate: '2026-07-01',
    status: 'confirmed',
    transactionId: 'missing-tx',
  })
  pending('weird-status', { dueDate: '2026-08-01', status: 'unknown-state' })
}

describe('migración de ocurrencias (#656)', () => {
  it('deduplica por clave natural, limpia enlaces y crea índices y FKs', () => {
    preMigrationDir = mkdtempSync(join(tmpdir(), 'pre-656-'))
    const migrationsDir = resolve(process.cwd(), 'migrations')
    for (const file of readdirSync(migrationsDir).filter(
      (name) => name.endsWith('.sql') && name < MIGRATION,
    )) {
      copyFileSync(resolve(migrationsDir, file), join(preMigrationDir, file))
    }

    sqlite = new Database(':memory:')
    migrateLocalDatabase(sqlite, preMigrationDir)
    seedBeforeMigration(sqlite)

    migrateLocalDatabase(sqlite)

    const rows = sqlite
      .prepare(
        'SELECT id, recurring_rule_id, due_date, status, transaction_id, rule_snapshot FROM pending_movements',
      )
      .all() as Array<Record<string, unknown>>
    const byId = Object.fromEntries(rows.map((row) => [String(row.id), row]))
    expect(rows.map((row) => row.id).sort()).toEqual([
      'dangling-confirmed',
      'dup-confirmed-valid',
      'tx-dup-a',
      'tx-dup-b',
      'weird-status',
    ])
    expect(byId['dup-confirmed-valid']).toMatchObject({
      recurring_rule_id: 'rule-1',
      due_date: '2026-04-01',
      status: 'confirmed',
      transaction_id: 'tx-valid',
    })
    expect(JSON.parse(String(byId['dup-confirmed-valid'].rule_snapshot))).toMatchObject({
      id: 'rule-1',
      name: 'Alquiler',
      frequency: 'monthly',
    })
    expect(byId['tx-dup-a']).toMatchObject({ transaction_id: 'tx-shared' })
    expect(byId['tx-dup-b']).toMatchObject({ transaction_id: null })
    expect(byId['dangling-confirmed']).toMatchObject({
      status: 'confirmed',
      transaction_id: null,
    })
    expect(byId['weird-status']).toMatchObject({ status: 'pending' })
    expect(sqlite.pragma('foreign_key_check')).toEqual([])

    // Los índices únicos impiden volver a duplicar clave natural o vínculo.
    const insert = sqlite.prepare(
      `INSERT INTO pending_movements
         (id, user_id, recurring_rule_id, account_id, amount_minor, currency,
          due_date, status, created_at, updated_at)
       VALUES (?, 'owner', 'rule-1', 'cash', 90000, 'EUR', '2026-04-01', 'pending', ?, ?)`,
    )
    expect(() => insert.run('duplicate-again', NOW, NOW)).toThrow(/unique/i)

    const insertLinked = sqlite.prepare(
      `INSERT INTO pending_movements
         (id, user_id, recurring_rule_id, account_id, amount_minor, currency,
          due_date, status, created_at, updated_at, transaction_id)
       VALUES (?, 'owner', 'rule-1', 'cash', 90000, 'EUR', '2026-09-01', 'confirmed', ?, ?, 'tx-valid')`,
    )
    expect(() => insertLinked.run('linked-again', NOW, NOW)).toThrow(/unique/i)

    // La aplicación repetida es un no-op registrado y no altera las filas.
    migrateLocalDatabase(sqlite)
    expect(
      JSON.stringify(
        sqlite
          .prepare(
            'SELECT id, recurring_rule_id, due_date, status, transaction_id, rule_snapshot FROM pending_movements ORDER BY id',
          )
          .all(),
      ),
    ).toBe(JSON.stringify([...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)))))
    expect(
      sqlite.prepare('SELECT name FROM local_migrations WHERE name = ?').all(MIGRATION),
    ).toEqual([{ name: MIGRATION }])
  })
})
