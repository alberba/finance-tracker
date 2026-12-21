import Database from 'better-sqlite3'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { migrateLocalDatabase } from '../../../scripts/local-init.mjs'
import { createDb } from '../../../src/db/sqlite'
import { runWithDb } from '../../../src/db/database'
import * as accounts from '../../../src/db/repositories/accounts'
import * as integrations from '../../../src/db/repositories/integrations'
import * as transactions from '../../../src/db/repositories/transactions'
import * as credentials from '../../../src/db/repositories/integration-credentials'
import {
  configureBitvavo,
  confirmBitvavo,
  previewBitvavo,
} from '../../../src/lib/server/bitvavo/import'
import { runServer } from '../../../src/lib/server/runtime'
import fixture from '../../unit/fixtures/bitvavo-real-sanitized.json'

/**
 * #661: una base con el modelo Bitvavo anterior (conexión, operaciones
 * importadas/corregidas/enlazadas/omitidas, vista previa pendiente y una
 * desconexión previa) migra al modelo genérico sin perder ids de Movimiento,
 * campos locales, instrumento, cuenta, identidad externa ni resoluciones.
 * Las filas no convertibles se reportan y nunca se descartan en silencio.
 */

const MIGRATION = '0010_bitvavo_modelo_generico.sql'
const NOW = '2026-06-15T10:00:00.000Z'
const MS = Date.parse(NOW)
const ENV = { DATA_ENCRYPTION_KEY: btoa('a'.repeat(32)) }

let sqlite: Database.Database | undefined
let preMigrationDir: string | undefined

afterEach(() => {
  sqlite?.close()
  sqlite = undefined
  if (preMigrationDir) rmSync(preMigrationDir, { recursive: true, force: true })
  preMigrationDir = undefined
})

function remote(transactionId: string, options: { executedAt?: string } = {}) {
  return {
    provider: 'bitvavo',
    externalId: transactionId,
    executedAt: options.executedAt ?? '2020-01-01T00:00:00.000Z',
    timeZone: 'Europe/Madrid',
    date: (options.executedAt ?? '2020-01-01T00:00:00.000Z').slice(0, 10),
    time: '01:00:00',
    side: 'buy',
    symbol: 'BTC',
    quantity: '0.1',
    unitPrice: '100',
    fee: '0.18',
    cashAmount: '10.18',
    currency: 'EUR',
  }
}

