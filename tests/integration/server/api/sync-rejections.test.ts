import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as marketRepository from '../../../../src/db/repositories/market'
import * as recurringRulesRepository from '../../../../src/db/repositories/recurring-rules'
import * as syncRepository from '../../../../src/db/repositories/sync'
import * as transactionsRepository from '../../../../src/db/repositories/transactions'
import { applySyncBatch, type SyncBatchResult } from '../../../../src/lib/server/sync/apply-command'
import * as subscriptionsRepository from '../../../../src/db/repositories/subscriptions'
import { createTestDb, type TestDatabase } from '../setup'
import { seedAccount, seedCategory, seedUser } from '../repositories/fixtures'
import { runWithDb } from '../../../../src/db/database'

describe('sync commands that can never succeed are rejected, not retried (audit §2)', () => {
  let testDb: TestDatabase
  let userId: string

  beforeEach(async () => {
    testDb = createTestDb()
    userId = (await seedUser(testDb.db)).id
  })

  afterEach(() => {
    testDb.close()
  })

  async function expectRejectedAndFinalized(commandId: string, results: SyncBatchResult) {
    expect(results.results[0]).toMatchObject({ commandId, status: 'rejected' })
    expect(results.results[0].message).toBeTruthy()
    const row = await runWithDb(testDb.db, syncRepository.getCommand(userId, commandId))
    expect(row?.status).toBe('rejected')
    expect(row?.result).not.toBeNull()
  }

  it('rejects a create whose payload fails the entity schema and keeps processing the batch', async () => {
    const result = await runWithDb(
      testDb.db,
      applySyncBatch(userId, [
        {
          commandId: 'bad-create',
          action: 'create',
          entityType: 'account',
          data: { name: 'Sin kind' },
        },
        { commandId: 'after-bad', action: 'noop' },
      ]),
    )
    await expectRejectedAndFinalized('bad-create', result)
    expect(result.results[1].status).toBe('noop')
    expect(result.halted).toBe(false)
  })

  it("rejects a create carrying a field the entity schema doesn't declare, instead of dropping it silently (issue #138)", async () => {
    const result = await runWithDb(
      testDb.db,
      applySyncBatch(userId, [
        {
          commandId: 'unknown-field',
          action: 'create',
          entityType: 'account',
          data: {
            name: 'Cuenta',
            kind: 'cash',
            currency: 'EUR',
            openingBalance: 0,
            notARealColumn: 'x',
          },
        },
      ]),
    )
    await expectRejectedAndFinalized('unknown-field', result)
    const accounts = await runWithDb(testDb.db, accountsRepository.listByUser(userId))
    expect(accounts).toHaveLength(0)
  })

  it.each([
    ['account', { name: 'Cuenta', kind: 'checking', currency: 'EUR', openingBalance: 0 }],
    ['category', { name: 'Traspasos', kind: 'transfer' }],
    ['transaction', { type: 'transfer', date: '2026-01-01', amount: 1, currency: 'EUR' }],
    [
      'recurringRule',
      { name: 'Regla', type: 'transfer', amount: 1, currency: 'EUR', frequency: 'monthly' },
    ],
    [
      'recurringRule',
      {
        name: 'Regla',
        type: 'expense',
        side: 'swap',
        amount: 1,
        currency: 'EUR',
        frequency: 'monthly',
      },
    ],
    ['pendingMovement', { type: 'transfer', dueDate: '2026-01-01', amount: 1, currency: 'EUR' }],
  ] as const)(
    'rechaza un alta de %s con un valor que ningún dispositivo podría leer: %o',
    async (entityType, fields) => {
      const account = await seedAccount(testDb.db, userId)
      const rule = await runWithDb(
        testDb.db,
        recurringRulesRepository.create(userId, {
          name: 'Semilla',
          type: 'expense',
          amount: 1,
          currency: 'EUR',
          frequency: 'monthly',
        }),
      )
      const data = {
        ...fields,
        ...(entityType === 'transaction' ? { accountId: account.id } : {}),
        ...(entityType === 'pendingMovement' ? { recurringRuleId: rule.id } : {}),
      }
      const result = await runWithDb(
        testDb.db,
        applySyncBatch(userId, [{ commandId: 'unreadable', action: 'create', entityType, data }]),
      )
      await expectRejectedAndFinalized('unreadable', result)
    },
  )

  it('rejects an update whose patch fails the entity schema', async () => {
    const account = await seedAccount(testDb.db, userId)
    const result = await runWithDb(
      testDb.db,
      applySyncBatch(userId, [
        {
          commandId: 'bad-update',
          action: 'update',
          entityType: 'account',
          entityId: account.id,
          baseVersion: account.version,
          patch: { openingBalance: 'mucho' },
        },
      ]),
    )
    await expectRejectedAndFinalized('bad-update', result)
  })

  it('rejects a create that references an account the user does not own', async () => {
    const result = await runWithDb(
      testDb.db,
      applySyncBatch(userId, [
        {
          commandId: 'foreign-account',
          action: 'create',
          entityType: 'transaction',
          data: {
            accountId: 'local-account-id',
            type: 'investment',
            date: '2026-09-12',
            amount: 10,
            currency: 'EUR',
          },
        },
      ]),
    )
    await expectRejectedAndFinalized('foreign-account', result)
  })

  it('replays a rejection verbatim instead of re-running the mutation', async () => {
    const command = {
      commandId: 'replayed-bad',
      action: 'create' as const,
      entityType: 'account' as const,
      data: {},
    }
    await runWithDb(testDb.db, applySyncBatch(userId, [command]))
    const second = await runWithDb(testDb.db, applySyncBatch(userId, [command]))
    expect(second.results[0]).toMatchObject({ status: 'rejected', replayed: true })
  })

  it('rejects removing a category still referenced by a transaction (§2.6)', async () => {
    const account = await seedAccount(testDb.db, userId)
    const category = await seedCategory(testDb.db, userId)
    await runWithDb(
      testDb.db,
      transactionsRepository.create(userId, {
        accountId: account.id,
        categoryId: category.id,
        type: 'expense',
        date: '2026-09-12',
        amount: 5,
        currency: 'EUR',
      }),
    )

    const result = await runWithDb(
      testDb.db,
      applySyncBatch(userId, [
        {
          commandId: 'remove-used-category',
          action: 'remove',
          entityType: 'category',
          entityId: category.id,
          baseVersion: category.version,
        },
      ]),
    )

    await expectRejectedAndFinalized('remove-used-category', result)
    expect(
      await runWithDb(testDb.db, accountsRepository.getCategory(userId, category.id)),
    ).toBeDefined()
  })

  it('rejects removing an account still referenced by a transaction (§2.6)', async () => {
    const account = await seedAccount(testDb.db, userId)
    await runWithDb(
      testDb.db,
      transactionsRepository.create(userId, {
        accountId: account.id,
        type: 'expense',
        date: '2026-09-12',
        amount: 5,
        currency: 'EUR',
      }),
    )

    const result = await runWithDb(
      testDb.db,
      applySyncBatch(userId, [
        {
          commandId: 'remove-used-account',
          action: 'remove',
          entityType: 'account',
          entityId: account.id,
          baseVersion: account.version,
        },
      ]),
    )

    await expectRejectedAndFinalized('remove-used-account', result)
    expect(await runWithDb(testDb.db, accountsRepository.get(userId, account.id))).toBeDefined()
  })

  it('still removes an unreferenced category', async () => {
    const category = await seedCategory(testDb.db, userId)
    const result = await runWithDb(
      testDb.db,
      applySyncBatch(userId, [
        {
          commandId: 'remove-free-category',
          action: 'remove',
          entityType: 'category',
          entityId: category.id,
          baseVersion: category.version,
        },
      ]),
    )
    expect(result.results[0].status).toBe('applied')
  })

  it('rechaza la edición que choca con un instrumento de otro usuario y aplica el siguiente comando', async () => {
    const other = await seedUser(testDb.db)
    const theirs = await runWithDb(
      testDb.db,
      marketRepository.createUserInstrument(other.id, {
        symbol: 'BTC',
        type: 'crypto',
        currency: 'EUR',
      }),
    )
    const mine = await runWithDb(
      testDb.db,
      marketRepository.createUserInstrument(userId, {
        symbol: 'BTC',
        type: 'etf',
        currency: 'EUR',
      }),
    )
    const catalogBefore = await runWithDb(testDb.db, marketRepository.listInstruments())

    const result = await runWithDb(
      testDb.db,
      applySyncBatch(userId, [
        {
          commandId: 'clashing-ticker',
          action: 'update',
          entityType: 'userInstrument',
          entityId: mine.id,
          baseVersion: mine.version,
          patch: { type: 'crypto', provider: 'yahoo', quoteSymbol: 'BTC-EUR' },
        },
        {
          commandId: 'after-clash',
          action: 'create',
          entityType: 'account',
          data: { name: 'Ahorro', kind: 'cash', currency: 'EUR', openingBalance: 0 },
        },
      ]),
    )

    await expectRejectedAndFinalized('clashing-ticker', result)
    expect(result.results[0].message).toBe('Ese símbolo ya lo usa otro instrumento.')
    expect(JSON.stringify(result.results[0])).not.toContain(theirs.instrumentId)
    expect(result.results[1].status).toBe('applied')
    expect(await runWithDb(testDb.db, marketRepository.listInstruments())).toEqual(catalogBefore)
  })

  it('rechaza una edición con una referencia rota sin llamarla duplicada', async () => {
    const account = await seedAccount(testDb.db, userId)
    const category = await seedCategory(testDb.db, userId)
    const subscription = await runWithDb(
      testDb.db,
      subscriptionsRepository.create(userId, {
        name: 'Música',
        amount: 9.99,
        currency: 'EUR',
        frequency: 'monthly',
        startDate: '2026-01-05',
        nextChargeDate: '2026-02-05',
        accountId: account.id,
        categoryId: category.id,
      }),
    )

    const result = await runWithDb(
      testDb.db,
      applySyncBatch(userId, [
        {
          commandId: 'broken-reference',
          action: 'update',
          entityType: 'subscription',
          entityId: subscription.id,
          baseVersion: subscription.version,
          patch: { accountId: '' },
        },
      ]),
    )

    await expectRejectedAndFinalized('broken-reference', result)
    expect(result.results[0].message).toBe('El cambio tiene datos que no son válidos.')
  })
})
