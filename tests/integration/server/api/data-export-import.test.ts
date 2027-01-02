import { getTableColumns, getTableName } from 'drizzle-orm'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AuthPrincipal } from '../../../../src/lib/server/auth/principal'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as transactionsRepository from '../../../../src/db/repositories/transactions'
import * as integrationCredentialsRepository from '../../../../src/db/repositories/integration-credentials'
import * as recurringRulesRepository from '../../../../src/db/repositories/recurring-rules'
import * as pendingMovementsRepository from '../../../../src/db/repositories/pending-movements'
import * as subscriptionsRepository from '../../../../src/db/repositories/subscriptions'
import * as budgetEntriesRepository from '../../../../src/db/repositories/budget-entries'
import { runWithDb } from '../../../../src/db/database'
import * as schema from '../../../../src/db/schema'
import { buildBootstrapPayload } from '../../../../src/lib/server/bootstrap-payload'
import { applySyncBatch } from '../../../../src/lib/server/sync/apply-command'
import { SYNC_ENTITY_TYPES } from '../../../../src/lib/server/sync/command-schemas'
import {
  READ_ONLY_ENTITY_REGISTRY,
  SYNC_ENTITY_REGISTRY,
} from '../../../../src/lib/server/sync/entity-registry'
import { parseSyncBootstrap } from '../../../../src/lib/client/sync-read-model'
import * as goalsRepository from '../../../../src/db/repositories/goals'
import * as wealthRepository from '../../../../src/db/repositories/wealth'
import * as contributionsRepository from '../../../../src/db/repositories/contributions'
import * as marketRepository from '../../../../src/db/repositories/market'
import * as integrationsRepository from '../../../../src/db/repositories/integrations'
import * as stockeventsSymbolMappingsRepository from '../../../../src/db/repositories/stockevents-symbol-mappings'
import * as stockeventsCashMappingsRepository from '../../../../src/db/repositories/stockevents-cash-mappings'
import * as syncRepository from '../../../../src/db/repositories/sync'
import * as userSettingsRepository from '../../../../src/db/repositories/user-settings'
import { createStatementRecorder, createTestDb, type TestDatabase } from '../setup'
import { seedUser } from '../repositories/fixtures'

let currentDb: TestDatabase['db']
vi.mock('../../../../src/db/client', () => ({
  getDb: () => currentDb,
}))

type Row = Record<string, unknown>

const NOW = '2026-04-03T10:00:00.000Z'

const VOLATILE_KEYS = new Set(['id', 'userId', 'createdAt', 'updatedAt', 'version', 'exportedAt'])

/**
 * An export with every server-minted id and timestamp removed and each
 * foreign key replaced by the name of the row it points at, so two exports
 * of the same data held by different users compare equal.
 */
function comparable(exported: Row): Row {
  const names = new Map<string, string>()
  for (const key of ['accounts', 'categories', 'recurringRules']) {
    for (const row of exported[key] as Row[]) names.set(String(row.id), String(row.name))
  }
  for (const row of (exported.transactions as Row[] | undefined) ?? []) {
    names.set(String(row.id), `${String(row.date)}:${String(row.type)}:${String(row.amount)}`)
  }
  for (const row of (exported.integrationConnections as Row[] | undefined) ?? []) {
    names.set(String(row.id), `conexión:${String(row.provider)}`)
  }
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(strip).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    }
    if (!value || typeof value !== 'object') return value
    const out: Row = {}
    for (const [key, field] of Object.entries(value as Row)) {
      if (VOLATILE_KEYS.has(key) || key === 'snapshotId' || key === 'contributionId') continue
      out[key] =
        [
          'accountId',
          'destinationAccountId',
          'categoryId',
          'recurringRuleId',
          'transactionId',
          'connectionId',
          'providerOperationId',
        ].includes(key) && typeof field === 'string'
          ? `→${names.get(field) ?? '?'}`
          : strip(field)
    }
    return out
  }
  return strip(exported) as Row
}

/**
 * One row in every collection the export carries, for the restore as a
 * whole: replace semantics, the collections outside the registry
 * (`instruments`, `twrLiquidityAccounts`, `stockeventsCashMappings`,
 * `settings`) and what no command carries (a Bitvavo movement's identity).
 * Each registry entity's fields are covered by its contract example
 * (`entity-contract.test.ts`, #630), not by filling them in here.
 */
