import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as accountsRepo from '../../../src/db/repositories/accounts'
import * as integrationsRepo from '../../../src/db/repositories/integrations'
import * as marketRepo from '../../../src/db/repositories/market'
import * as pendingMovementsRepo from '../../../src/db/repositories/pending-movements'
import * as recurringRulesRepo from '../../../src/db/repositories/recurring-rules'
import * as syncRepo from '../../../src/db/repositories/sync'
import * as transactionsRepo from '../../../src/db/repositories/transactions'
import { runWithDb } from '../../../src/db/database'
import { resolveOccurrence } from '../../../src/lib/server/recurring/resolve-occurrence'
import { applySyncBatch } from '../../../src/lib/server/sync/apply-command'
import { buildBootstrapPayload } from '../../../src/lib/server/bootstrap-payload'
import { parseSyncBootstrap } from '../../../src/lib/client/sync-read-model'
import { projectSyncState } from '../../../src/lib/client/state-projection'
import { createTestDb, type TestDatabase } from './setup'
import { seedUser } from './repositories/fixtures'

const NOW = '2026-06-15T10:00:00.000Z'
const LINKED_AT = '2026-04-01T12:00:00.000Z'

type Db = TestDatabase['db']

async function seedExpenseTemplate(db: Db, userId: string, dueDate = '2026-04-01') {
  const account = await runWithDb(
    db,
    accountsRepo.create(userId, {
      id: 'cash-main',
      name: 'Corriente',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const category = await runWithDb(
    db,
    accountsRepo.createCategory(userId, { id: 'cat-home', name: 'Vivienda', kind: 'expense' }),
  )
  const rule = await runWithDb(
    db,
    recurringRulesRepo.create(userId, {
      id: 'rule-rent',
      name: 'Alquiler',
      type: 'expense',
      accountId: account.id,
      categoryId: category.id,
      amount: 900,
      currency: 'EUR',
      frequency: 'monthly',
      startDate: '2026-01-01',
      nextRunDate: dueDate,
    }),
  )
  return { account, category, rule }
}

async function seedExpenseOccurrence(db: Db, userId: string, dueDate = '2026-04-01') {
  const { account, category, rule } = await seedExpenseTemplate(db, userId, dueDate)
  const occurrence = await runWithDb(
    db,
    pendingMovementsRepo.create(userId, {
      id: 'occ-rent',
      recurringRuleId: rule.id,
      accountId: account.id,
      categoryId: category.id,
      amount: 900,
      currency: 'EUR',
      dueDate,
      type: 'expense',
      description: 'Alquiler',
      status: 'pending',
    }),
  )
  return { account, category, rule, occurrence }
}

async function seedInvestmentScenario(db: Db, userId: string) {
  const cash = await runWithDb(
    db,
    accountsRepo.create(userId, {
      id: 'cash-invest',
      name: 'Corriente',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 1000,
    }),
  )
  const broker = await runWithDb(
    db,
    accountsRepo.create(userId, {
      id: 'broker-invest',
      name: 'Broker',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const category = await runWithDb(
    db,
    accountsRepo.createCategory(userId, {
      id: 'cat-invest',
      name: 'Cripto',
      kind: 'investment',
    }),
  )
  const instrument = await runWithDb(
    db,
    marketRepo.createInstrument({
      symbol: 'BTC',
      market: 'cripto',
      type: 'crypto',
      currency: 'EUR',
    }),
  )
  await runWithDb(db, marketRepo.createUserInstrument(userId, { instrumentId: instrument.id }))
  const rule = await runWithDb(
    db,
    recurringRulesRepo.create(userId, {
      id: 'rule-buy',
      name: 'Compra recurrente',
      type: 'investment',
      accountId: cash.id,
      destinationAccountId: broker.id,
      categoryId: category.id,
      amount: 201,
      currency: 'EUR',
      frequency: 'monthly',
      startDate: '2026-01-01',
      nextRunDate: '2026-04-01',
      instrumentId: instrument.id,
      side: 'buy',
      units: 2,
      unitPrice: 100,
      fee: 1,
      time: '10:00',
    }),
  )
  const connection = await runWithDb(
    db,
    integrationsRepo.createConnection(userId, {
      provider: 'broker-x',
      accountId: cash.id,
      cursor: 'cursor-1',
    }),
  )
  const operation = await runWithDb(
    db,
    integrationsRepo.createProviderOperation(userId, {
      connectionId: connection.id,
      provider: connection.provider,
      externalId: 'ext-buy-1',
      executedAt: '2026-04-01T09:30:00.000Z',
      timeZone: 'Europe/Madrid',
      side: 'buy',
      instrumentId: instrument.id,
      symbol: 'BTC',
      quantity: '2',
      unitPrice: '100',
      fee: '1',
      amount: '201',
      currency: 'EUR',
      compatibility: 'compatible',
    }),
  )
  const occurrence = await runWithDb(
    db,
    pendingMovementsRepo.create(userId, {
      id: 'occ-buy',
      recurringRuleId: rule.id,
      accountId: cash.id,
      destinationAccountId: broker.id,
      categoryId: category.id,
      amount: 201,
      currency: 'EUR',
      dueDate: '2026-04-01',
      type: 'investment',
      description: 'Compra recurrente',
      instrumentId: instrument.id,
      side: 'buy',
      units: 2,
      unitPrice: 100,
      fee: 1,
      time: '10:00',
      status: 'pending',
    }),
  )
  return { cash, broker, category, instrument, rule, connection, operation, occurrence }
}

async function pendingMovementUpdate(
  db: Db,
  userId: string,
  commandId: string,
  occurrence: { id: string; version?: number },
  patch: Record<string, unknown>,
) {
  const result = await runWithDb(
    db,
    applySyncBatch(userId, [
      {
        commandId,
        action: 'update',
        entityType: 'pendingMovement',
        entityId: occurrence.id,
        baseVersion: occurrence.version ?? 1,
        patch,
      },
    ]),
  )
  return result.results[0]
}

describe('resolución idempotente de ocurrencias (#657)', () => {
  let testDb: TestDatabase

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(NOW))
    testDb = createTestDb()
  })

  afterEach(() => {
    testDb.close()
    vi.useRealTimers()
  })

  it('un create duplicado de la misma clave natural devuelve la ocurrencia canónica como noop', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const { account, category, rule } = await seedExpenseTemplate(db, user.id)
    const data = (id: string) => ({
      id,
      recurringRuleId: rule.id,
      accountId: account.id,
      categoryId: category.id,
      amount: 900,
      currency: 'EUR',
      dueDate: '2026-04-01',
      type: 'expense',
      description: 'Alquiler',
      status: 'pending',
    })

    const first = await runWithDb(
      db,
      applySyncBatch(user.id, [
        {
          commandId: 'create-occ-a',
          action: 'create',
          entityType: 'pendingMovement',
          data: data('local-a'),
        },
      ]),
    )
    const duplicate = await runWithDb(
      db,
      applySyncBatch(user.id, [
        {
          commandId: 'create-occ-b',
          action: 'create',
          entityType: 'pendingMovement',
          data: data('local-b'),
        },
      ]),
    )

    expect(first.results[0]).toMatchObject({
      status: 'applied',
      entityId: 'local-a',
    })
    expect(duplicate.results[0]).toMatchObject({
      status: 'noop',
      entityId: 'local-a',
      occurrenceId: 'local-a',
      resolution: { occurrenceId: 'local-a', transactionId: null },
    })
    expect(await runWithDb(db, pendingMovementsRepo.listByUser(user.id))).toHaveLength(1)
    expect(await runWithDb(db, pendingMovementsRepo.get(user.id, 'local-b'))).toBeUndefined()
    const changes = await runWithDb(db, syncRepo.listChangesSince(user.id, 0))
    expect(changes.filter((change) => change.entityType === 'pendingMovement')).toHaveLength(1)

    // Replaying the same commandId returns the stored canonical result.
    const replay = await runWithDb(
      db,
      applySyncBatch(user.id, [
        {
          commandId: 'create-occ-b',
          action: 'create',
          entityType: 'pendingMovement',
          data: data('local-b'),
        },
      ]),
    )
    expect(replay.results[0]).toMatchObject({
      status: 'noop',
      replayed: true,
      entityId: 'local-a',
      resolution: { occurrenceId: 'local-a', transactionId: null },
    })
    expect(await runWithDb(db, syncRepo.listChangesSince(user.id, 0))).toHaveLength(1)

    // Two devices racing to create another occurrence converge on one row and
    // never surface a unique-constraint 500 or leave the command processing.
    const dueDate = '2026-05-01'
    const raceData = (id: string) => ({ ...data(id), dueDate })
    const racers = await Promise.all([
      runWithDb(
        db,
        applySyncBatch(user.id, [
          {
            commandId: 'race-create-c',
            action: 'create',
            entityType: 'pendingMovement',
            data: raceData('local-c'),
          },
        ]),
      ),
      runWithDb(
        db,
        applySyncBatch(user.id, [
          {
            commandId: 'race-create-d',
            action: 'create',
            entityType: 'pendingMovement',
            data: raceData('local-d'),
          },
        ]),
      ),
    ])
    const raceOutcomes = racers.map((result) => result.results[0])
    expect(raceOutcomes.map((outcome) => outcome.status).sort()).toEqual(['applied', 'noop'])
    expect(new Set(raceOutcomes.map((outcome) => outcome.entityId)).size).toBe(1)
    expect(raceOutcomes.every((outcome) => outcome.occurrenceId === outcome.entityId)).toBe(true)
    expect(
      (await runWithDb(db, pendingMovementsRepo.listByUser(user.id))).filter(
        (row) => row.dueDate === dueDate,
      ),
    ).toHaveLength(1)
    for (const commandId of ['race-create-c', 'race-create-d']) {
      expect((await runWithDb(db, syncRepo.getCommand(user.id, commandId)))?.status).not.toBe(
        'processing',
      )
    }
  })

  it('una ocurrencia cumplida no cambia de movimiento por update genérico, ni siquiera rebasado', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const { account, category, occurrence } = await seedExpenseOccurrence(db, user.id)
    const movement = (id: string, description: string) =>
      runWithDb(
        db,
        transactionsRepo.create(user.id, {
          id,
          accountId: account.id,
          categoryId: category.id,
          type: 'expense',
          date: '2026-04-01',
          description,
          amount: -900,
          currency: 'EUR',
        }),
      )
    const first = await movement('tx-a', 'Alquiler A')
    const second = await movement('tx-b', 'Alquiler B')

    const confirmed = await pendingMovementUpdate(db, user.id, 'confirm-to-a', occurrence, {
      status: 'confirmed',
      transactionId: first.id,
    })
    expect(confirmed).toMatchObject({
      status: 'applied',
      entityId: occurrence.id,
      occurrenceId: occurrence.id,
      transactionId: first.id,
      resolution: { occurrenceId: occurrence.id, transactionId: first.id },
    })
    const confirmedRow = await runWithDb(db, pendingMovementsRepo.get(user.id, occurrence.id))
    expect(confirmedRow).toMatchObject({
      status: 'confirmed',
      transactionId: first.id,
      version: 2,
    })
    const changesAfterConfirm = await runWithDb(db, syncRepo.listChangesSince(user.id, 0))

    const relink = await pendingMovementUpdate(db, user.id, 'relink-to-b', confirmedRow!, {
      status: 'confirmed',
      transactionId: second.id,
      description: 'Intento de reenlace',
    })
    expect(relink).toMatchObject({
      status: 'noop',
      entityId: occurrence.id,
      occurrenceId: occurrence.id,
      transactionId: first.id,
      resolution: { occurrenceId: occurrence.id, transactionId: first.id },
    })

    // A stale baseVersion would have triggered an ADR 0003 rebase on the
    // client; the guard runs before it and keeps the canonical link.
    const staleRebase = await pendingMovementUpdate(db, user.id, 'stale-relink', occurrence, {
      status: 'confirmed',
      transactionId: second.id,
    })
    expect(staleRebase).toMatchObject({
      status: 'noop',
      transactionId: first.id,
      occurrenceId: occurrence.id,
    })

    await expect(
      runWithDb(
        db,
        pendingMovementsRepo.update(
          user.id,
          occurrence.id,
          { transactionId: second.id, status: 'confirmed' },
          2,
        ),
      ),
    ).rejects.toThrow(/cumplida/i)
    await expect(
      runWithDb(
        db,
        pendingMovementsRepo.update(
          user.id,
          occurrence.id,
          { transactionId: null, status: 'pending' },
          2,
        ),
      ),
    ).rejects.toThrow(/cumplida/i)

    expect(await runWithDb(db, pendingMovementsRepo.get(user.id, occurrence.id))).toMatchObject({
      status: 'confirmed',
      transactionId: first.id,
      description: 'Alquiler',
      version: 2,
    })
    expect(await runWithDb(db, syncRepo.listChangesSince(user.id, 0))).toHaveLength(
      changesAfterConfirm.length,
    )

    // Editing an open occurrence and skipping/cancelling it keep working.
    const open = await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, {
        id: 'occ-open',
        recurringRuleId: (await runWithDb(db, pendingMovementsRepo.get(user.id, occurrence.id)))!
          .recurringRuleId!,
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        dueDate: '2026-05-01',
        type: 'expense',
        description: 'Alquiler',
      }),
    )
    const edited = await pendingMovementUpdate(db, user.id, 'edit-open', open, {
      amount: 950,
      description: 'Alquiler ajustado',
    })
    expect(edited.status).toBe('applied')
    const editedRow = await runWithDb(db, pendingMovementsRepo.get(user.id, open.id))
    expect(editedRow).toMatchObject({
      amount: 950,
      description: 'Alquiler ajustado',
      version: 2,
    })
    const skipped = await pendingMovementUpdate(db, user.id, 'skip-open', editedRow!, {
      status: 'skipped',
    })
    expect(skipped.status).toBe('applied')
    expect(await runWithDb(db, pendingMovementsRepo.get(user.id, open.id))).toMatchObject({
      status: 'skipped',
    })
  })

  it('resolveOccurrence es idempotente con un movimiento existente y devuelve los ids canónicos', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const { account, category, occurrence } = await seedExpenseOccurrence(db, user.id)
    const transaction = await runWithDb(
      db,
      transactionsRepo.create(user.id, {
        id: 'tx-own',
        accountId: account.id,
        categoryId: category.id,
        type: 'expense',
        date: '2026-04-01',
        description: 'Alquiler',
        amount: -900,
        currency: 'EUR',
      }),
    )

    const first = await runWithDb(
      db,
      resolveOccurrence(user.id, { occurrenceId: occurrence.id, transactionId: transaction.id }),
    )
    expect(first).toMatchObject({
      status: 'applied',
      occurrenceId: occurrence.id,
      transactionId: transaction.id,
      createdOccurrence: false,
      createdTransaction: false,
      updatedTransaction: false,
      occurrence: { status: 'confirmed', transactionId: transaction.id, version: 2 },
      transaction: { id: transaction.id, version: 1 },
    })
    const changesAfterFirst = await runWithDb(db, syncRepo.listChangesSince(user.id, 0))
    expect(changesAfterFirst.map((change) => `${change.entityType}:${change.changeType}`)).toEqual([
      'pendingMovement:update',
    ])

    const repeated = await runWithDb(
      db,
      resolveOccurrence(user.id, { occurrenceId: occurrence.id, transactionId: transaction.id }),
    )
    expect(repeated).toMatchObject({
      status: 'noop',
      occurrenceId: occurrence.id,
      transactionId: transaction.id,
      occurrence: { version: 2 },
      transaction: { id: transaction.id, version: 1 },
    })
    expect(await runWithDb(db, syncRepo.listChangesSince(user.id, 0))).toHaveLength(
      changesAfterFirst.length,
    )

    const competing = await runWithDb(
      db,
      resolveOccurrence(user.id, {
        occurrenceId: occurrence.id,
        transaction: {
          id: 'tx-other',
          accountId: account.id,
          categoryId: category.id,
          type: 'expense',
          date: '2026-04-01',
          amount: -900,
          currency: 'EUR',
        },
      }),
    )
    expect(competing).toMatchObject({
      status: 'conflict',
      occurrenceId: occurrence.id,
      transactionId: transaction.id,
      occurrence: { transactionId: transaction.id },
    })
    expect(await runWithDb(db, transactionsRepo.get(user.id, 'tx-other'))).toBeUndefined()
    expect(await runWithDb(db, pendingMovementsRepo.get(user.id, occurrence.id))).toMatchObject({
      status: 'confirmed',
      transactionId: transaction.id,
      version: 2,
    })
  })

  it('resuelve desde un registro externo y desde el camino de comando con las mismas filas y cambios', async () => {
    const commandDb = createTestDb()
    const providerDb = createTestDb()
    try {
      const commandUser = await seedUser(commandDb.db)
      const providerUser = await seedUser(providerDb.db)
      const commandSeed = await seedExpenseOccurrence(commandDb.db, commandUser.id)
      const providerSeed = await seedExpenseOccurrence(providerDb.db, providerUser.id)

      const movementData = (accountId: string, categoryId: string) => ({
        id: 'tx-resolution',
        accountId,
        categoryId,
        type: 'expense',
        date: '2026-04-01',
        description: 'Alquiler',
        amount: -900,
        currency: 'EUR',
      })

      const commandResult = await runWithDb(
        commandDb.db,
        applySyncBatch(commandUser.id, [
          {
            commandId: 'create-movement',
            action: 'create',
            entityType: 'transaction',
            data: movementData(commandSeed.account.id, commandSeed.category.id),
          },
          {
            commandId: 'confirm-occurrence',
            action: 'update',
            entityType: 'pendingMovement',
            entityId: commandSeed.occurrence.id,
            baseVersion: commandSeed.occurrence.version,
            patch: { status: 'confirmed', transactionId: 'tx-resolution' },
          },
        ]),
      )
      expect(commandResult.results.map((result) => result.status)).toEqual(['applied', 'applied'])

      const providerResult = await runWithDb(
        providerDb.db,
        resolveOccurrence(providerUser.id, {
          occurrenceId: providerSeed.occurrence.id,
          transaction: movementData(providerSeed.account.id, providerSeed.category.id),
        }),
      )
      expect(providerResult).toMatchObject({
        status: 'applied',
        occurrenceId: 'occ-rent',
        transactionId: 'tx-resolution',
        createdTransaction: true,
      })

      const commandBootstrap = await runWithDb(commandDb.db, buildBootstrapPayload(commandUser.id))
      const providerBootstrap = await runWithDb(
        providerDb.db,
        buildBootstrapPayload(providerUser.id),
      )
      const stripOwnerAndTimestamps = (row: Record<string, unknown>) => {
        const { userId: _userId, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = row
        void _userId
        void _createdAt
        void _updatedAt
        return rest
      }
      expect(stripOwnerAndTimestamps(providerBootstrap.pendingMovements[0])).toEqual(
        stripOwnerAndTimestamps(commandBootstrap.pendingMovements[0]),
      )
      expect(stripOwnerAndTimestamps(providerBootstrap.transactions[0])).toEqual(
        stripOwnerAndTimestamps(commandBootstrap.transactions[0]),
      )

      const commandChanges = await runWithDb(
        commandDb.db,
        syncRepo.listChangesSince(commandUser.id, 0),
      )
      const providerChanges = await runWithDb(
        providerDb.db,
        syncRepo.listChangesSince(providerUser.id, 0),
      )
      const normalizedChanges = (
        changes: Awaited<ReturnType<typeof syncRepo.listChangesSince>> extends never
          ? never
          : Array<{
              entityType: string
              entityId: string
              changeType: string
              payload: string | null
            }>,
      ) =>
        changes.map((change) => ({
          entityType: change.entityType,
          entityId: change.entityId,
          changeType: change.changeType,
          payload: change.payload
            ? stripOwnerAndTimestamps(JSON.parse(change.payload) as Record<string, unknown>)
            : null,
        }))
      expect(normalizedChanges(providerChanges as never)).toEqual(
        normalizedChanges(commandChanges as never),
      )
    } finally {
      commandDb.close()
      providerDb.close()
    }
  })

  it('cumple una ocurrencia materializada desde un registro externo y la vincula atómicamente', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const seeded = await seedInvestmentScenario(db, user.id)
    // Remove the pre-created occurrence so the provider path materializes it.
    await runWithDb(db, pendingMovementsRepo.remove(user.id, seeded.occurrence.id, 1))

    const result = await runWithDb(
      db,
      resolveOccurrence(user.id, {
        recurringRuleId: seeded.rule.id,
        dueDate: '2026-04-01',
        externalRecord: {
          providerOperationId: seeded.operation.id,
          role: 'origin',
          reason: 'Coincidencia única de la conciliación',
          confidence: 'high',
          linkedAt: LINKED_AT,
        },
      }),
    )

    expect(result).toMatchObject({
      status: 'applied',
      transactionId: result.transactionId,
      createdOccurrence: true,
      createdTransaction: true,
      createdLink: true,
      occurrence: {
        recurringRuleId: seeded.rule.id,
        dueDate: '2026-04-01',
        status: 'confirmed',
        transactionId: result.transactionId,
        version: 1,
      },
      transaction: {
        type: 'investment',
        accountId: seeded.cash.id,
        destinationAccountId: seeded.broker.id,
        categoryId: seeded.category.id,
        date: '2026-04-01',
        time: '11:30:00',
        amount: 201,
        currency: 'EUR',
        version: 1,
        tradeDetail: {
          instrumentId: seeded.instrument.id,
          side: 'buy',
          units: 2,
          unitPrice: 100,
          fee: 1,
        },
      },
      link: {
        provider: 'broker-x',
        connectionId: seeded.connection.id,
        providerOperationId: seeded.operation.id,
        transactionId: result.transactionId,
        role: 'origin',
        reason: 'Coincidencia única de la conciliación',
        confidence: 'high',
        linkedAt: LINKED_AT,
        version: 1,
      },
    })
    expect(result.occurrenceId).toBe(result.occurrence?.id)
    expect(result.transactionId).toBe(result.transaction?.id)

    const changes = await runWithDb(db, syncRepo.listChangesSince(user.id, 0))
    expect(changes.map((change) => `${change.entityType}:${change.changeType}`)).toEqual([
      'transaction:create',
      'pendingMovement:create',
      'movementLink:create',
    ])
    const transactionChange = changes[0]
    expect(JSON.parse(transactionChange.payload!)).toMatchObject({
      id: result.transactionId,
      version: 1,
      amount: 201,
      tradeDetail: { instrumentId: seeded.instrument.id, units: 2, unitPrice: 100, fee: 1 },
    })
    const occurrenceChange = changes[1]
    expect(JSON.parse(occurrenceChange.payload!)).toMatchObject({
      id: result.occurrenceId,
      status: 'confirmed',
      transactionId: result.transactionId,
      version: 1,
    })
    expect(JSON.parse(changes[2].payload!)).toMatchObject({
      id: result.link?.id,
      transactionId: result.transactionId,
      version: 1,
    })

    // Bootstrap → projection exposes the recurring + external provenance.
    const payload = await runWithDb(db, buildBootstrapPayload(user.id))
    const state = projectSyncState(parseSyncBootstrap(payload), 2026)
    expect(state.pendingMovements).toHaveLength(1)
    expect(state.pendingMovements[0]).toMatchObject({
      id: result.occurrenceId,
      status: 'confirmed',
      transactionId: result.transactionId,
    })
    expect(state.transactions[0]).toMatchObject({
      id: result.transactionId,
      occurrenceId: result.occurrenceId,
      provenance: {
        provider: 'broker-x',
        connectionId: seeded.connection.id,
        providerOperationId: seeded.operation.id,
        externalId: 'ext-buy-1',
        recurring: true,
      },
    })

    const changesBeforeRepeat = changes.length
    const repeated = await runWithDb(
      db,
      resolveOccurrence(user.id, {
        recurringRuleId: seeded.rule.id,
        dueDate: '2026-04-01',
        externalRecord: {
          providerOperationId: seeded.operation.id,
          role: 'origin',
          reason: 'Coincidencia única de la conciliación',
          confidence: 'high',
          linkedAt: LINKED_AT,
        },
      }),
    )
    expect(repeated).toMatchObject({
      status: 'noop',
      occurrenceId: result.occurrenceId,
      transactionId: result.transactionId,
    })
    expect((await runWithDb(db, syncRepo.listChangesSince(user.id, 0))).length).toBe(
      changesBeforeRepeat,
    )
  })

  it('dos resoluciones simultáneas dejan un solo movimiento y un solo vínculo', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const seeded = await seedInvestmentScenario(db, user.id)
    const edit = {
      recurringRuleId: seeded.rule.id,
      dueDate: '2026-04-01',
      externalRecord: {
        providerOperationId: seeded.operation.id,
        linkedAt: LINKED_AT,
      },
    }

    const [left, right] = await Promise.all([
      runWithDb(db, resolveOccurrence(user.id, edit)),
      runWithDb(db, resolveOccurrence(user.id, edit)),
    ])

    expect(left.transactionId).toBeDefined()
    expect(right.transactionId).toBe(left.transactionId)
    expect(left.occurrenceId).toBe(seeded.occurrence.id)
    expect(right.occurrenceId).toBe(seeded.occurrence.id)
    expect(new Set([left.status, right.status])).toEqual(new Set(['applied', 'noop']))
    expect(await runWithDb(db, transactionsRepo.listByUser(user.id))).toHaveLength(1)
    expect(await runWithDb(db, integrationsRepo.listMovementLinksByUser(user.id))).toHaveLength(1)
    expect(await runWithDb(db, pendingMovementsRepo.listByUser(user.id))).toHaveLength(1)
    const changes = await runWithDb(db, syncRepo.listChangesSince(user.id, 0))
    expect(changes.map((change) => `${change.entityType}:${change.changeType}`)).toEqual([
      'transaction:create',
      'pendingMovement:update',
      'movementLink:create',
    ])

    // Two competing explicit movements for another occurrence leave only the
    // canonical winner; the loser returns it without creating anything.
    const nextOccurrence = await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, {
        id: 'occ-buy-next',
        recurringRuleId: seeded.rule.id,
        accountId: seeded.cash.id,
        destinationAccountId: seeded.broker.id,
        categoryId: seeded.category.id,
        amount: 201,
        currency: 'EUR',
        dueDate: '2026-05-01',
        type: 'investment',
        description: 'Compra recurrente',
        instrumentId: seeded.instrument.id,
        side: 'buy',
        units: 2,
        unitPrice: 100,
        fee: 1,
        time: '10:00',
      }),
    )
    const transactionData = (id: string, description: string) => ({
      id,
      accountId: seeded.cash.id,
      destinationAccountId: seeded.broker.id,
      categoryId: seeded.category.id,
      type: 'investment',
      date: '2026-05-01',
      description,
      amount: 201,
      currency: 'EUR',
      operation: {
        instrumentId: seeded.instrument.id,
        side: 'buy',
        units: 2,
        unitPrice: 100,
        fee: 1,
      },
    })
    const competing = await Promise.all([
      runWithDb(
        db,
        resolveOccurrence(user.id, {
          occurrenceId: nextOccurrence.id,
          transaction: transactionData('tx-compete-a', 'Compra A'),
        }),
      ),
      runWithDb(
        db,
        resolveOccurrence(user.id, {
          occurrenceId: nextOccurrence.id,
          transaction: transactionData('tx-compete-b', 'Compra B'),
        }),
      ),
    ])
    const confirmed = await runWithDb(db, pendingMovementsRepo.get(user.id, nextOccurrence.id))
    expect(confirmed?.status).toBe('confirmed')
    for (const result of competing) {
      expect(result.transactionId).toBe(confirmed?.transactionId)
    }
    expect(competing.map((result) => result.status).sort()).toEqual(['applied', 'conflict'])
    const allTransactions = await runWithDb(db, transactionsRepo.listByUser(user.id))
    expect(allTransactions).toHaveLength(2)
    expect(allTransactions.map((row) => row.id).sort()).toEqual(
      [left.transactionId!, confirmed!.transactionId!].sort(),
    )
  })

  it('el cliente lee el resultado con los ids canónicos sin error de servidor al crear duplicado', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const { account, category, rule, occurrence } = await seedExpenseOccurrence(db, user.id)
    const movement = await runWithDb(
      db,
      transactionsRepo.create(user.id, {
        id: 'tx-client-canonical',
        accountId: account.id,
        categoryId: category.id,
        type: 'expense',
        date: '2026-04-01',
        amount: -900,
        currency: 'EUR',
      }),
    )
    await runWithDb(
      db,
      resolveOccurrence(user.id, { occurrenceId: occurrence.id, transactionId: movement.id }),
    )

    const duplicate = await runWithDb(
      db,
      applySyncBatch(user.id, [
        {
          commandId: 'client-duplicate-create',
          action: 'create',
          entityType: 'pendingMovement',
          data: {
            id: 'client-other-id',
            recurringRuleId: rule.id,
            accountId: account.id,
            categoryId: category.id,
            amount: 900,
            currency: 'EUR',
            dueDate: '2026-04-01',
            type: 'expense',
            description: 'Alquiler',
          },
        },
      ]),
    )
    const outcome = duplicate.results[0]
    expect(outcome).toMatchObject({
      status: 'noop',
      entityId: occurrence.id,
      occurrenceId: occurrence.id,
      transactionId: movement.id,
      resolution: { occurrenceId: occurrence.id, transactionId: movement.id },
    })
    expect(outcome.entity).toMatchObject({
      id: occurrence.id,
      status: 'confirmed',
      transactionId: movement.id,
    })
    // Serializing across the API boundary keeps the canonical fields.
    expect(JSON.parse(JSON.stringify(outcome))).toMatchObject({
      status: 'noop',
      occurrenceId: occurrence.id,
      transactionId: movement.id,
      resolution: { occurrenceId: occurrence.id, transactionId: movement.id },
    })
  })
})
