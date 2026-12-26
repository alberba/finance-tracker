import Database from 'better-sqlite3'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { migrateLocalDatabase } from '../../../scripts/local-init.mjs'

const NOW = '2025-09-14T08:00:00.000Z'
const MIGRATION = '0018_ano_del_saldo_inicial.sql'

let sqlite: Database.Database | undefined
let previousDir: string | undefined

afterEach(() => {
  sqlite?.close()
  if (previousDir) rmSync(previousDir, { recursive: true, force: true })
})

it('el saldo inicial de las cuentas que ya había es de 2026 y lo demás no cambia', () => {
  previousDir = mkdtempSync(join(tmpdir(), 'pre-ano-del-saldo-'))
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
      VALUES
        ('banco', 'owner', 'Banco', 'cash', 'EUR', 100000, '${NOW}', '${NOW}'),
        ('fondo', 'owner', 'Fondo', 'investment', 'EUR', 0, '${NOW}', '${NOW}'),
        ('deuda', 'owner', 'Deuda', 'liability', 'EUR', 50000, '${NOW}', '${NOW}');
  `)
  const accounts = 'SELECT * FROM accounts ORDER BY id'
  const before = sqlite.prepare(accounts).all() as object[]

  migrateLocalDatabase(sqlite)

  expect(sqlite.prepare(accounts).all()).toEqual(
    before.map((row) => ({ ...row, opening_year: 2026 })),
  )
})
