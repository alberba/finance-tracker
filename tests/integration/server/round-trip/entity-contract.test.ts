/**
 * Contrato por entidad (#621): el ejemplo fijo de cada entrada del registro
 * (`entity-registry.ts > example`) viaja Comando → aplicar → bootstrap →
 * decodificación → `State`, y cada campo llega igual, en el alta y en la
 * edición: un campo que solo viaje en el payload de `update` (o que el
 * `update` pierda yendo) hace fallar el test de su entidad. El alta pasa
 * además por la copia JSON (#630): exportar → importar en otro usuario →
 * exportar devuelve la misma fila, así que un campo que el decodificador de
 * copia de la entidad pierda también la hace fallar. Sin DOM: la capa es
 * integración (SQLite real, regla 11 de TESTING_STANDARDS).
 *
 * La aserción es por subconjunto: el ejemplo declara los campos con valores
 * distintivos (nunca el defecto) y el resto de la fila puede traer lo suyo
 * (versión, timestamps, columnas de almacenamiento).
 */

import { describe, expect, it, vi } from 'vitest'
import type { AuthPrincipal } from '../../../../src/lib/server/auth/principal'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as marketRepository from '../../../../src/db/repositories/market'
import * as recurringRulesRepository from '../../../../src/db/repositories/recurring-rules'
import * as subscriptionsRepository from '../../../../src/db/repositories/subscriptions'
import { users } from '../../../../src/db/schema'
import { runWithDb } from '../../../../src/db/database'
import type { Db } from '../../../../src/db/client'
import { applySyncBatch } from '../../../../src/lib/server/sync/apply-command'
import { SYNC_ENTITY_REGISTRY } from '../../../../src/lib/server/sync/entity-registry'
import {
  SYNC_ENTITY_TYPES,
  type SyncEntityType,
} from '../../../../src/lib/server/sync/command-schemas'
import { buildBootstrapPayload } from '../../../../src/lib/server/bootstrap-payload'
import { parseSyncBootstrap, STATE_COLLECTIONS } from '../../../../src/lib/client/sync-read-model'
import { projectSyncState } from '../../../../src/lib/client/state-projection'
import { createTestDb, type TestDatabase } from '../setup'

let currentDb: TestDatabase['db']
vi.mock('../../../../src/db/client', () => ({
  getDb: () => currentDb,
}))

/** Fixed identities the examples reference; seeded directly, never through the contract itself. */
const SEED = {
  cashAccount: 'contract-seed-cash',
  secondCashAccount: 'contract-seed-cash-2',
  investmentAccount: 'contract-seed-investment',
  expenseCategory: 'contract-seed-expense-category',
  investmentCategory: 'contract-seed-investment-category',
  savingCategory: 'contract-seed-saving-category',
  rule: 'contract-seed-rule',
  subscription: 'contract-seed-subscription',
  catalogInstrument: 'contract-catalog-instrument',
} as const

const CONTRACT_YEAR = 2026
const CONTRACT_NOW = '2026-06-15T10:00:00.000Z'

function subsetMatches(received: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    return (
      Array.isArray(received) &&
      received.length === expected.length &&
      expected.every((item, index) => subsetMatches(received[index], item))
    )
  }
  if (expected !== null && typeof expected === 'object') {
    if (received === null || typeof received !== 'object') return false
    return Object.entries(expected).every(([key, value]) =>
      subsetMatches((received as Record<string, unknown>)[key], value),
    )
  }
  return Object.is(received, expected)
}

type Row = Record<string, unknown>

const VOLATILE_KEYS = new Set(['id', 'userId', 'createdAt', 'updatedAt', 'version'])
const REFERENCE_KEYS = new Set([
  'accountId',
  'destinationAccountId',
  'categoryId',
  'recurringRuleId',
  'subscriptionId',
  'snapshotId',
  'contributionId',
])

/**
 * One exported collection with the server-minted ids and timestamps removed
 * and each reference replaced by the name of the row it points at, so the
 * same data held by two users compares equal.
 */
function comparableCollection(exported: Row, collection: string): unknown {
  const names = new Map<string, string>()
  for (const key of ['accounts', 'categories', 'recurringRules', 'subscriptions']) {
    for (const row of exported[key] as Row[]) names.set(String(row.id), String(row.name))
  }
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(
      Object.entries(value as Row)
        .filter(([key]) => !VOLATILE_KEYS.has(key))
        .map(([key, field]) => [
          key,
          REFERENCE_KEYS.has(key) && typeof field === 'string'
            ? `→${names.get(field) ?? '?'}`
            : strip(field),
        ]),
    )
  }
  return strip(exported[collection])
}