function seedOldDatabase(db: Database.Database) {
  const user = db.prepare(
    'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)',
  )
  user.run('u1', 'u1@example.test', NOW, NOW)
  user.run('u2', 'u2@example.test', NOW, NOW)
  const account = db.prepare(
    `INSERT INTO accounts
       (id, user_id, name, kind, currency, opening_balance_minor, created_at, updated_at, version)
     VALUES (?, ?, ?, ?, 'EUR', 0, ?, ?, 1)`,
  )
  for (const [id, userId, name, kind] of [
    ['acc', 'u1', 'Bitvavo EUR', 'cash'],
    ['inv', 'u1', 'Crypto', 'investment'],
    ['acc2', 'u2', 'Bitvavo EUR', 'cash'],
    ['inv2', 'u2', 'Crypto', 'investment'],
  ] as const) {
    account.run(id, userId, name, kind, NOW, NOW)
  }
  db.prepare(
    `INSERT INTO categories (id, user_id, kind, name, sort_order, created_at, updated_at, version)
     VALUES ('cat', 'u1', 'investment', 'Inversión', 0, ?, ?, 1)`,
  ).run(NOW, NOW)
  db.prepare(
    `INSERT INTO market_instruments
       (id, symbol, normalized_symbol, market, provider, quote_symbol, name, asset_class, currency, created_at, updated_at)
     VALUES ('inst', 'BTC', 'BTC', 'cripto', NULL, NULL, NULL, 'crypto', 'EUR', ?, ?)`,
  ).run(NOW, NOW)
  db.prepare(
    `INSERT INTO user_instruments (id, user_id, instrument_id, created_at, updated_at, version)
     VALUES ('ui', 'u1', 'inst', ?, ?, 1)`,
  ).run(NOW, NOW)

  const tx = db.prepare(
    `INSERT INTO transactions
       (id, user_id, account_id, category_id, destination_account_id, type, date, description,
        amount_minor, currency, time, declared, accounting_month, external_id, remote_operation,
        created_at, updated_at, version)
     VALUES (?, ?, ?, ?, ?, 'investment', ?, ?, ?, 'EUR', ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const detail = db.prepare(
    `INSERT INTO investment_trade_details
       (id, user_id, transaction_id, instrument_id, side, quantity, unit_price, fee_minor, currency,
        created_at, updated_at)
     VALUES (?, ?, ?, 'inst', 'buy', ?, ?, 18, 'EUR', ?, ?)`,
  )
  // Imported movement with local metadata to preserve.
  tx.run(
    'tx-imported',
    'u1',
    'acc',
    'cat',
    'inv',
    '2020-01-01',
    'Mi compra',
    1018,
    '01:00:00',
    1,
    4,
    'e1',
    JSON.stringify(remote('e1')),
    NOW,
    NOW,
    2,
  )
  detail.run('det-1', 'u1', 'tx-imported', '0.1', '100', NOW, NOW)
  // Unlinked manual movement whose local fields must survive an explicit link.
  tx.run(
    'tx-manual',
    'u1',
    'acc',
    null,
    'inv',
    '2020-01-02',
    'Manual con notas',
    1018,
    '01:00:00',
    0,
    2,
    null,
    null,
    NOW,
    NOW,
    1,
  )
  detail.run('det-manual', 'u1', 'tx-manual', '0.1', '100', NOW, NOW)
  // A movement already linked to its external record before migration.
  tx.run(
    'tx-linked',
    'u1',
    'acc',
    null,
    'inv',
    '2020-01-06',
    'Enlazado con notas',
    1018,
    '01:00:00',
    0,
    3,
    'e7',
    JSON.stringify(remote('e7', { executedAt: '2020-01-06T00:00:00.000Z' })),
    NOW,
    NOW,
    1,
  )
  detail.run('det-linked', 'u1', 'tx-linked', '0.1', '100', NOW, NOW)
  // External identity with an invalid remote detail: kept as incompatible.
  tx.run(
    'tx-corrupt',
    'u1',
    'acc',
    null,
    'inv',
    '2020-01-03',
    'Corrupta',
    1018,
    '01:00:00',
    0,
    null,
    'bad-1',
    '{not-json',
    NOW,
    NOW,
    1,
  )
  detail.run('det-corrupt', 'u1', 'tx-corrupt', '0.1', '100', NOW, NOW)
  // Remote detail without any recoverable external identity: reported, not invented.
  tx.run(
    'tx-unmappable',
    'u1',
    'acc',
    null,
    'inv',
    '2020-01-04',
    'Sin identidad',
    1018,
    '01:00:00',
    0,
    null,
    null,
    '{"provider":"bitvavo"}',
    NOW,
    NOW,
    1,
  )
  detail.run('det-unmappable', 'u1', 'tx-unmappable', '0.1', '100', NOW, NOW)
  // A previously disconnected user: movement keeps its external identity, no connection row.
  const e6 = {
    ...remote('e6'),
    quantity: '0.00008878285',
    unitPrice: '76953',
    fee: '0.01789334395',
    cashAmount: '6.85',
  }
  tx.run(
    'tx-disconnected',
    'u2',
    'acc2',
    null,
    'inv2',
    '2020-01-01',
    'Compra 0.1 BTC',
    685,
    '01:00:00',
    0,
    null,
    'e6',
    JSON.stringify(e6),
    NOW,
    NOW,
    1,
  )
  detail.run('det-u2', 'u2', 'tx-disconnected', '0.00008878285', '76953', NOW, NOW)
  db.prepare("UPDATE investment_trade_details SET fee_minor = 2 WHERE id = 'det-u2'").run()

  db.prepare(
    `INSERT INTO bitvavo_connections
       (user_id, account_id, start_date, time_zone, cursor, version, lock_token, lock_until,
        last_attempt_at, last_attempt_status, last_error, last_success_at, last_counts, needs_attention)
     VALUES ('u1', 'acc', '2019-01-01', 'Europe/Madrid', ?, 3, NULL, 0, ?, 'warning', NULL, ?,
             '{"created":2,"updated":1,"unchanged":0,"skipped":1}', 0)`,
  ).run(Date.parse('2020-01-01T00:01:00.000Z'), MS, MS)
  db.prepare(
    `INSERT INTO bitvavo_skipped (user_id, external_id, executed_at, reason)
     VALUES ('u1', 'e3', '2020-01-03T10:00:00.000Z', 'Solo se importan compras y ventas.')`,
  ).run()
  const pendingPreview = {
    connectionVersion: 3,
    id: 'prev-pending',
    accountId: 'acc',
    from: Date.parse('2019-12-31T00:00:00.000Z'),
    to: MS,
    timeZone: 'Europe/Madrid',
    operations: [
      {
        ...remote('e4', { executedAt: '2020-01-02T00:00:00.000Z' }),
        candidates: [{ id: 'tx-manual', description: 'Manual con notas', date: '2020-01-02' }],
        alreadyImported: false,
      },
    ],
    incompatible: [
      {
        externalId: 'e5',
        executedAt: '2020-01-05T00:00:00.000Z',
        reason: 'Tipo «Depósito»: solo se importan compras y ventas.',
      },
    ],
  }
  db.prepare(
    `INSERT INTO bitvavo_previews (id, user_id, preview, status, resolutions, created_at)
     VALUES ('prev-pending', 'u1', ?, 'pending', ?, ?)`,
  ).run(
    JSON.stringify(pendingPreview),
    // Persisted resolution with reversed JSON key order to exercise canonical comparison.
    '[{"transactionId":"tx-manual","externalId":"e4"}]',
    MS,
  )
  db.prepare(
    `INSERT INTO bitvavo_previews (id, user_id, preview, status, resolutions, created_at)
     VALUES ('prev-broken', 'u1', '{broken', 'pending', NULL, ?)`,
  ).run(MS)
}

function migratedDb() {
  preMigrationDir = mkdtempSync(join(tmpdir(), 'pre-661-'))
  const migrationsDir = resolve(process.cwd(), 'migrations')
  for (const file of readdirSync(migrationsDir).filter(
    (name) => name.endsWith('.sql') && name < MIGRATION,
  )) {
    copyFileSync(resolve(migrationsDir, file), join(preMigrationDir, file))
  }
  sqlite = new Database(':memory:')
  migrateLocalDatabase(sqlite, preMigrationDir)
  seedOldDatabase(sqlite)
  migrateLocalDatabase(sqlite)
  return { sqlite, db: createDb(sqlite) }
}

describe('migración de Bitvavo al modelo genérico (#661)', () => {
  it('conserva conexión, movimientos, enlaces, omitidas y vista previa pendiente sin campos de proveedor', () => {
    const { sqlite: raw } = migratedDb()

    expect(raw.pragma('foreign_key_check')).toEqual([])
    expect(
      raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'bitvavo_%'")
        .all(),
    ).toEqual([])
    expect(
      (raw.prepare('PRAGMA table_info(transactions)').all() as Array<{ name: string }>).map(
        (column) => column.name,
      ),
    ).not.toEqual(expect.arrayContaining(['external_id', 'remote_operation']))

    const active = raw
      .prepare('SELECT * FROM integration_connections WHERE user_id = ?')
      .get('u1') as Record<string, unknown>
    expect(active).toMatchObject({
      id: 'bitvavo:u1',
      provider: 'bitvavo',
      account_id: 'acc',
      cursor: '2020-01-01T00:01:00.000Z',
      last_attempt_status: 'warning',
      last_success_at: NOW,
      version: 3,
    })
    expect(JSON.parse(String(active.settings))).toEqual({
      startDate: '2019-01-01',
      timeZone: 'Europe/Madrid',
    })
    expect(JSON.parse(String(active.last_counts))).toEqual({
      created: 2,
      updated: 1,
      unchanged: 0,
      skipped: 1,
    })

    const operations = raw
      .prepare('SELECT * FROM provider_operations WHERE user_id = ? ORDER BY external_id')
      .all('u1') as Array<Record<string, unknown>>
    expect(operations).toHaveLength(4)
    const byExternal = Object.fromEntries(
      operations.map((operation) => [operation.external_id, operation]),
    )
    expect(byExternal.e1).toMatchObject({
      connection_id: 'bitvavo:u1',
      provider: 'bitvavo',
      compatibility: 'compatible',
      side: 'buy',
      symbol: 'BTC',
      quantity: '0.1',
      unit_price: '100',
      fee: '0.18',
      amount: '10.18',
      currency: 'EUR',
      time_zone: 'Europe/Madrid',
      instrument_id: 'inst',
    })
    expect(byExternal.e3).toMatchObject({
      compatibility: 'incompatible',
      compatibility_reason: 'Solo se importan compras y ventas.',
      executed_at: '2020-01-03T10:00:00.000Z',
      side: null,
      symbol: null,
    })
    expect(byExternal['bad-1']).toMatchObject({
      compatibility: 'incompatible',
      compatibility_reason: 'Detalle remoto de Bitvavo no válido.',
    })
    expect(byExternal.e7).toMatchObject({ compatibility: 'compatible' })
    expect(byExternal.e6).toBeUndefined()

    const links = raw
      .prepare('SELECT * FROM movement_links WHERE user_id = ? ORDER BY transaction_id')
      .all('u1') as Array<Record<string, unknown>>
    expect(links.map((link) => [link.transaction_id, link.role, link.provider])).toEqual([
      ['tx-corrupt', 'origin', 'bitvavo'],
      ['tx-imported', 'origin', 'bitvavo'],
      ['tx-linked', 'origin', 'bitvavo'],
    ])
    expect(links.every((link) => link.connection_id === 'bitvavo:u1')).toBe(true)

    // Transaction ids and local metadata survive the table rebuild.
    const kept = raw
      .prepare(
        `SELECT id, description, category_id, declared, accounting_month, account_id,
                destination_account_id, amount_minor, time
         FROM transactions WHERE id = 'tx-imported'`,
      )
      .get()
    expect(kept).toEqual({
      id: 'tx-imported',
      description: 'Mi compra',
      category_id: 'cat',
      declared: 1,
      accounting_month: 4,
      account_id: 'acc',
      destination_account_id: 'inv',
      amount_minor: 1018,
      time: '01:00:00',
    })
    expect(
      raw
        .prepare(
          "SELECT instrument_id, quantity, unit_price FROM investment_trade_details WHERE transaction_id = 'tx-imported'",
        )
        .get(),
    ).toEqual({ instrument_id: 'inst', quantity: '0.1', unit_price: '100' })

    const previews = raw
      .prepare(
        'SELECT id, status, connection_version, resolutions, preview FROM integration_previews',
      )
      .all() as Array<Record<string, unknown>>
    expect(previews).toHaveLength(1)
    expect(previews[0]).toMatchObject({
      id: 'prev-pending',
      status: 'pending',
      connection_version: 3,
      resolutions: '[{"transactionId":"tx-manual","externalId":"e4"}]',
    })
    const migratedPreview = JSON.parse(String(previews[0].preview))
    expect(migratedPreview).toMatchObject({
      id: 'prev-pending',
      connectionId: 'bitvavo:u1',
      provider: 'bitvavo',
      accountId: 'acc',
    })
    expect(migratedPreview.operations).toMatchObject([
      {
        externalId: 'e4',
        compatibility: 'compatible',
        amount: '10.18',
        candidates: [{ id: 'tx-manual' }],
      },
      {
        externalId: 'e5',
        compatibility: 'incompatible',
        compatibilityReason: 'Tipo «Depósito»: solo se importan compras y ventas.',
      },
    ])

    // Unmappable and broken rows are reported, never silently discarded.
    const warnings = raw
      .prepare(
        "SELECT detail FROM integration_audit_events WHERE action = 'migrate' AND outcome = 'warning'",
      )
      .all() as Array<{ detail: string }>
    const details = warnings.map((row) => JSON.parse(row.detail))
    expect(details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'transactions',
          transactionId: 'tx-unmappable',
        }),
        expect.objectContaining({ source: 'bitvavo_previews', previewId: 'prev-broken' }),
      ]),
    )
    expect(
      raw.prepare("SELECT description FROM transactions WHERE id = 'tx-unmappable'").get(),
    ).toEqual({ description: 'Sin identidad' })
  })

  it('confirma la vista previa pendiente migrada con sus resoluciones y crea/omite lo previsto', async () => {
    const { sqlite: raw, db } = migratedDb()
    const confirmed = await runServer(
      db,
      confirmBitvavo('u1', 'prev-pending', [{ externalId: 'e4', transactionId: 'tx-manual' }]),
    )
    expect(confirmed.counts).toEqual({ created: 1, updated: 0, unchanged: 0, skipped: 1 })
    const manual = await runWithDb(db, transactions.get('u1', 'tx-manual'))
    expect(manual).toMatchObject({
      description: 'Manual con notas',
      accountId: 'acc',
      accountingMonth: 2,
      declared: false,
    })
    expect(
      await runWithDb(db, transactions.getTradeDetailByTransaction('u1', 'tx-manual')),
    ).toMatchObject({
      instrumentId: 'inst',
      side: 'buy',
      units: 0.1,
      unitPrice: 100,
    })
    const links = await runWithDb(db, integrations.listMovementLinksByUser('u1'))
    expect(links).toHaveLength(4)
    const manualLink = links.find((link) => link.transactionId === 'tx-manual')
    const operations = await runWithDb(
      db,
      integrations.listProviderOperationsByConnection('u1', 'bitvavo:u1'),
    )
    expect(manualLink?.providerOperationId).toBe(
      operations.find((op) => op.externalId === 'e4')?.id,
    )
    expect(operations.map((op) => [op.externalId, op.compatibility])).toEqual(
      expect.arrayContaining([
        ['e4', 'compatible'],
        ['e5', 'incompatible'],
      ]),
    )
    const e5 = operations.find((op) => op.externalId === 'e5')
    expect(e5?.compatibilityReason).toBe('Tipo «Depósito»: solo se importan compras y ventas.')
    expect(
      raw.prepare("SELECT status FROM integration_previews WHERE id = 'prev-pending'").get(),
    ).toEqual({
      status: 'complete',
    })
    expect(
      raw
        .prepare(
          "SELECT cursor, last_attempt_status FROM integration_connections WHERE id = 'bitvavo:u1'",
        )
        .get(),
    ).toEqual({
      cursor: '2020-01-05T00:00:00.000Z',
      last_attempt_status: 'warning',
    })
  })

  it('reconecta al usuario desconectado reconociendo su registro externo sin duplicar el movimiento', async () => {
    const { db } = migratedDb()
    const remoteItem = {
      ...fixture.transactions[0],
      transactionId: 'e6',
      executedAt: '2020-01-01T00:00:00.000Z',
    }
    const http: typeof fetch = async () =>
      Response.json({ items: [remoteItem], currentPage: 1, totalPages: 1 })
    await runServer(
      db,
      configureBitvavo('u2', ENV, {
        apiKey: 'key',
        apiSecret: 'secret',
        accountId: 'acc2',
        startDate: '2019-01-01',
        timeZone: 'Europe/Madrid',
      }),
      http,
    )
    const connection = await runWithDb(db, integrations.getConnection('u2', 'bitvavo:u2'))
    expect(connection).toMatchObject({
      settings: { startDate: '2019-01-01', timeZone: 'Europe/Madrid' },
    })
    expect(await runWithDb(db, credentials.getByProvider('u2', 'bitvavo', ENV))).toBeDefined()
    const preview = await runServer(db, previewBitvavo('u2', ENV), http)
    expect(preview.operations).toMatchObject([
      { externalId: 'e6', compatibility: 'compatible', alreadyImported: true },
    ])
    const confirmed = await runServer(db, confirmBitvavo('u2', preview.id, []), http)
    expect(confirmed.counts).toMatchObject({ created: 0, unchanged: 1 })
    expect(await runWithDb(db, transactions.listByUser('u2'))).toHaveLength(1)
    expect(await runWithDb(db, accounts.listByUser('u2'))).toHaveLength(2)
  })
})
