// @vitest-environment happy-dom
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import * as accounts from '../../../../src/db/repositories/accounts'
import * as market from '../../../../src/db/repositories/market'
import { runWithDb } from '../../../../src/db/database'
import { categories, pendingMovements, transactions } from '../../../../src/db/schema'
import { useRecurringStore } from '../../../../src/stores/recurring'
import { useSettingsStore } from '../../../../src/stores/settings'
import { seedRentPending, startRoundTrip, type RoundTrip } from './harness'

/**
 * Confirming an investment pending whose category does not exist on the server
 * yet: the movement and the pending both resolve that same category. They must
 * agree on its id, or the pending's status change references a category that
 * never gets created (issue #283).
 */

const CASH_ID = 'new-category-cash'
const BROKER_ID = 'new-category-broker'

let trip: RoundTrip
let pendingId: string
let ethInstrumentId: string

beforeEach(async () => {
  trip = await startRoundTrip(async (db, userId) => {
    await seedRentPending(db, userId, CASH_ID)
    await runWithDb(
      db,
      accounts.create(userId, {
        id: BROKER_ID,
        name: 'Broker',
        kind: 'investment',
        currency: 'EUR',
        openingBalance: 500,
      }),
    )
    const eth = await runWithDb(
      db,
      market.createInstrument({
        symbol: 'ETH',
        market: 'cripto',
        type: 'crypto',
        currency: 'EUR',
      }),
    )
    await runWithDb(db, market.createUserInstrument(userId, { instrumentId: eth.id }))
    ethInstrumentId = eth.id
  })
  await trip.reload()
  pendingId = useRecurringStore().openPendingMovements[0].id
})

afterEach(() => {
  trip.cleanup()
})

/** The pending becomes a crypto purchase in a category created in this same offline session. */
async function confirmAsNewCategoryInvestment() {
  const category = (await useSettingsStore().addCategory('investment', 'Cripto'))!
  return useRecurringStore().confirmPending(pendingId, {
    type: 'investment',
    accountId: BROKER_ID,
    destinationAccountId: BROKER_ID,
    categoryId: category.id,
    description: 'Compra ETH',
    amount: 1,
    instrumentId: ethInstrumentId,
    side: 'buy',
    units: 0.01,
    unitPrice: 1000,
    time: '10:30',
  })
}

/** What the server ended up with, read straight from the rows. */
async function serverRows() {
  const { db, userId } = { db: trip.testDb.db, userId: trip.userId }
  const created = await db.select().from(categories).where(eq(categories.userId, userId))
  const cripto = created.filter((row) => row.name === 'Cripto' && row.kind === 'investment')
  const [pending] = await db
    .select()
    .from(pendingMovements)
    .where(eq(pendingMovements.id, 'pending-rent'))
  const movements = await db.select().from(transactions).where(eq(transactions.userId, userId))
  return { cripto, pending, movements }
}

describe('confirmar un pendiente de inversión con una categoría nueva (#283)', () => {
  it('crea la categoría una sola vez y el pendiente la referencia tras sincronizar', async () => {
    trip.setOffline(true)
    const outcome = await confirmAsNewCategoryInvestment()
    expect(outcome.accepted).toBe(true)
    if (!outcome.accepted) throw new Error('No se aceptó')
    await trip.reloadOffline()

    trip.setOffline(false)
    const synced = await trip.reload()

    const { cripto, pending, movements } = await serverRows()
    expect(cripto).toHaveLength(1)
    expect(movements).toHaveLength(1)
    expect(movements[0]).toMatchObject({ id: outcome.transactionId, categoryId: cripto[0].id })
    expect(pending).toMatchObject({
      status: 'confirmed',
      transactionId: outcome.transactionId,
      categoryId: cripto[0].id,
    })
    expect(synced.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      categoryId: cripto[0].id,
      transactionId: outcome.transactionId,
    })
    expect(await trip.pending()).toHaveLength(0)
  })
})