async function exportFor(principal: AuthPrincipal): Promise<Row> {
  const { GET } = await import('../../../../src/pages/api/data/export')
  return (await (await GET({ locals: { principal } } as never)).json()) as Row
}

async function importFor(principal: AuthPrincipal, backup: Row): Promise<Row> {
  const { POST } = await import('../../../../src/pages/api/data/import')
  const url = new URL('https://example.test/api/data/import?mode=replace')
  const response = await POST({
    request: new Request(url.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(backup),
    }),
    locals: { principal },
    url,
  } as never)
  expect(response.status).toBe(200)
  return (await response.json()) as Row
}

function principalFor(user: { id: string; email: string }): AuthPrincipal {
  return { userId: user.id, email: user.email, provider: 'better-auth', subject: user.id }
}

function expectSubset(received: unknown, expected: unknown, label: string): void {
  expect(
    subsetMatches(received, expected),
    `${label}\nrecibido: ${JSON.stringify(received)}\nesperado (subconjunto): ${JSON.stringify(expected)}`,
  ).toBe(true)
}

async function seedPrerequisites(testDb: TestDatabase, userId: string, entityType: SyncEntityType) {
  const db = testDb.db
  await runWithDb(
    db,
    accountsRepository.create(userId, {
      id: SEED.cashAccount,
      name: 'Contrato efectivo',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  await runWithDb(
    db,
    accountsRepository.create(userId, {
      id: SEED.secondCashAccount,
      name: 'Contrato efectivo 2',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  await runWithDb(
    db,
    accountsRepository.create(userId, {
      id: SEED.investmentAccount,
      name: 'Contrato inversión',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  await runWithDb(
    db,
    accountsRepository.createCategory(userId, {
      id: SEED.expenseCategory,
      name: 'Contrato gasto',
      kind: 'expense',
    }),
  )
  await runWithDb(
    db,
    accountsRepository.createCategory(userId, {
      id: SEED.investmentCategory,
      name: 'Contrato inversión',
      kind: 'investment',
    }),
  )
  await runWithDb(
    db,
    accountsRepository.createCategory(userId, {
      id: SEED.savingCategory,
      name: 'Contrato ahorro',
      kind: 'saving',
    }),
  )
  await runWithDb(
    db,
    recurringRulesRepository.create(userId, {
      id: SEED.rule,
      name: 'Regla semilla',
      type: 'expense',
      accountId: SEED.cashAccount,
      categoryId: SEED.expenseCategory,
      amount: 10,
      currency: 'EUR',
      frequency: 'monthly',
      startDate: '2026-01-01',
      nextRunDate: '2026-02-01',
    }),
  )
  if (entityType === 'transaction') {
    // A charge names its subscription, and the backup must remap that name.
    await runWithDb(
      db,
      subscriptionsRepository.create(userId, {
        id: SEED.subscription,
        name: 'Suscripción semilla',
        accountId: SEED.cashAccount,
        amount: 10,
        currency: 'EUR',
        frequency: 'monthly',
        startDate: '2026-03-14',
        nextChargeDate: '2026-04-14',
      }),
    )
  }
  if (
    ['transaction', 'recurringRule', 'pendingMovement', 'stockeventsMapping'].includes(entityType)
  ) {
    // The operation of a movement or recurring template, and a mapping, reference a catalog instrument (#613/#654): seed
    // the catalog row and its tracking row so the projection can resolve it.
    // The catalog id is generated by its repository, so the row is inserted
    // with the example's fixed id straight into SQLite.
    testDb.sqlite
      .prepare(
        'insert into market_instruments (id, symbol, normalized_symbol, market, provider, quote_symbol, name, asset_class, currency, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        SEED.catalogInstrument,
        'VWCE',
        'VWCE',
        'XETRA',
        'yahoo',
        'VWCE.DE',
        null,
        'etf',
        'EUR',
        CONTRACT_NOW,
        CONTRACT_NOW,
      )
    await runWithDb(
      db,
      marketRepository.createUserInstrument(userId, {
        instrumentId: SEED.catalogInstrument,
      }),
    )
  }
}

describe('contrato por entidad: cada campo cruza Comando → State (#621)', () => {
  for (const entityType of SYNC_ENTITY_TYPES) {
    it(`${entityType}: el ejemplo del registro llega igual al State`, async () => {
      const example = SYNC_ENTITY_REGISTRY[entityType].example
      expect(example, `${entityType} sin ejemplo en el registro`).toBeDefined()
      const testDb = createTestDb()
      currentDb = testDb.db
      try {
        const [user] = await testDb.db
          .insert(users)
          .values({
            email: `contract-${entityType}@example.com`,
            createdAt: CONTRACT_NOW,
            updatedAt: CONTRACT_NOW,
          })
          .returning()
        await seedPrerequisites(testDb, user.id, entityType)

        const applied = await runWithDb(
          testDb.db as unknown as Db,
          applySyncBatch(user.id, [
            {
              commandId: `contract-${entityType}`,
              action: 'create',
              entityType,
              data: example.command as Record<string, unknown>,
            },
          ]),
        )
        expect(
          applied.results[0].status,
          `${entityType}: ${JSON.stringify(applied.results[0])}`,
        ).toBe('applied')

        const payload = await runWithDb(
          testDb.db as unknown as Db,
          buildBootstrapPayload(user.id, CONTRACT_YEAR),
        )
        const collection = SYNC_ENTITY_REGISTRY[entityType].collection
        const rows = payload[collection as keyof typeof payload] as Array<Record<string, unknown>>
        const bootstrapRow = rows.find((row) => row.id === (example.command as { id: string }).id)
        expect(bootstrapRow, `${entityType}: sin fila en el bootstrap`).toBeDefined()
        expectSubset(bootstrapRow, example.bootstrap, `${entityType} en el bootstrap`)

        const state = projectSyncState(parseSyncBootstrap(payload), CONTRACT_YEAR)
        const landed = STATE_COLLECTIONS[entityType](state).find((item) =>
          subsetMatches(item, example.state),
        )
        expect(landed, `${entityType}: ningún elemento del State casa el ejemplo`).toBeDefined()

        // La copia JSON: exportar → importar en otro usuario → exportar
        // devuelve la colección igual, campo a campo (#630).
        const backup = await exportFor(principalFor(user))
        const [restoredUser] = await testDb.db
          .insert(users)
          .values({
            email: `contract-${entityType}-restored@example.com`,
            createdAt: CONTRACT_NOW,
            updatedAt: CONTRACT_NOW,
          })
          .returning()
        const restoredPrincipal = principalFor(restoredUser)
        const importResult = await importFor(restoredPrincipal, backup)
        expect(importResult.skipped, `${entityType}: filas omitidas al importar`).toEqual({})
        const restored = await exportFor(restoredPrincipal)
        expect((backup[collection] as Row[]).length, `${entityType}: copia vacía`).toBeGreaterThan(
          0,
        )
        expect(
          comparableCollection(restored, collection),
          `${entityType}: exportar → importar → exportar`,
        ).toEqual(comparableCollection(backup, collection))

        // La edición recorre el mismo camino con su propio ejemplo: un
        // campo que solo exista en el payload de `update` no puede perderse
        // sin que este test falle.
        const updated = await runWithDb(
          testDb.db as unknown as Db,
          applySyncBatch(user.id, [
            {
              commandId: `contract-${entityType}-update`,
              action: 'update',
              entityType,
              entityId: (example.command as { id: string }).id,
              baseVersion: bootstrapRow?.version as number,
              patch: example.update.command as Record<string, unknown>,
            },
          ]),
        )
        expect(
          updated.results[0].status,
          `${entityType} (update): ${JSON.stringify(updated.results[0])}`,
        ).toBe('applied')

        const updatedPayload = await runWithDb(
          testDb.db as unknown as Db,
          buildBootstrapPayload(user.id, CONTRACT_YEAR),
        )
        const updatedRows = updatedPayload[collection as keyof typeof updatedPayload] as Array<
          Record<string, unknown>
        >
        const updatedRow = updatedRows.find(
          (row) => row.id === (example.command as { id: string }).id,
        )
        expect(updatedRow, `${entityType} (update): sin fila en el bootstrap`).toBeDefined()
        expectSubset(updatedRow, example.update.bootstrap, `${entityType} (update) en el bootstrap`)

        const updatedState = projectSyncState(parseSyncBootstrap(updatedPayload), CONTRACT_YEAR)
        const updatedLanded = STATE_COLLECTIONS[entityType](updatedState).find((item) =>
          subsetMatches(item, example.update.state),
        )
        expect(
          updatedLanded,
          `${entityType} (update): ningún elemento del State casa el ejemplo`,
        ).toBeDefined()
      } finally {
        testDb.close()
      }
    })
  }
})
