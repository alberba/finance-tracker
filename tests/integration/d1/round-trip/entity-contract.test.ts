/**
 * Contrato por entidad (#621): el ejemplo fijo de cada entrada del registro
 * (`entity-registry.ts > example`) viaja Comando → aplicar → bootstrap →
 * decodificación → `State`, y cada campo llega igual, en el alta y en la
 * edición: un campo que solo viaje en el payload de `update` (o que el
 * `update` pierda yendo) hace fallar el test de su entidad. Sin DOM: la
 * capa es integración (SQLite real, regla 11 de TESTING_STANDARDS).
 *
 * La aserción es por subconjunto: el ejemplo declara los campos con valores
 * distintivos (nunca el defecto) y el resto de la fila puede traer lo suyo
 * (versión, timestamps, columnas de almacenamiento).
 */

import { describe, expect, it } from 'vitest'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as marketRepository from '../../../../src/db/repositories/market'
import * as recurringRulesRepository from '../../../../src/db/repositories/recurring-rules'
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

/** Fixed identities the examples reference; seeded directly, never through the contract itself. */
const SEED = {
  cashAccount: 'contract-seed-cash',
  secondCashAccount: 'contract-seed-cash-2',
  investmentAccount: 'contract-seed-investment',
  expenseCategory: 'contract-seed-expense-category',
  investmentCategory: 'contract-seed-investment-category',
  savingCategory: 'contract-seed-saving-category',
  rule: 'contract-seed-rule',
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
    // The movement's operation references a catalog instrument (#613): seed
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
