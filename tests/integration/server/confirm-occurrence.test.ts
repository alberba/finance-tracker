import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as accountsRepo from '../../../src/db/repositories/accounts'
import * as pendingMovementsRepo from '../../../src/db/repositories/pending-movements'
import * as recurringRulesRepo from '../../../src/db/repositories/recurring-rules'
import * as syncRepo from '../../../src/db/repositories/sync'
import * as transactionsRepo from '../../../src/db/repositories/transactions'
import { runWithDb } from '../../../src/db/database'
import { applySyncBatch } from '../../../src/lib/server/sync/apply-command'
import { syncBatchSchema } from '../../../src/lib/server/sync/command-schemas'
import { createTestDb, type TestDatabase } from './setup'
import { seedUser } from './repositories/fixtures'

const DUE = '2026-04-01'

describe('confirmar un vencimiento con un solo comando', () => {
  let testDb: TestDatabase
  let userId: string

  beforeEach(async () => {
    testDb = createTestDb()
    userId = (await seedUser(testDb.db)).id
    await run(
      accountsRepo.create(userId, {
        id: 'cash',
        name: 'Corriente',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    await run(
      accountsRepo.createCategory(userId, { id: 'home', name: 'Vivienda', kind: 'expense' }),
    )
    await run(
      recurringRulesRepo.create(userId, {
        id: 'rent',
        name: 'Alquiler',
        type: 'expense',
        accountId: 'cash',
        categoryId: 'home',
        amount: 900,
        currency: 'EUR',
        frequency: 'monthly',
        startDate: DUE,
      }),
    )
    await run(
      pendingMovementsRepo.create(userId, {
        id: 'due',
        recurringRuleId: 'rent',
        accountId: 'cash',
        categoryId: 'home',
        amount: 900,
        currency: 'EUR',
        dueDate: DUE,
        type: 'expense',
        description: 'Alquiler',
      }),
    )
  })

  afterEach(() => testDb.close())

  const run = <A, E>(effect: Parameters<typeof runWithDb<A, E>>[1]) => runWithDb(testDb.db, effect)
  const movements = () => run(transactionsRepo.listByUser(userId))
  const due = () => run(pendingMovementsRepo.get(userId, 'due'))

  const movement = (id: string) => ({
    id,
    accountId: 'cash',
    categoryId: 'home',
    type: 'expense',
    date: '2026-04-03',
    description: 'Alquiler de abril',
    amount: 950,
    currency: 'EUR',
  })

  /** The person confirms it dated two days later and for 950, as the sync endpoint receives it. */
  async function confirm(commandId: string, movementId: string, changes: object = {}) {
    const batch = syncBatchSchema.parse({
      commands: [
        {
          commandId,
          action: 'confirmOccurrence',
          occurrenceId: 'due',
          recurringRuleId: 'rent',
          dueDate: DUE,
          occurrence: { amount: 950, description: 'Alquiler de abril' },
          transaction: movement(movementId),
          ...changes,
        },
      ],
    })
    return (await run(applySyncBatch(userId, [...batch.commands]))).results[0]
  }

  it('guarda el movimiento y lo enlaza, y repetir el envío no añade nada', async () => {
    expect(await confirm('first', 'tx')).toMatchObject({
      status: 'applied',
      resolution: { occurrenceId: 'due', transactionId: 'tx' },
      transaction: { id: 'tx', version: 1 },
    })
    expect(await movements()).toMatchObject([{ id: 'tx', date: '2026-04-03', amount: 950 }])
    expect(await due()).toMatchObject({
      status: 'confirmed',
      transactionId: 'tx',
      amount: 950,
      dueDate: DUE,
    })
    const changes = await run(syncRepo.listChangesSince(userId, 0))
    expect(changes.map((change) => change.entityType)).toEqual(['transaction', 'pendingMovement'])

    expect(await confirm('first', 'tx')).toMatchObject({ status: 'applied', replayed: true })
    expect(await confirm('again', 'tx')).toMatchObject({ status: 'noop' })
    expect(await run(syncRepo.listChangesSince(userId, 0))).toHaveLength(2)
  })

  it('si otro dispositivo ya lo confirmó, devuelve su movimiento y no crea el segundo', async () => {
    await confirm('other-device', 'tx-other')

    expect(await confirm('mine', 'tx-mine')).toMatchObject({
      status: 'noop',
      resolution: { occurrenceId: 'due', transactionId: 'tx-other' },
      transaction: { id: 'tx-other' },
    })
    expect((await movements()).map(({ id }) => id)).toEqual(['tx-other'])
  })

  it('si otro dispositivo lo editó y sigue abierto, se confirma con lo que aceptó la persona', async () => {
    await run(pendingMovementsRepo.update(userId, 'due', { amount: 1000 }, 1))

    expect(await confirm('mine', 'tx')).toMatchObject({ status: 'applied' })
    expect(await movements()).toMatchObject([{ id: 'tx', amount: 950 }])
    expect(await due()).toMatchObject({ status: 'confirmed', amount: 950 })
  })

  it.each(['skipped', 'cancelled'])(
    'si otro dispositivo lo dejó %s, se rechaza sin guardar el movimiento',
    async (status) => {
      await run(pendingMovementsRepo.update(userId, 'due', { status }, 1))

      expect(await confirm('mine', 'tx')).toMatchObject({
        status: 'rejected',
        entity: { status },
      })
      expect(await movements()).toEqual([])
      expect(await due()).toMatchObject({ status })
    },
  )

  it('enlaza el movimiento que un envío anterior ya había guardado, sin duplicarlo ni cambiarlo', async () => {
    await run(transactionsRepo.create(userId, { ...movement('tx'), amount: 940 }))

    expect(await confirm('converted', 'tx')).toMatchObject({ status: 'applied' })
    expect(await movements()).toMatchObject([{ id: 'tx', amount: 940, version: 1 }])
    expect(await due()).toMatchObject({ status: 'confirmed', transactionId: 'tx' })
  })

  it('encuentra por regla y fecha el vencimiento que el servidor guarda con otro id', async () => {
    expect(await confirm('mine', 'tx', { occurrenceId: 'local' })).toMatchObject({
      status: 'applied',
      resolution: { occurrenceId: 'due', transactionId: 'tx' },
    })
  })

  it('si el vencimiento ya no existe, no lo vuelve a crear ni guarda el movimiento', async () => {
    await run(pendingMovementsRepo.remove(userId, 'due', 1))

    expect(await confirm('mine', 'tx')).toMatchObject({ status: 'not_found' })
    expect(await movements()).toEqual([])
    expect(await run(pendingMovementsRepo.listByUser(userId))).toEqual([])
  })

  it('si no se puede cumplir el vencimiento, tampoco queda el movimiento', async () => {
    expect(
      await confirm('mine', 'tx', { occurrence: { accountId: 'not-mine', amount: 950 } }),
    ).toMatchObject({ status: 'rejected' })
    expect(await movements()).toEqual([])
    expect(await due()).toMatchObject({ status: 'pending' })
    expect(await run(syncRepo.listChangesSince(userId, 0))).toEqual([])
  })

  it('rechaza un movimiento con el id de otra persona en vez de fallar y repetirse', async () => {
    const other = (await seedUser(testDb.db)).id
    await run(
      accountsRepo.create(other, {
        id: 'other-cash',
        name: 'Corriente',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    await run(
      transactionsRepo.create(other, {
        ...movement('tx'),
        accountId: 'other-cash',
        categoryId: null,
      }),
    )

    expect(await confirm('mine', 'tx')).toMatchObject({ status: 'rejected' })
    expect(await due()).toMatchObject({ status: 'pending' })
  })
})
