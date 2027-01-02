// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'

import { runWithDb } from '../../../../src/db/database'
import * as accounts from '../../../../src/db/repositories/accounts'
import * as integrations from '../../../../src/db/repositories/integrations'
import * as market from '../../../../src/db/repositories/market'
import * as pendingMovements from '../../../../src/db/repositories/pending-movements'
import * as rules from '../../../../src/db/repositories/recurring-rules'
import {
  fulfilOccurrencesWithImports,
  reconcileProviderOperation,
} from '../../../../src/lib/server/reconciliation/service'
import { useRecurringStore } from '../../../../src/stores/recurring'
import type { TestDatabase } from '../setup'
import { startRoundTrip, type RoundTrip } from './harness'

const PROVIDER = 'broker-falso'

/** One weekly purchase of 50 €, fee included, executed in two parts at the same instant. */
const PARTS = [
  { externalId: 'part-1', quantity: '0.00046097', fee: '0.07', amount: '28.89' },
  { externalId: 'part-2', quantity: '0.00033673', fee: '0.06', amount: '21.11' },
]

/** Both parts imported before the occurrence of 13/11 reached the server, which is still open. */
async function seedImportedParts(db: TestDatabase['db'], userId: string, parts = PARTS) {
  const account = (name: string, kind: 'cash' | 'investment') =>
    runWithDb(db, accounts.create(userId, { name, kind, currency: 'EUR', openingBalance: 0 }))
  const cash = await account('Exchange', 'cash')
  const portfolio = await account('Cripto', 'investment')
  const category = await runWithDb(
    db,
    accounts.createCategory(userId, { name: 'Cripto', kind: 'investment' }),
  )
  const { instrumentId } = await runWithDb(
    db,
    market.createUserInstrument(userId, { symbol: 'BTC', type: 'crypto', currency: 'EUR' }),
  )
  const connection = await runWithDb(
    db,
    integrations.createConnection(userId, { provider: PROVIDER, accountId: cash.id }),
  )
  const purchase = {
    type: 'investment',
    accountId: cash.id,
    destinationAccountId: portfolio.id,
    categoryId: category.id,
    instrumentId,
    side: 'buy',
    amount: 50,
    currency: 'EUR',
  }
  const importPart = (part: (typeof PARTS)[number]) =>
    runWithDb(
      db,
      reconcileProviderOperation(userId, {
        ...part,
        connectionId: connection.id,
        provider: PROVIDER,
        executedAt: '2026-11-13T19:04:00.000Z',
        timeZone: 'Europe/Madrid',
        side: 'buy',
        instrumentId,
        symbol: 'BTC',
        unitPrice: '62512',
        currency: 'EUR',
      }),
    )
  for (const part of parts) await importPart(part)
  const rule = await runWithDb(
    db,
    rules.create(userId, {
      ...purchase,
      name: 'Compra semanal BTC',
      frequency: 'weekly',
      startDate: '2026-11-13',
      lastExecutionDate: '2026-11-13',
      nextRunDate: '2026-11-20',
    }),
  )
  await runWithDb(
    db,
    pendingMovements.create(userId, {
      ...purchase,
      id: 'pending-btc',
      recurringRuleId: rule.id,
      dueDate: '2026-11-13',
      description: 'Compra semanal BTC',
    }),
  )
  return importPart
}

const seedTwoParts = async (db: TestDatabase['db'], userId: string) => {
  await seedImportedParts(db, userId)
}

let trip: RoundTrip | undefined

afterEach(() => {
  trip?.cleanup()
  trip = undefined
  delete (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
})

const typed = { date: '2026-11-13', time: '20:04', units: 0.0007977, unitPrice: 62512 }

it('confirmar una compra recurrente que el proveedor ya trajo en dos partes no la cuenta dos veces', async () => {
  Object.assign(window, { __FINANCE_TODAY__: '2026-11-19' })
  trip = await startRoundTrip(seedTwoParts)

  await useRecurringStore().confirmPending('pending-btc', typed)

  const { transactions, pendingMovements: pendings } = await trip.reload()
  const bought = transactions.reduce((sum, { units }) => sum + (units ?? 0), 0)
  expect(bought).toBeCloseTo(0.0007977, 8)
  expect(pendings.find(({ id }) => id === 'pending-btc')?.status).toBe('pending')
})

it.each([
  ['a la primera', false],
  ['tras un rechazo y reintentarlo', true],
])('apuntarla igualmente la deja aparte de lo importado, %s', async (_case, refused) => {
  Object.assign(window, { __FINANCE_TODAY__: '2026-11-19' })
  trip = await startRoundTrip(seedTwoParts)

  const outcome = await useRecurringStore().confirmPending('pending-btc', typed, { apart: true })
  if (refused) {
    const [{ command }] = (await trip.pending()) as Array<{ command: { commandId: string } }>
    trip.rejectSyncCommand(command.commandId, 'Rechazada.')
    await trip.syncStore.syncNow()
    await useRecurringStore().retryConfirmation('pending-btc')
  }
  await trip.reload()
  await runWithDb(trip.testDb.db, fulfilOccurrencesWithImports(trip.userId, '2026-12-31'))

  const { transactions, pendingMovements: pendings } = await trip.reload()
  expect(transactions).toHaveLength(3)
  const written = transactions.find(({ provenance }) => !provenance?.provider)
  expect(written).toMatchObject({ units: 0.0007977, notImported: true })
  expect(outcome).toMatchObject({ accepted: true, transactionId: written?.id })
  expect(pendings.find(({ id }) => id === 'pending-btc')).toMatchObject({
    status: 'confirmed',
    transactionId: written?.id,
  })
})

it('si lo importado la cumple mientras se envía, espera a leerlo y no toca sus cifras', async () => {
  Object.assign(window, { __FINANCE_TODAY__: '2026-11-19' })
  let importPart!: Awaited<ReturnType<typeof seedImportedParts>>
  const whole = { externalId: 'whole', quantity: '0.0007977', fee: '0.13', amount: '50' }
  trip = await startRoundTrip(async (db, userId) => {
    importPart = await seedImportedParts(db, userId, [])
  })
  await trip.reload()
  trip.setOffline(true)
  await useRecurringStore().confirmPending(
    'pending-btc',
    { ...typed, units: 0.0009, description: 'Compra del viernes' },
    { apart: true },
  )

  // Imported while the confirmation was on its way, and the download that would tell fails.
  const held = trip.holdSync()
  trip.failChangesAfterNextSync()
  trip.setOffline(false)
  const cycle = trip.syncStore.syncNow()
  await held.entered
  await importPart(whole)
  held.release()
  await cycle
  trip.setOffline(true)
  await trip.reloadOffline()
  trip.setChangesFailing(false)
  trip.setOffline(false)
  await trip.reload()
  const { transactions } = await trip.reload()

  const updates = (trip.commandBatches().flat() as Array<Record<string, unknown>>).filter(
    ({ action, entityType }) => action === 'update' && entityType === 'transaction',
  )
  expect(transactions).toMatchObject([{ units: 0.0007977, description: 'Compra del viernes' }])
  expect(updates).toHaveLength(1)
  expect(updates[0].patch).not.toHaveProperty('operation')
})