async function seedFullDataset(db: TestDatabase['db'], userId: string): Promise<void> {
  const account = await runWithDb(
    db,
    accountsRepository.create(userId, {
      name: 'Broker',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 100,
      isArchived: true,
    }),
  )
  const category = await runWithDb(
    db,
    accountsRepository.createCategory(userId, {
      name: 'Ocio',
      kind: 'expense',
      sortOrder: 3,
      emoji: '🎬',
    }),
  )
  await runWithDb(
    db,
    accountsRepository.createTwrLiquidityAccount(userId, {
      accountId: account.id,
      name: 'Liquidez',
    }),
  )
  const instrument = await runWithDb(
    db,
    marketRepository.createInstrument({
      symbol: 'VWCE',
      market: 'XETRA',
      type: 'etf',
      provider: 'test',
      quoteSymbol: 'VWCE.DE',
      currency: 'EUR',
    }),
  )
  await runWithDb(
    db,
    marketRepository.createUserInstrument(userId, {
      instrumentId: instrument.id,
    }),
  )
  const investmentMovement = await runWithDb(
    db,
    transactionsRepository.create(userId, {
      accountId: account.id,
      destinationAccountId: account.id,
      categoryId: category.id,
      type: 'investment',
      date: '2026-03-02',
      description: 'Compra',
      amount: -250.5,
      currency: 'EUR',
      time: '09:30',
      declared: true,
      accountingMonth: 4,
      operation: {
        instrumentId: instrument.id,
        side: 'buy',
        units: 2.5,
        unitPrice: 100,
        fee: 0.5,
      },
    }),
  )
  const connection = await runWithDb(
    db,
    integrationsRepository.createConnection(userId, {
      provider: 'broker-x',
      accountId: account.id,
      settings: { startDate: '2026-01-01', timeZone: 'Europe/Madrid' },
      cursor: '2026-03-02T08:30:00.000Z',
      lastAttemptAt: '2026-03-02T08:30:00.000Z',
      lastAttemptStatus: 'success',
      lastSuccessAt: '2026-03-02T08:30:00.000Z',
      lastCounts: { created: 1, updated: 0, unchanged: 0, skipped: 0 },
    }),
  )
  const providerOperation = await runWithDb(
    db,
    integrationsRepository.createProviderOperation(userId, {
      connectionId: connection.id,
      provider: connection.provider,
      externalId: 'ext-1',
      executedAt: '2026-03-02T08:30:00.000Z',
      timeZone: 'Europe/Madrid',
      side: 'buy',
      instrumentId: instrument.id,
      symbol: 'VWCE',
      quantity: '2.5',
      unitPrice: '100',
      fee: '0.5',
      amount: '250.5',
      currency: 'EUR',
    }),
  )
  await runWithDb(
    db,
    integrationsRepository.createMovementLink(userId, {
      provider: connection.provider,
      connectionId: connection.id,
      providerOperationId: providerOperation.id,
      transactionId: investmentMovement.id,
      role: 'origin',
      reason: 'Enlace de prueba',
      linkedAt: '2026-03-02T09:00:00.000Z',
    }),
  )
  await runWithDb(
    db,
    subscriptionsRepository.create(userId, {
      name: 'Cine',
      accountId: account.id,
      categoryId: category.id,
      amount: 9.99,
      currency: 'EUR',
      startDate: '2026-01-01',
      nextChargeDate: '2026-04-01',
      frequency: 'monthly',
      isActive: false,
    }),
  )
  const rule = await runWithDb(
    db,
    recurringRulesRepository.create(userId, {
      name: 'Aporte mensual',
      type: 'investment',
      accountId: account.id,
      destinationAccountId: account.id,
      categoryId: category.id,
      amount: 200,
      currency: 'EUR',
      frequency: 'monthly',
      interval: 2,
      startDate: '2026-01-05',
      endDate: '2027-01-05',
      lastExecutionDate: '2026-03-05',
      nextRunDate: '2026-05-05',
      instrumentId: instrument.id,
      side: 'buy',
      units: 2,
      unitPrice: 100,
      fee: 1,
      time: '10:00',
      status: 'paused',
    }),
  )
  await runWithDb(
    db,
    pendingMovementsRepository.create(userId, {
      recurringRuleId: rule.id,
      accountId: account.id,
      destinationAccountId: account.id,
      categoryId: category.id,
      amount: 200,
      currency: 'EUR',
      dueDate: '2026-05-05',
      accountingMonth: 6,
      type: 'investment',
      description: 'Aporte',
      instrumentId: instrument.id,
      side: 'buy',
      units: 2,
      unitPrice: 100,
      fee: 1,
      time: '10:00',
      transactionId: investmentMovement.id,
      status: 'confirmed',
    }),
  )
  await runWithDb(
    db,
    budgetEntriesRepository.create(userId, {
      categoryId: category.id,
      year: 2026,
      month: 4,
      amount: 50,
      currency: 'EUR',
    }),
  )
  const savingCategory = await runWithDb(
    db,
    accountsRepository.createCategory(userId, {
      name: 'Fondo de emergencia',
      kind: 'saving',
    }),
  )
  const origin = await runWithDb(
    db,
    accountsRepository.create(userId, {
      name: 'Corriente',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 1000,
      openingYear: 2024,
    }),
  )
  const destination = await runWithDb(
    db,
    accountsRepository.create(userId, {
      name: 'Hucha',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  await runWithDb(
    db,
    transactionsRepository.create(userId, {
      accountId: origin.id,
      destinationAccountId: destination.id,
      categoryId: savingCategory.id,
      type: 'saving',
      date: '2026-03-03',
      description: 'Ahorro',
      amount: 150,
      currency: 'EUR',
    }),
  )
  // A prior-year movement: the export is never year-filtered, so it must
  // survive export → import → export along with this year's rows.
  await runWithDb(
    db,
    transactionsRepository.create(userId, {
      accountId: account.id,
      categoryId: category.id,
      type: 'expense',
      date: '2025-12-31',
      amount: -7.5,
      currency: 'EUR',
    }),
  )
  const savingRule = await runWithDb(
    db,
    recurringRulesRepository.create(userId, {
      name: 'Ahorro mensual',
      type: 'saving',
      accountId: origin.id,
      destinationAccountId: destination.id,
      categoryId: savingCategory.id,
      amount: 100,
      currency: 'EUR',
      frequency: 'monthly',
    }),
  )
  await runWithDb(
    db,
    pendingMovementsRepository.create(userId, {
      recurringRuleId: savingRule.id,
      accountId: origin.id,
      destinationAccountId: destination.id,
      categoryId: savingCategory.id,
      amount: 100,
      currency: 'EUR',
      dueDate: '2026-05-05',
      type: 'saving',
      description: 'Ahorro',
    }),
  )
  await runWithDb(
    db,
    goalsRepository.create(userId, {
      key: 'saving:emergencia',
      categoryId: savingCategory.id,
      name: 'Colchón',
      targetAmount: 3000,
      targetYear: 2027,
      targetMonth: 6,
      monthlyAmount: 125.5,
      currency: 'EUR',
    }),
  )
  await runWithDb(
    db,
    goalsRepository.create(userId, {
      key: 'fire',
      name: 'Independencia',
      targetYear: 2040,
      targetAmount: 500000,
      currency: 'EUR',
    }),
  )
  const snapshot = await runWithDb(
    db,
    wealthRepository.create(userId, {
      snapshotDate: '2026-03-31',
      year: 2026,
      month: 3,
    }),
  )
  await runWithDb(
    db,
    wealthRepository.createBalance(userId, {
      snapshotId: snapshot.id,
      accountId: account.id,
      balance: 1234.56,
      currency: 'EUR',
    }),
  )
  const contribution = await runWithDb(
    db,
    contributionsRepository.create(userId, {
      date: '2026-03-10',
      amount: 300,
      currency: 'EUR',
      portfolioDate: '2026-03-09',
      portfolioValue: 10000,
      flow: 300,
    }),
  )
  await runWithDb(
    db,
    contributionsRepository.createAllocation(userId, {
      contributionId: contribution.id,
      accountId: account.id,
      amount: 300,
      currency: 'EUR',
    }),
  )
  await runWithDb(
    db,
    stockeventsSymbolMappingsRepository.create(userId, {
      categoryId: category.id,
      stockeventsSymbol: 'VWCE.DE',
      sync: true,
      watchlistId: 'wl-1',
      hidden: true,
    }),
  )
  await runWithDb(
    db,
    stockeventsCashMappingsRepository.upsertMapping(userId, {
      accountId: account.id,
      watchlistId: 'wl-1',
    }),
  )
  await runWithDb(
    db,
    stockeventsCashMappingsRepository.upsertSyncEntry(userId, {
      contributionDate: '2026-03-10',
      accountId: account.id,
      watchlistId: 'wl-1',
      syncedAmount: 300,
      currency: 'EUR',
    }),
  )
  await runWithDb(
    db,
    userSettingsRepository.create(userId, {
      onboardingPresented: true,
      onboardingDismissed: true,
      onboardingCompleted: true,
      onboardingStep: 6,
      currency: 'EUR',
      locale: 'es-ES',
      theme: 'dark',
      dashboardLayout: { version: 1, items: [{ id: 'goals', col: 0, row: 0, w: 2, h: 3 }] },
      stockeventsEnabled: true,
      stockeventsTradesToCash: false,
    }),
  )
}

/** The user's bootstrap as a device receives and decodes it; throws when a row is unreadable. */
async function loadBootstrap(db: TestDatabase['db'], userId: string) {
  const payload = await runWithDb(db, buildBootstrapPayload(userId))
  return parseSyncBootstrap(JSON.parse(JSON.stringify(payload)))
}

function postJson(url: string, body: unknown): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('GET /api/data/export + POST /api/data/import', () => {
  let testDb: TestDatabase
  let principal: AuthPrincipal

  beforeEach(async () => {
    testDb = createTestDb()
    currentDb = testDb.db
    const user = await seedUser(testDb.db, 'export-user@example.com')
    principal = {
      userId: user.id,
      email: user.email,
      provider: 'better-auth',
      subject: 'sub-1',
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    testDb.close()
  })

  it('returns 401 without a principal', async () => {
    const { GET } = await import('../../../../src/pages/api/data/export')
    const response = await GET({ locals: {} } as never)
    expect(response.status).toBe(401)
  })

  it.each([
    ['un lado desconocido (#623)', { side: 'hold' }, 'lado de operación desconocido'],
    [
      'un cambio que se queda en cero (#694)',
      { exchange: { currency: 'USD', rate: 1e-14, shownIn: 'base' } },
      'cambio de divisa no válido',
    ],
    [
      'un cambio hacia su propia moneda (#694)',
      { exchange: { currency: 'EUR', rate: 1.1, shownIn: 'base' } },
      'cambio de divisa no válido',
    ],
  ])(
    'rechaza la copia entera cuando una operación trae %s, sin importar nada',
    async (_, invalid, reason) => {
      const { POST } = await import('../../../../src/pages/api/data/import')
      const url = new URL('https://example.test/api/data/import')
      const response = await POST({
        request: postJson(url.href, {
          accounts: [
            { id: 'cash-1', name: 'Efectivo', kind: 'cash', currency: 'EUR', openingBalance: 0 },
            {
              id: 'inv-1',
              name: 'Inversión',
              kind: 'investment',
              currency: 'EUR',
              openingBalance: 0,
            },
          ],
          instruments: [
            { id: 'cat-1', symbol: 'VWCE', market: 'XETRA', type: 'etf', currency: 'EUR' },
          ],
          transactions: [
            {
              id: 'tx-bad',
              accountId: 'cash-1',
              destinationAccountId: 'inv-1',
              type: 'investment',
              date: '2026-03-02',
              amount: -100,
              currency: 'EUR',
              operation: {
                instrumentId: 'cat-1',
                side: 'buy',
                units: 1,
                unitPrice: 100,
                fee: 0,
                ...invalid,
              },
            },
          ],
        }),
        locals: { principal },
        url,
      } as never)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({
        error: expect.stringContaining(reason),
      })
      expect(await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId))).toEqual(
        [],
      )
      expect(
        await runWithDb(testDb.db, transactionsRepository.listByUser(principal.userId)),
      ).toEqual([])
    },
  )

  describe('cada campo del bootstrap vuelve de la copia', () => {
    /** Written again by the restore, whose rows go past every version there was. */
    const RENEWED = new Set(['version', 'updatedAt', 'stockeventsImportedSince'])
    /** Only a goal's enters a figure; the movements are created again in the same order. */
    const keepsCreatedAt = (path: string) => path === 'goals'

    const TABLES: Record<string, SQLiteTable> = {
      ...Object.fromEntries(
        [...Object.values(SYNC_ENTITY_REGISTRY), ...Object.values(READ_ONLY_ENTITY_REGISTRY)].map(
          ({ collection, table }) => [collection, table],
        ),
      ),
      'transactions.tradeDetail': schema.investmentTradeDetails,
      'wealthSnapshots.balances': schema.snapshotBalances,
      'contributions.allocations': schema.contributionAllocations,
      instruments: schema.marketInstruments,
      'instruments.userInstrument': schema.userInstruments,
      twrLiquidityAccounts: schema.twrLiquidityAccounts,
      stockeventsCashMappings: schema.stockeventsCashMappings,
      settings: schema.userSettings,
    }

    const isRow = (value: unknown): value is Row =>
      Boolean(value) && typeof value === 'object' && typeof (value as Row).id === 'string'

    /** Every row of the bootstrap, nested ones too, under the path of its collection. */
    function rowsByPath(value: unknown, path: string, found: Record<string, Row[]> = {}) {
      for (const row of [value].flat().filter(isRow)) {
        ;(found[path] ??= []).push(row)
        for (const [key, field] of Object.entries(row)) rowsByPath(field, `${path}.${key}`, found)
      }
      return found
    }

    async function bootstrapOf(db: TestDatabase['db'], userId: string) {
      const payload = await runWithDb(db, buildBootstrapPayload(userId))
      const received = JSON.parse(JSON.stringify(payload)) as Row
      return Object.entries(received).reduce<Record<string, Row[]>>(
        (found, [name, value]) => rowsByPath(value, name, found),
        {},
      )
    }

    /** What the restore has to give back: ids by position, as another server mints its own. */
    function comparableFields(collections: Record<string, Row[]>, userId: string) {
      const kept = Object.fromEntries(
        Object.entries(collections).map(([path, rows]) => [
          path,
          rows.map((row) =>
            Object.fromEntries(
              Object.entries(row).filter(
                ([key]) =>
                  !RENEWED.has(key) &&
                  (key !== 'createdAt' || keepsCreatedAt(path)) &&
                  // A nested row is compared under its own path.
                  !(`${path}.${key}` in collections),
              ),
            ),
          ),
        ]),
      )
      return JSON.parse(
        Object.entries(collections)
          .flatMap(([path, rows]) => rows.map(({ id }, index) => [String(id), `${path} ${index}`]))
          .reduce(
            (text, [id, name]) => text.replaceAll(id, name),
            JSON.stringify(kept).replaceAll(userId, 'usuario'),
          ),
      )
    }

    /** What `seedFullDataset` leaves empty, at its default or with what a lost one falls to. */
    function fillEveryField(sqlite: TestDatabase['sqlite']): void {
      for (const table of Object.values(TABLES).map(getTableName)) {
        const hasCurrency = sqlite
          .prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = 'currency'")
          .get(table)
        if (hasCurrency) sqlite.exec(`UPDATE ${table} SET currency = 'USD'`)
      }
      sqlite.exec(`
        UPDATE goals SET created_at = '2026-01-02T10:00:00.000Z';
        UPDATE user_settings SET investment_grouping = 'type', stockevents_trades_to_cash = 1,
          stockevents_imported_trades = 1, stockevents_imported_since = '2026-01-02T10:00:00.000Z',
          tour_desktop_seen = 1, tour_mobile_seen = 1;
        UPDATE accounts SET is_manual_close = 1 WHERE name = 'Broker';
        UPDATE subscriptions SET frequency = 'yearly';
        UPDATE recurring_rules SET frequency = 'weekly';
        UPDATE budget_entries SET year = 2025;
        UPDATE wealth_snapshots SET year = 2025, snapshot_date = '2025-03-31';
        UPDATE transactions SET subscription_charge_date = date,
          subscription_id = (SELECT id FROM subscriptions) WHERE date = '2025-12-31';
        UPDATE transactions SET not_imported = 1 WHERE type = 'investment';
        UPDATE investment_trade_details SET currency = 'GBP', exchange_rate = '1.25', shown_in = 'operation';
        UPDATE snapshot_balances SET parts = json_object('holdings',
          json_object((SELECT id FROM market_instruments), 1200), 'other', 34.56);
        UPDATE integration_connections SET last_error = 'Sin permiso', needs_attention = 1;
        UPDATE provider_operations SET compatibility = 'incompatible',
          compatibility_reason = 'Mercado desconocido';
        UPDATE movement_links SET role = 'mirror', confidence = 'high';
        UPDATE market_instruments SET name = 'Vanguard All-World';
        UPDATE user_instruments SET reviewed_split = '2025-06-10';
        UPDATE stockevents_symbol_mappings
          SET instrument_id = (SELECT id FROM market_instruments);
        -- Kept as text, whatever ids it names: the rule it describes may be gone.
        UPDATE pending_movements SET rule_snapshot = '{"name":"Aporte mensual"}';
      `)
    }

    /** Fields the data says nothing of: empty, or at the default their loss would leave too. */
    function fieldsWithoutValue(collections: Record<string, Row[]>): string[] {
      return Object.entries(collections).flatMap(([path, rows]) => {
        const columns = getTableColumns(TABLES[path])
        const plain = (value: unknown) => (typeof value === 'boolean' ? Number(value) : value)
        return [...new Set(rows.flatMap(Object.keys))]
          .filter((key) => !RENEWED.has(key))
          .filter((key) => {
            const lost = plain(columns[key]?.default) ?? null
            return rows.every((row) => (plain(row[key]) ?? null) === lost)
          })
          .map((key) => `${path}.${key}`)
      })
    }

    it('en un servidor nuevo', async () => {
      await seedFullDataset(testDb.db, principal.userId)
      fillEveryField(testDb.sqlite)

      const saved = await bootstrapOf(testDb.db, principal.userId)
      expect(fieldsWithoutValue(saved)).toEqual([])

      const { GET } = await import('../../../../src/pages/api/data/export')
      const { POST } = await import('../../../../src/pages/api/data/import')
      const copy = await (await GET({ locals: { principal } } as never)).json()
      const server = createTestDb()
      onTestFinished(() => server.close())
      currentDb = server.db
      const user = await seedUser(server.db, 'servidor-nuevo@example.com')
      const url = new URL('https://example.test/api/data/import?mode=replace')
      await POST({
        request: postJson(url.href, copy),
        locals: { principal: { ...principal, userId: user.id, email: user.email } },
        url,
      } as never)

      const restored = await bootstrapOf(server.db, user.id)
      expect(comparableFields(restored, user.id)).toEqual(comparableFields(saved, principal.userId))
    })
  })

  it('una copia anterior a que los mapeos de Stock Events supieran su activo se restaura igual', async () => {
    await seedFullDataset(testDb.db, principal.userId)
    const { GET } = await import('../../../../src/pages/api/data/export')
    const { POST } = await import('../../../../src/pages/api/data/import')
    const copy = (await (await GET({ locals: { principal } } as never)).json()) as {
      stockeventsSymbolMappings: Row[]
    }
    for (const mapping of copy.stockeventsSymbolMappings) delete mapping.instrumentId
    const url = new URL('https://example.test/api/data/import?mode=replace')

    await POST({ request: postJson(url.href, copy), locals: { principal }, url } as never)

    const restored = await runWithDb(
      testDb.db,
      stockeventsSymbolMappingsRepository.listByUser(principal.userId),
    )
    expect(restored).toMatchObject([
      { stockeventsSymbol: 'VWCE.DE', watchlistId: 'wl-1', instrumentId: null },
    ])
  })

  it('ensayar la restauración no deja rastro, ni si sale bien ni si falla', async () => {
    const { assertBackupRestorable } = await import('../../../../src/lib/server/data-backup')
    await seedFullDataset(testDb.db, principal.userId)
    const everything = () =>
      testDb.sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .pluck()
        .all()
        .map((table) => [table, testDb.sqlite.prepare(`SELECT * FROM "${String(table)}"`).all()])
    const before = everything()

    await assertBackupRestorable(testDb.db, principal.userId)
    expect(everything()).toEqual(before)

    testDb.sqlite.exec("UPDATE accounts SET kind = 'cash'")
    const broken = everything()
    await expect(assertBackupRestorable(testDb.db, principal.userId)).rejects.toThrow(
      'debe ser una cuenta de inversión',
    )
    expect(everything()).toEqual(broken)
  })

  it('never includes integration_credentials, even when the user has one configured', async () => {
    const testEnv = { DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') }
    await runWithDb(
      testDb.db,
      integrationCredentialsRepository.create(
        principal.userId,
        { provider: 'stockevents', secret: 'super-secret-plaintext-key' },
        testEnv,
      ),
    )

    const { GET } = await import('../../../../src/pages/api/data/export')
    const response = await GET({ locals: { principal } } as never)
    const bodyText = await response.text()
    expect(bodyText).not.toContain('super-secret-plaintext-key')
    expect(bodyText).not.toContain('integrationCredentials')
    expect(bodyText).not.toContain('integration_credentials')
  })

  it.each(['append', 'replace'])(
    'advances the sync cursor and requests a full refresh after %s import',
    async (mode) => {
      await runWithDb(testDb.db, syncRepository.ensureRevision(principal.userId))
      for (let i = 0; i < 3; i++)
        await runWithDb(testDb.db, syncRepository.bumpRevision(principal.userId))
      const { POST } = await import('../../../../src/pages/api/data/import')
      const url = new URL(`https://example.test/api/data/import?mode=${mode}`)
      const response = await POST({
        request: postJson(url.href, {}),
        locals: { principal },
        url,
      } as never)
      expect(response.status).toBe(200)
      expect(
        await runWithDb(testDb.db, syncRepository.getRevision(principal.userId)),
      ).toMatchObject({
        revision: 4,
      })
      expect(
        await runWithDb(testDb.db, syncRepository.listChangesSince(principal.userId, 3)),
      ).toMatchObject([{ revision: 4, entityType: 'reset' }])
    },
  )

  it('restores once when the browser sends the same request again', async () => {
    const { POST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import?mode=replace')
    const send = async (restoreId: string) => {
      const request = postJson(url.href, {})
      request.headers.set('X-Restore-Id', restoreId)
      return (await POST({ request, locals: { principal }, url } as never)).status
    }
    const accounts = () => runWithDb(testDb.db, accountsRepository.listByUser(principal.userId))

    expect(await send('una')).toBe(200)
    await runWithDb(
      testDb.db,
      accountsRepository.create(principal.userId, {
        name: 'Creada después',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    expect(await send('una')).toBe(200)
    expect(await accounts()).toHaveLength(1)
    expect(await send('otra')).toBe(200)
    expect(await accounts()).toHaveLength(0)
  })

  it.each(['append', 'replace'])(
    'preserves receiving user onboarding during %s import',
    async (mode) => {
      await runWithDb(
        testDb.db,
        userSettingsRepository.create(principal.userId, {
          onboardingPresented: true,
          onboardingDismissed: false,
          onboardingCompleted: true,
          onboardingStep: 6,
          tourDesktopSeen: true,
        }),
      )
      const { POST } = await import('../../../../src/pages/api/data/import')
      const url = new URL(`https://example.test/api/data/import?mode=${mode}`)
      const response = await POST({
        request: postJson(url.href, {
          settings: {
            currency: 'USD',
            onboardingPresented: 0,
            onboardingDismissed: 1,
            onboardingCompleted: 0,
            onboardingStep: 1,
            tourDesktopSeen: 0,
            tourMobileSeen: 1,
          },
        }),
        locals: { principal },
        url,
      } as never)
      expect(response.status).toBe(200)
      expect(
        await runWithDb(testDb.db, userSettingsRepository.get(principal.userId)),
      ).toMatchObject({
        currency: 'USD',
        onboardingPresented: 1,
        onboardingDismissed: 0,
        onboardingCompleted: 1,
        onboardingStep: 6,
        tourDesktopSeen: 1,
        tourMobileSeen: 0,
      })
    },
  )

  it('restores a full export with ?mode=replace: the target ends up with exactly the backup', async () => {
    await seedFullDataset(testDb.db, principal.userId)
    const { GET: exportGET } = await import('../../../../src/pages/api/data/export')
    const exported = await (await exportGET({ locals: { principal } } as never)).json()
    expect(exported.format).toBe('finance-tracker/export')
    // The backup keeps its top-level field names.
    expect(Object.keys(exported).sort()).toEqual([
      'accounts',
      'budgetEntries',
      'categories',
      'contributions',
      'exportedAt',
      'format',
      'goals',
      'instruments',
      'integrationConnections',
      'movementLinks',
      'pendingMovements',
      'providerOperations',
      'recurringRules',
      'settings',
      'stockeventsCashMappings',
      'stockeventsCashSyncEntries',
      'stockeventsSymbolMappings',
      'subscriptions',
      'transactions',
      'twrLiquidityAccounts',
      'userId',
      'userInstruments',
      'wealthSnapshots',
    ])
    // Both nested relations and the export's own `operation` projection are
    // present; the raw bootstrap `tradeDetail` must not leak into the backup.
    const investment = exported.transactions.find(
      (transaction: Row) => transaction.type === 'investment',
    )
    expect(investment.destinationAccountId).toEqual(expect.any(String))
    expect(investment.operation).toEqual({
      instrumentId: expect.any(String),
      side: 'buy',
      units: 2.5,
      unitPrice: 100,
      fee: 0.5,
    })
    expect(exported.transactions.every((transaction: Row) => !('tradeDetail' in transaction))).toBe(
      true,
    )
    // An array matcher also fixes the length: exactly one balance / allocation.
    expect(exported.wealthSnapshots[0].balances).toMatchObject([
      { balance: 1234.56, currency: 'EUR' },
    ])
    expect(exported.contributions[0].allocations).toMatchObject([{ amount: 300, currency: 'EUR' }])
    // The export has no year scope: the 2025 movement travels in the backup.
    expect(
      exported.transactions.some((transaction: Row) => transaction.date === '2025-12-31'),
    ).toBe(true)

    // The target already has data of its own, which the restore must remove.
    const target = await seedUser(testDb.db, 'restore-target@example.com')
    const targetPrincipal: AuthPrincipal = { ...principal, userId: target.id, email: target.email }
    const stale = await runWithDb(
      testDb.db,
      accountsRepository.create(target.id, {
        name: 'Cuenta vieja',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    await runWithDb(
      testDb.db,
      transactionsRepository.create(target.id, {
        accountId: stale.id,
        type: 'expense',
        date: '2025-01-01',
        amount: -1,
        currency: 'EUR',
      }),
    )

    const { POST: importPOST } = await import('../../../../src/pages/api/data/import')
    const importResponse = await importPOST({
      request: postJson('https://example.test/api/data/import?mode=replace', exported),
      locals: { principal: targetPrincipal },
      url: new URL('https://example.test/api/data/import?mode=replace'),
    } as never)
    expect(importResponse.status).toBe(200)
    const importBody = await importResponse.json()
    expect(importBody.skipped).toEqual({})

    const restored = await (
      await exportGET({ locals: { principal: targetPrincipal } } as never)
    ).json()
    expect(comparable(restored)).toEqual(comparable(exported))
    const loaded = await loadBootstrap(testDb.db, target.id)
    expect(loaded.accounts).toHaveLength(exported.accounts.length)
  })

  it.each([
    ['categories', { kind: undefined }],
    ['transactions', { type: 'transfer' }],
    ['recurringRules', { type: 'transfer' }],
    ['recurringRules', { side: 'swap' }],
    ['pendingMovements', { type: 'transfer' }],
    ['budgetEntries', { month: 0 }],
    ['budgetEntries', { month: 13 }],
    ['wealthSnapshots', { month: 0 }],
    ['wealthSnapshots', { month: 13 }],
    ['providerOperations', { quantity: 'mucho' }],
    ['transactions', { amount: '40' }],
    ['transactions', { date: '2026-13-45' }],
    ['transactions', { operation: { symbol: 'VWCE', side: 'buy', units: '2', unitPrice: 100 } }],
    ['wealthSnapshots', { balances: { accountId: 'broker', balance: 40 } }],
  ])(
    'omite la fila de %s con %o y el resto de la copia se puede cargar',
    async (collection, invalid) => {
      await seedFullDataset(testDb.db, principal.userId)
      const { GET } = await import('../../../../src/pages/api/data/export')
      const backup = (await (await GET({ locals: { principal } } as never)).json()) as Row
      const rows = backup[collection] as Row[]
      // A row of its own, so nothing else in the backup depends on it.
      rows.push({ ...rows[0], id: 'invalid-row', ...invalid })
      const target = await seedUser(testDb.db, 'invalid-row@example.com')

      const { POST } = await import('../../../../src/pages/api/data/import')
      const url = new URL('https://example.test/api/data/import?mode=replace')
      const response = await POST({
        request: postJson(url.href, backup),
        locals: { principal: { ...principal, userId: target.id, email: target.email } },
        url,
      } as never)

      expect(response.status).toBe(200)
      expect((await response.json()).skipped).toEqual({ [collection]: 1 })
      const loaded = await loadBootstrap(testDb.db, target.id)
      expect(loaded[collection as 'accounts']).toHaveLength(rows.length - 1)
    },
  )

  it('un saldo o un reparto que no es un número se cuenta como saltado, no entra como 0', async () => {
    const { POST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import')
    const response = await POST({
      request: postJson(url.href, {
        accounts: ['broker', 'plan'].map((id) => ({ id, name: id, kind: 'investment' })),
        contributions: [
          {
            date: '2026-03-01',
            amount: 100,
            allocations: [
              { accountId: 'broker', amount: 60 },
              { accountId: 'plan', amount: '40' },
            ],
          },
        ],
        wealthSnapshots: [
          {
            snapshotDate: '2026-03-31',
            year: 2026,
            month: 3,
            balances: [
              { accountId: 'broker', balance: 60 },
              { accountId: 'plan', balance: '40' },
            ],
          },
        ],
      }),
      locals: { principal },
      url,
    } as never)

    expect((await response.json()).skipped).toEqual({
      contributionAllocations: 1,
      snapshotBalances: 1,
    })
    const loaded = await loadBootstrap(testDb.db, principal.userId)
    expect(loaded.contributions[0].allocations).toMatchObject([{ amount: 60 }])
    expect(loaded.wealthSnapshots[0].balances).toMatchObject([{ balance: 60 }])
  })

  it('una copia antigua con los importes y fechas opcionales vacíos o ausentes entra entera', async () => {
    const { POST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import')
    const response = await POST({
      request: postJson(url.href, {
        accounts: [{ id: 'cuenta', name: 'Corriente', kind: 'cash' }],
        categories: null,
        recurringRules: [
          {
            name: 'Alquiler',
            type: 'expense',
            amount: 700,
            startDate: '',
            endDate: null,
            fee: null,
          },
        ],
        goals: [{ key: 'short', name: 'Colchón', targetAmount: 1000, monthlyAmount: null }],
        contributions: [{ date: '2026-03-01T10:00:00.000Z', amount: 100, flow: null }],
        wealthSnapshots: [{ snapshotDate: '2026-03-31', year: 2026, month: 3, balances: null }],
      }),
      locals: { principal },
      url,
    } as never)

    expect(await response.json()).toMatchObject({
      imported: { accounts: 1, recurringRules: 1, goals: 1, contributions: 1, wealthSnapshots: 1 },
      skipped: {},
    })
  })

  it.each([
    ['a la regla', 'recurring_rules', 'recurringRules'],
    ['al pendiente', 'pending_movements', 'pendingMovements'],
  ])(
    'si %s de inversión le falta la cuenta destino, la copia se restaura sin esa fila y con el movimiento',
    async (_, table, collection) => {
      const { assertBackupRestorable } = await import('../../../../src/lib/server/data-backup')
      await seedFullDataset(testDb.db, principal.userId)
      // As migration 0004 left the ones from before the account was required.
      testDb.sqlite.exec(
        `UPDATE ${table} SET destination_account_id = NULL WHERE type = 'investment'`,
      )
      await assertBackupRestorable(testDb.db, principal.userId)
      const { GET } = await import('../../../../src/pages/api/data/export')
      const exportData = async () =>
        (await (await GET({ locals: { principal } } as never)).json()) as Record<string, Row[]>
      const before = await exportData()

      const { POST } = await import('../../../../src/pages/api/data/import')
      const url = new URL('https://example.test/api/data/import?mode=replace')
      const response = await POST({
        request: postJson(url.href, before),
        locals: { principal },
        url,
      } as never)

      expect((await response.json()).skipped).toEqual({ [collection]: 1 })
      const after = await exportData()
      expect(after.transactions).toHaveLength(before.transactions.length)
      const purchase = after.transactions.find(({ description }) => description === 'Compra')!
      // The fulfilled occurrence outlives its rule, still pointing at its movement.
      expect(after.pendingMovements.filter(({ type }) => type === 'investment')).toMatchObject(
        collection === 'recurringRules'
          ? [{ recurringRuleId: null, transactionId: purchase.id }]
          : [],
      )
    },
  )

  it.each([
    ['sin cuenta destino', 'pending_movements', 'movimientos por confirmar (1)'],
    ['cuya regla no la tiene', 'recurring_rules', 'movimientos por confirmar (1)'],
  ])(
    'con un pendiente de inversión abierto %s no deja empezar de cero, que lo borraría sin vuelta',
    async (_, table, lost) => {
      const { assertBackupRestorable } = await import('../../../../src/lib/server/data-backup')
      await seedFullDataset(testDb.db, principal.userId)
      testDb.sqlite.exec(`
        UPDATE pending_movements SET status = 'pending', transaction_id = NULL WHERE type = 'investment';
        UPDATE ${table} SET destination_account_id = NULL WHERE type = 'investment';
      `)

      await expect(assertBackupRestorable(testDb.db, principal.userId)).rejects.toThrow(
        `La copia no podría devolverte todo. Faltaría: ${lost}.`,
      )
    },
  )

  it('una compra recurrente sin cuenta destino y su pendiente ya descartado no impiden empezar de cero', async () => {
    const { assertBackupRestorable } = await import('../../../../src/lib/server/data-backup')
    await seedFullDataset(testDb.db, principal.userId)
    // The oldest occurrences do not say their own type.
    testDb.sqlite.exec(`
      UPDATE pending_movements SET status = 'skipped', transaction_id = NULL, type = NULL
        WHERE type = 'investment';
      UPDATE recurring_rules SET destination_account_id = NULL WHERE type = 'investment';
    `)

    await expect(assertBackupRestorable(testDb.db, principal.userId)).resolves.toBeUndefined()
  })

  it('lo que queda de Stock Events al borrar su cuenta no impide empezar de cero', async () => {
    const { assertBackupRestorable } = await import('../../../../src/lib/server/data-backup')
    const { userId } = principal
    const account = await runWithDb(
      testDb.db,
      accountsRepository.create(userId, {
        name: 'Bróker',
        kind: 'investment',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    const link = { accountId: account.id, watchlistId: 'lista' }
    await runWithDb(testDb.db, stockeventsCashMappingsRepository.upsertMapping(userId, link))
    await runWithDb(
      testDb.db,
      stockeventsCashMappingsRepository.upsertSyncEntry(userId, {
        ...link,
        contributionDate: '2026-03-01',
        syncedAmount: 100,
        currency: 'EUR',
      }),
    )
    expect(await runWithDb(testDb.db, accountsRepository.remove(userId, account.id))).toBe(true)

    await expect(assertBackupRestorable(testDb.db, userId)).resolves.toBeUndefined()
  })

  it('con un cierre o una suscripción de fecha imposible no deja empezar de cero', async () => {
    const { assertBackupRestorable } = await import('../../../../src/lib/server/data-backup')
    await seedFullDataset(testDb.db, principal.userId)
    testDb.sqlite.exec(`
      UPDATE wealth_snapshots SET snapshot_date = '2026-13-45';
      UPDATE subscriptions SET next_charge_date = '2026-02-30';
    `)

    await expect(assertBackupRestorable(testDb.db, principal.userId)).rejects.toThrow(
      /Faltaría: suscripciones \(1\), patrimonio \(\d+\)\./,
    )
  })

  it.each([
    ['la de la copia', '2026-01-02T10:00:00.000Z', '2026-02-05', '2026-01-02T10:00:00.000Z'],
    ['sin ella, la de su primera aportación', undefined, '2026-02-05', '2026-02-05T12:00:00.000Z'],
    ['sin ella ni aportación anterior, la de hoy', undefined, '2026-04-03', NOW],
    ['si no es una fecha, como si faltara', '2026-13-45', '2026-02-05', '2026-02-05T12:00:00.000Z'],
    [
      'si aún no ha llegado, como si faltara',
      '2026-04-04',
      '2026-02-05',
      '2026-02-05T12:00:00.000Z',
    ],
  ])('fecha de creación de un objetivo restaurado: %s', async (_, createdAt, saved, expected) => {
    vi.useFakeTimers({ now: new Date(NOW), toFake: ['Date'] })
    onTestFinished(() => void vi.useRealTimers())
    const { POST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import')
    const saving = {
      type: 'saving',
      accountId: 'banco',
      destinationAccountId: 'hucha',
      amount: 200,
    }
    await POST({
      request: postJson(url.href, {
        accounts: [
          { id: 'banco', name: 'Banco', kind: 'cash' },
          { id: 'hucha', name: 'Hucha', kind: 'cash' },
        ],
        categories: [{ id: 'viaje', name: 'Viaje', kind: 'saving' }],
        transactions: [
          { ...saving, categoryId: 'viaje', date: '2026-04-03' },
          { ...saving, categoryId: 'viaje', date: saved },
        ],
        goals: [
          { key: 'saving:1', name: 'Viaje', categoryId: 'viaje', targetAmount: 1200, createdAt },
        ],
      }),
      locals: { principal },
      url,
    } as never)

    const { goals } = await loadBootstrap(testDb.db, principal.userId)
    expect(goals.map((goal) => goal.createdAt)).toEqual([expected])
  })

  it('un instrumento de la copia sin moneda entra en euros, no con una moneda vacía ilegible', async () => {
    const { POST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import')
    const response = await POST({
      request: postJson(url.href, {
        instruments: [{ id: 'fund', symbol: 'FUND', market: 'XETRA', type: 'fund', currency: '' }],
        userInstruments: [{ id: 'link', instrumentId: 'fund' }],
      }),
      locals: { principal },
      url,
    } as never)
    expect(response.status).toBe(200)
    const loaded = await loadBootstrap(testDb.db, principal.userId)
    expect(loaded.instruments).toMatchObject([{ symbol: 'FUND', currency: 'EUR' }])
  })

  it('un cierre de la copia nombra lo que tenía la cuenta con los ids de esta base', async () => {
    const etf = await runWithDb(
      testDb.db,
      marketRepository.createInstrument({
        symbol: 'ETF',
        market: 'XETRA',
        type: 'etf',
        currency: 'EUR',
      }),
    )
    const { POST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import')
    const response = await POST({
      request: postJson(url.href, {
        instruments: [
          { id: 'etf-copia', symbol: 'ETF', market: 'XETRA', type: 'etf', currency: 'EUR' },
          { id: 'plan-copia', symbol: 'PLAN', market: 'XETRA', type: 'fund', currency: 'EUR' },
        ],
        accounts: [{ id: 'broker', name: 'Bróker', kind: 'investment', currency: 'EUR' }],
        userInstruments: [
          { id: 'l1', instrumentId: 'etf-copia' },
          { id: 'l2', instrumentId: 'plan-copia' },
        ],
        wealthSnapshots: [
          {
            id: 'marzo',
            snapshotDate: '2026-03-01',
            year: 2026,
            month: 3,
            balances: [
              {
                accountId: 'broker',
                balance: 3000,
                currency: 'EUR',
                parts: {
                  holdings: { 'etf-copia': 2000, 'plan-copia': null },
                  other: 40,
                  before: { 'etf-copia': { units: 10, cost: 1000 } },
                },
              },
            ],
          },
        ],
      }),
      locals: { principal },
      url,
    } as never)
    expect(response.status).toBe(200)

    const { wealthSnapshots } = await loadBootstrap(testDb.db, principal.userId)
    expect(wealthSnapshots[0].balances[0].parts).toEqual({
      holdings: { [etf.id]: 2000, 'plan-copia': null },
      other: 40,
      before: { [etf.id]: { units: 10, cost: 1000 } },
    })
  })

  it('remaps the occurrence↔movement link and preserves fulfilled history past rule deletion on import (#656)', async () => {
    const account = await runWithDb(
      testDb.db,
      accountsRepository.create(principal.userId, {
        name: 'Corriente',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 1000,
      }),
    )
    const category = await runWithDb(
      testDb.db,
      accountsRepository.createCategory(principal.userId, { name: 'Vivienda', kind: 'expense' }),
    )
    const rule = await runWithDb(
      testDb.db,
      recurringRulesRepository.create(principal.userId, {
        name: 'Alquiler',
        type: 'expense',
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        frequency: 'monthly',
        startDate: '2026-01-01',
        nextRunDate: '2026-04-01',
      }),
    )
    const movement = await runWithDb(
      testDb.db,
      transactionsRepository.create(principal.userId, {
        accountId: account.id,
        categoryId: category.id,
        type: 'expense',
        date: '2026-04-01',
        amount: -900,
        currency: 'EUR',
        description: 'Alquiler',
      }),
    )
    const occurrence = await runWithDb(
      testDb.db,
      pendingMovementsRepository.create(principal.userId, {
        id: 'history-occurrence',
        recurringRuleId: rule.id,
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        dueDate: '2026-04-01',
        type: 'expense',
        description: 'Alquiler',
        transactionId: movement.id,
        status: 'confirmed',
      }),
    )
    // Borrar la regla conserva la ocurrencia cumplida con su instantánea.
    await runWithDb(testDb.db, recurringRulesRepository.remove(principal.userId, rule.id))

    const { GET: exportGET } = await import('../../../../src/pages/api/data/export')
    const exported = await (await exportGET({ locals: { principal } } as never)).json()
    expect(exported.pendingMovements).toMatchObject([
      {
        id: 'history-occurrence',
        recurringRuleId: null,
        transactionId: movement.id,
        status: 'confirmed',
        ruleSnapshot: occurrence.ruleSnapshot,
      },
    ])

    const target = await seedUser(testDb.db, 'occ-remap-target@example.com')
    const targetPrincipal: AuthPrincipal = { ...principal, userId: target.id, email: target.email }
    const { POST: importPOST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import?mode=replace')
    const response = await importPOST({
      request: postJson(url.href, exported),
      locals: { principal: targetPrincipal },
      url,
    } as never)
    expect(response.status).toBe(200)
    expect((await response.json()).skipped).toEqual({})

    const restored = await (
      await exportGET({ locals: { principal: targetPrincipal } } as never)
    ).json()
    expect(restored.transactions).toHaveLength(1)
    expect(restored.pendingMovements).toHaveLength(1)
    const restoredMovement = restored.transactions[0] as Row
    const restoredOccurrence = restored.pendingMovements[0] as Row
    expect(restoredMovement.id).not.toBe(movement.id)
    expect(restoredOccurrence).toMatchObject({
      recurringRuleId: null,
      transactionId: restoredMovement.id,
      status: 'confirmed',
      ruleSnapshot: occurrence.ruleSnapshot,
      description: 'Alquiler',
      amount: 900,
    })
  })

  it('importa sin clave los cargos de una copia anterior y los de una suscripción ya borrada', async () => {
    const { POST: importPOST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import?mode=replace')
    const charge = { accountId: 'cuenta', type: 'expense', date: '2026-04-01', amount: 15 }
    const response = await importPOST({
      request: postJson(url.href, {
        accounts: [{ id: 'cuenta', name: 'Corriente', kind: 'cash', currency: 'EUR' }],
        transactions: [
          { ...charge, id: 'antiguo', description: 'Antiguo' },
          {
            ...charge,
            id: 'huerfano',
            description: 'Huérfano',
            subscriptionId: 'borrada',
            subscriptionChargeDate: '2026-04-01',
          },
        ],
      }),
      locals: { principal },
      url,
    } as never)
    expect(await response.json()).toMatchObject({ imported: { transactions: 2 }, skipped: {} })

    const rows = await runWithDb(testDb.db, transactionsRepository.listByUser(principal.userId))
    expect(
      rows.map((row) => [row.description, row.subscriptionId, row.subscriptionChargeDate]),
    ).toEqual([
      ['Antiguo', null, null],
      ['Huérfano', null, null],
    ])
  })

  it('no pregunta por las compras de una copia anterior a la marca, y sí por las que la traen sin poner', async () => {
    const { POST: importPOST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import?mode=replace')
    const operation = { symbol: 'BTC', side: 'buy', units: 1, unitPrice: 15, fee: 0 }
    const purchase = { accountId: 'broker', destinationAccountId: 'broker', type: 'investment' }
    const row = { ...purchase, date: '2026-04-01', amount: 15, operation }
    const response = await importPOST({
      request: postJson(url.href, {
        accounts: [{ id: 'broker', name: 'Broker', kind: 'investment', currency: 'EUR' }],
        transactions: [
          { ...row, id: 'antigua', description: 'Antigua' },
          { ...row, id: 'nueva', description: 'Nueva', notImported: false },
        ],
      }),
      locals: { principal },
      url,
    } as never)
    expect(await response.json()).toMatchObject({ imported: { transactions: 2 }, skipped: {} })

    const rows = await runWithDb(testDb.db, transactionsRepository.listByUser(principal.userId))
    expect(rows.map((item) => [item.description, item.notImported])).toEqual([
      ['Antigua', true],
      ['Nueva', false],
    ])
  })

  it('imports old template backups with symbol by unique catalog match and skips ambiguous ones (#654)', async () => {
    const { POST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import')
    const response = await POST({
      request: postJson(url.href, {
        format: 'finance-tracker/export',
        accounts: [
          { id: 'cash', name: 'Corriente', kind: 'cash', currency: 'EUR', openingBalance: 0 },
          {
            id: 'broker',
            name: 'Broker',
            kind: 'investment',
            currency: 'EUR',
            openingBalance: 0,
          },
        ],
        categories: [
          {
            id: 'inv-cat',
            name: 'Inversión',
            kind: 'investment',
            sortOrder: 0,
            emoji: null,
          },
        ],
        instruments: [
          { id: 'cat-vwce', symbol: 'VWCE', market: 'XETRA', type: 'etf', currency: 'EUR' },
          { id: 'cat-xdwh-x', symbol: 'XDWH', market: 'XETRA', type: 'etf', currency: 'EUR' },
          { id: 'cat-xdwh-l', symbol: 'XDWH', market: 'LONDON', type: 'etf', currency: 'EUR' },
        ],
        recurringRules: [
          {
            id: 'old-rule',
            name: 'Compra VWCE',
            type: 'investment',
            accountId: 'cash',
            destinationAccountId: 'broker',
            categoryId: 'inv-cat',
            amount: 100,
            currency: 'EUR',
            frequency: 'monthly',
            symbol: 'vwce',
            side: 'buy',
            units: 1,
            unitPrice: 100,
            fee: 0,
            time: '09:00',
            status: 'active',
          },
          {
            id: 'old-ambiguous',
            name: 'Compra XDWH',
            type: 'investment',
            accountId: 'cash',
            destinationAccountId: 'broker',
            categoryId: 'inv-cat',
            amount: 100,
            currency: 'EUR',
            frequency: 'monthly',
            symbol: 'XDWH',
            side: 'buy',
            units: 1,
            unitPrice: 100,
            fee: 0,
            time: '09:00',
            status: 'active',
          },
        ],
        pendingMovements: [
          {
            id: 'old-pending',
            recurringRuleId: 'old-rule',
            accountId: 'cash',
            destinationAccountId: 'broker',
            categoryId: 'inv-cat',
            amount: 100,
            currency: 'EUR',
            dueDate: '2026-04-01',
            type: 'investment',
            description: 'Compra VWCE',
            symbol: 'VWCE',
            side: 'buy',
            units: 1,
            unitPrice: 100,
            fee: 0,
            time: '09:00',
            status: 'pending',
          },
        ],
      }),
      locals: { principal },
      url,
    } as never)
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      imported: Record<string, number>
      skipped: Record<string, number>
    }
    expect(body.imported).toMatchObject({ recurringRules: 1, pendingMovements: 1 })
    expect(body.skipped).toEqual({ recurringRules: 1 })

    const instruments = await runWithDb(testDb.db, marketRepository.listInstruments())
    const vwce = instruments.find((instrument) => instrument.symbol === 'VWCE')!
    const rules = await runWithDb(testDb.db, recurringRulesRepository.listByUser(principal.userId))
    expect(rules).toHaveLength(1)
    expect(rules[0]).toMatchObject({ name: 'Compra VWCE', instrumentId: vwce.id })
    const pendings = await runWithDb(
      testDb.db,
      pendingMovementsRepository.listByUser(principal.userId),
    )
    expect(pendings).toHaveLength(1)
    expect(pendings[0]).toMatchObject({
      description: 'Compra VWCE',
      instrumentId: vwce.id,
      recurringRuleId: rules[0].id,
    })
  })

  describe('la identidad de las filas al restaurar', () => {
    const REGISTRY = { ...SYNC_ENTITY_REGISTRY, ...READ_ONLY_ENTITY_REGISTRY }
    const COLLECTIONS = Object.values(REGISTRY).map(({ collection }) => collection)
    const COPY_URL = new URL('https://example.test/api/data/import?mode=replace')

    async function exportOf(as: AuthPrincipal): Promise<Row> {
      const { GET } = await import('../../../../src/pages/api/data/export')
      return (await GET({ locals: { principal: as } } as never)).json()
    }

    async function restoreAs(as: AuthPrincipal, copy: Row): Promise<void> {
      const { POST } = await import('../../../../src/pages/api/data/import')
      const response = await POST({
        request: postJson(COPY_URL.href, copy),
        locals: { principal: as },
        url: COPY_URL,
      } as never)
      expect(await response.json()).toMatchObject({ ok: true, skipped: {} })
    }

    const idsOf = (copy: Row) =>
      Object.fromEntries(
        COLLECTIONS.map((name) => [name, (copy[name] as Row[]).map(({ id }) => id).sort()]),
      )

    beforeEach(() => seedFullDataset(testDb.db, principal.userId))

    it('las filas que el usuario tiene conservan su id, en todas las colecciones', async () => {
      const copy = await exportOf(principal)

      await restoreAs(principal, copy)

      const restored = await exportOf(principal)
      expect(idsOf(restored)).toEqual(idsOf(copy))
      expect(COLLECTIONS.filter((name) => (copy[name] as Row[]).length === 0)).toEqual([])
      expect(comparable(restored)).toEqual(comparable(copy))
    })

    it('lo que otro dispositivo cambió o borró sobre la versión anterior choca, no se aplica', async () => {
      // The row was further along than the copy: its version must not go back to one already seen.
      const { transactions: rows } = (await exportOf(principal)) as { transactions: Row[] }
      const edited = rows.find(({ type }) => type === 'expense')!
      const editAgain = (baseVersion: number) =>
        runWithDb(
          testDb.db,
          applySyncBatch(principal.userId, [
            {
              commandId: `antes-${baseVersion}`,
              action: 'update',
              entityType: 'transaction',
              entityId: String(edited.id),
              baseVersion,
              patch: { description: `Edición ${baseVersion}` },
            },
          ]),
        )
      const copy = await exportOf(principal)
      await editAgain(1)
      await editAgain(2)
      const before = await exportOf(principal)

      await restoreAs(principal, copy)

      const removals = SYNC_ENTITY_TYPES.flatMap((entityType) =>
        (before[SYNC_ENTITY_REGISTRY[entityType].collection] as Row[]).map((row) => ({
          commandId: `borrar-${entityType}-${String(row.id)}`,
          action: 'remove' as const,
          entityType,
          entityId: String(row.id),
          baseVersion: Number(row.version),
        })),
      )
      // Seen by a device that stopped halfway: neither may the restored row take that version.
      removals.unshift({
        commandId: 'borrar-versión-intermedia',
        action: 'remove',
        entityType: 'transaction',
        entityId: String(edited.id),
        baseVersion: 2,
      })
      const statusOf = async (command: Parameters<typeof applySyncBatch>[1][number]) =>
        (await runWithDb(testDb.db, applySyncBatch(principal.userId, [command]))).results[0].status
      const statuses: Record<string, string> = {}
      for (const command of removals) statuses[command.commandId] = await statusOf(command)
      expect(Object.entries(statuses).filter(([, status]) => status !== 'conflict')).toEqual([])
      expect(
        await statusOf({
          commandId: 'ajustes',
          action: 'settingsUpdate',
          baseVersion: Number((before.settings as Row).version),
          patch: { currency: 'USD' },
        }),
      ).toBe('conflict')
      expect(comparable(await exportOf(principal))).toEqual(comparable(copy))
    })

    it('una fila que la copia repite entra dos veces y solo la primera conserva el id', async () => {
      const copy = await exportOf(principal)
      const movements = copy.transactions as Row[]
      const plain = movements.find(({ type }) => type === 'expense')!
      movements.push({ ...plain, description: 'Repetido' })

      await restoreAs(principal, copy)

      const restored = (await exportOf(principal)).transactions as Row[]
      expect(restored).toHaveLength(movements.length)
      expect(restored.find(({ id }) => id === plain.id)?.description).toBe(plain.description)
    })

    it('la copia de otra persona entra con ids nuevos y no toca los suyos', async () => {
      const copy = await exportOf(principal)
      const other = await seedUser(testDb.db, 'otra-persona@example.com')
      const otherPrincipal = { ...principal, userId: other.id, email: other.email }

      await restoreAs(otherPrincipal, copy)

      const mine = new Set(Object.values(idsOf(copy)).flat())
      const theirs = Object.values(idsOf(await exportOf(otherPrincipal))).flat()
      expect(theirs).toHaveLength(mine.size)
      expect(theirs.filter((id) => mine.has(id))).toEqual([])
      expect(await exportOf(principal)).toEqual({ ...copy, exportedAt: expect.any(String) })
    })

    it('añadir la copia a quien ya tiene esas filas las duplica con ids nuevos', async () => {
      const [account] = (await exportOf(principal)).accounts as Row[]
      const { POST } = await import('../../../../src/pages/api/data/import')
      const url = new URL('https://example.test/api/data/import')

      const response = await POST({
        request: postJson(url.href, { accounts: [account] }),
        locals: { principal },
        url,
      } as never)

      expect(response.status).toBe(200)
      const twins = ((await exportOf(principal)).accounts as Row[]).filter(
        ({ name }) => name === account.name,
      )
      expect(new Set(twins.map(({ id }) => id)).size).toBe(2)
    })
  })
  it.each([
    [
      'el suyo, si lo trae',
      { openingYear: 2024 },
      { exportedAt: '2026-03-01T10:00:00.000Z' },
      2024,
    ],
    [
      'el de la copia, en hora española, si es de antes de guardarlo',
      {},
      { exportedAt: '2024-12-31T23:30:00.000Z' },
      2025,
    ],
    ['2026, si la copia tampoco dice cuándo se hizo', {}, {}, 2026],
  ])('el año del saldo inicial importado es %s', async (_, year, backup, expected) => {
    const { POST: importPOST } = await import('../../../../src/pages/api/data/import')
    const response = await importPOST({
      request: postJson('https://example.test/api/data/import', {
        ...backup,
        accounts: [
          { id: 'old', name: 'Banco', kind: 'cash', currency: 'EUR', openingBalance: 100, ...year },
        ],
      }),
      locals: { principal },
      url: new URL('https://example.test/api/data/import'),
    } as never)

    expect(response.status).toBe(200)
    const [account] = await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId))
    expect(account.openingYear).toBe(expected)
  })
  it('without ?mode=replace the import adds to the existing rows', async () => {
    await runWithDb(
      testDb.db,
      accountsRepository.create(principal.userId, {
        name: 'Existente',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    const { POST: importPOST } = await import('../../../../src/pages/api/data/import')
    const response = await importPOST({
      request: postJson('https://example.test/api/data/import', {
        accounts: [{ id: 'old', name: 'Nueva', kind: 'cash', currency: 'EUR', openingBalance: 0 }],
      }),
      locals: { principal },
      url: new URL('https://example.test/api/data/import'),
    } as never)
    expect(response.status).toBe(200)
    expect(
      await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId)),
    ).toHaveLength(2)
  })

  it.each([
    [
      'un ahorro hacia una cuenta que ahora es de inversión',
      {
        transactions: [
          { id: 'ok', destinationAccountId: 'savings', description: 'Hucha' },
          { id: 'bad', destinationAccountId: 'broker', description: 'Traspaso' },
        ].map((row) => ({
          ...row,
          accountId: 'cash',
          type: 'saving',
          date: '2026-03-02',
          amount: -10,
          currency: 'EUR',
        })),
      },
      'La copia tiene una fila no válida en movimientos (Traspaso, 2026-03-02): La cuenta destino de un ahorro debe ser de efectivo. No se ha importado nada.',
    ],
    [
      'dos fotos de patrimonio del mismo mes',
      {
        wealthSnapshots: ['2026-03-01', '2026-03-31'].map((snapshotDate) => ({
          id: snapshotDate,
          snapshotDate,
          year: 2026,
          month: 3,
          balances: [],
        })),
      },
      'La copia tiene una fila no válida en patrimonio (2026-03-31): Está repetida o le falta un dato obligatorio. No se ha importado nada.',
    ],
    [
      'una cuenta con el saldo inicial entre comillas',
      {
        accounts: [{ id: 'a', name: 'Banco', currency: 'EUR', kind: 'cash', openingBalance: '40' }],
      },
      'La copia tiene una fila no válida en cuentas (Banco): El saldo inicial falta o no es válido. No se ha importado nada.',
    ],
    [
      'una cuenta de un tipo desconocido',
      { accounts: [{ id: 'a', name: 'Banco', currency: 'EUR', kind: 'bank', openingBalance: 40 }] },
      'La copia tiene una fila no válida en cuentas (Banco): El tipo de cuenta falta o no es válido. No se ha importado nada.',
    ],
    [
      'una cuenta sin nombre',
      { accounts: [{ id: 'a', currency: 'EUR', kind: 'cash', openingBalance: 40 }] },
      'La copia tiene una fila no válida en cuentas: El nombre falta o no es válido. No se ha importado nada.',
    ],
    [
      'una cuenta con un año que no existe',
      {
        accounts: [
          {
            id: 'a',
            name: 'Banco',
            currency: 'EUR',
            kind: 'cash',
            openingBalance: 40,
            openingYear: 26,
          },
        ],
      },
      'La copia tiene una fila no válida en cuentas (Banco): El año del saldo inicial falta o no es válido. No se ha importado nada.',
    ],
    [
      'un activo de antes de la #627',
      { userInstruments: [{ id: 'ficha', symbol: 'VWCE', quoteConfig: null }] },
      'El archivo es una copia del 14 de diciembre de 2026 o anterior, que ya no se puede importar sin perder títulos. Exporta de nuevo desde Datos. No se ha importado nada.',
    ],
    [
      'movimientos que no son una lista',
      { transactions: { a: 1 } },
      'La copia no se puede leer: «transactions» debería ser una lista. No se ha importado nada.',
    ],
    [
      'cuentas de liquidez que no son una lista',
      { twrLiquidityAccounts: 'broker' },
      'La copia no se puede leer: «twrLiquidityAccounts» debería ser una lista. No se ha importado nada.',
    ],
  ])('con %s dice qué falla y conserva los datos de antes', async (_, invalid, error) => {
    await seedFullDataset(testDb.db, principal.userId)
    const { GET } = await import('../../../../src/pages/api/data/export')
    const exportData = async () =>
      ({
        ...(await (await GET({ locals: { principal } } as never)).json()),
        exportedAt: null,
      }) as Row
    const before = await exportData()

    const { POST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import?mode=replace')
    const account = { currency: 'EUR', openingBalance: 0 }
    const response = await POST({
      request: postJson(url.href, {
        accounts: [
          { ...account, id: 'cash', name: 'Efectivo', kind: 'cash' },
          { ...account, id: 'savings', name: 'Ahorro', kind: 'cash' },
          { ...account, id: 'broker', name: 'Hucha', kind: 'investment' },
        ],
        ...invalid,
      }),
      locals: { principal },
      url,
    } as never)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error })
    expect(await exportData()).toEqual(before)
  })

  it('restaura cientos de filas en pocas sentencias, cada una en su sitio y en su orden', async () => {
    const recorder = createStatementRecorder()
    const recorded = createTestDb({ onStatement: recorder.onStatement })
    currentDb = recorded.db
    try {
      const { GET } = await import('../../../../src/pages/api/data/export')
      const { POST } = await import('../../../../src/pages/api/data/import')
      const url = new URL('https://example.test/api/data/import?mode=replace')
      const user = await seedUser(recorded.db, 'volumen@example.com')
      const locals = { principal: { ...principal, userId: user.id, email: user.email } }
      const account = { currency: 'EUR', openingBalance: 0 }
      const movements = Array.from({ length: 450 }, (_, index) => ({
        id: `tx-${index}`,
        accountId: 'cash',
        destinationAccountId: index % 2 ? 'broker' : null,
        type: index % 2 ? 'investment' : 'expense',
        date: '2026-03-02',
        description: `Movimiento ${index}`,
        amount: -index - 1,
        currency: 'EUR',
        operation:
          index % 2
            ? { instrumentId: 'vwce', side: 'buy', units: index, unitPrice: 1, fee: 0 }
            : null,
      }))
      const cells = Array.from({ length: 450 }, (_, index) => ({
        id: `cell-${index}`,
        categoryId: 'food',
        year: 2000 + Math.floor(index / 12),
        month: (index % 12) + 1,
        amount: index + 1,
        currency: 'EUR',
      }))
      const restore = async (rows: number) => {
        recorder.clear()
        const response = await POST({
          request: postJson(url.href, {
            accounts: [
              { ...account, id: 'cash', name: 'Efectivo', kind: 'cash' },
              { ...account, id: 'broker', name: 'Broker', kind: 'investment' },
            ],
            categories: [{ id: 'food', name: 'Comida', kind: 'expense', sortOrder: 0 }],
            instruments: [
              { id: 'vwce', symbol: 'VWCE', market: 'XETRA', type: 'etf', currency: 'EUR' },
            ],
            transactions: movements.slice(0, rows),
            budgetEntries: cells.slice(0, rows),
          }),
          locals,
          url,
        } as never)
        expect(response.status).toBe(200)
        return recorder.count()
      }

      const few = await restore(2)
      const many = await restore(450)

      expect(many - few).toBeLessThan(10)
      const exported = await (await GET({ locals } as never)).json()
      expect(exported.transactions).toHaveLength(450)
      for (const movement of exported.transactions as Row[]) {
        const index = Number(String(movement.description).split(' ')[1])
        expect(movement).toMatchObject({
          amount: -index - 1,
          operation: index % 2 ? { units: index } : null,
        })
      }
      const byCreation = (exported.transactions as Row[]).toSorted((a, b) =>
        `${a.createdAt}${a.id}`.localeCompare(`${b.createdAt}${b.id}`),
      )
      expect(byCreation.map(({ description }) => description)).toEqual(
        movements.map(({ description }) => description),
      )
      expect(
        (exported.budgetEntries as Row[]).map(({ amount }) => amount).sort((a, b) => +a! - +b!),
      ).toEqual(cells.map(({ amount }) => amount))
    } finally {
      recorded.close()
    }
  })
})
