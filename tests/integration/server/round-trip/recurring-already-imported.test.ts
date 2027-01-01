// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'

import { runWithDb } from '../../../../src/db/database'
import * as accounts from '../../../../src/db/repositories/accounts'
import * as integrations from '../../../../src/db/repositories/integrations'
import * as market from '../../../../src/db/repositories/market'
import * as pendingMovements from '../../../../src/db/repositories/pending-movements'
import * as rules from '../../../../src/db/repositories/recurring-rules'
import { reconcileProviderOperation } from '../../../../src/lib/server/reconciliation/service'
import { useRecurringStore } from '../../../../src/stores/recurring'
import type { TestDatabase } from '../setup'
import { startRoundTrip, type RoundTrip } from './harness'

const PROVIDER = 'broker-falso'

/** One weekly purchase of 50 €, fee included, executed in two parts at the same instant. */
const PARTS = [
  { externalId: 'part-1', quantity: '0.00046097', fee: '0.07', amount: '28.89' },
  { externalId: 'part-2', quantity: '0.00033673', fee: '0.06', amount: '21.11' },
]

/** The occurrence of 13/11 still open, with both parts already imported on their own. */
async function seedImportedParts(db: TestDatabase['db'], userId: string): Promise<void> {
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
  for (const part of PARTS) {
    await runWithDb(
      db,
      reconcileProviderOperation(
        userId,
        {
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
        },
        // Imported without looking at the occurrences, as the importer before #663 did.
        { decision: { kind: 'create' } },
      ),
    )
  }
}

let trip: RoundTrip | undefined

afterEach(() => {
  trip?.cleanup()
  trip = undefined
  delete (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
})

it('confirmar una compra recurrente que el proveedor ya trajo en dos partes no la cuenta dos veces', async () => {
  Object.assign(window, { __FINANCE_TODAY__: '2026-11-19' })
  trip = await startRoundTrip(seedImportedParts)

  await useRecurringStore().confirmPending('pending-btc', {
    date: '2026-11-13',
    time: '20:04',
    units: 0.0007977,
    unitPrice: 62512,
  })

  const { transactions } = await trip.reload()
  const bought = transactions.reduce((sum, { units }) => sum + (units ?? 0), 0)
  expect(bought).toBeCloseTo(0.0007977, 8)
})
