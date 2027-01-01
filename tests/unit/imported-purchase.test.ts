import { describe, expect, it } from 'vitest'

import { importedPurchase, LINK_REASON } from '../../src/domain/reconciliation'
import type { PendingMovement, Transaction } from '../../src/scripts/types'

const pending: PendingMovement = {
  id: 'pending',
  occurrenceKey: 'rule:2026-11-13',
  ruleId: 'rule',
  occurrenceDate: '2026-11-13',
  type: 'investment',
  accountId: 'cash',
  categoryId: null,
  description: 'Compra semanal BTC',
  instrumentId: 'btc',
  side: 'buy',
  amount: 50,
  status: 'pending',
  createdAt: '2026-11-13T00:00:00.000Z',
  updatedAt: '2026-11-13T00:00:00.000Z',
  transactionId: null,
}

function brought(id: string, change: Partial<Transaction> = {}): Transaction {
  return {
    id,
    type: 'investment',
    accountId: 'cash',
    categoryId: null,
    description: 'Compra BTC',
    instrumentId: 'btc',
    symbol: 'BTC',
    side: 'buy',
    date: '2026-11-13',
    time: '20:04',
    month: 11,
    units: 0.0004,
    unitPrice: 62500,
    amount: 25.06,
    fee: 0.06,
    movementCurrency: 'EUR',
    provenance: {
      provider: 'broker-x',
      reason: LINK_REASON.imported,
      confidence: 'high',
      compatibility: 'compatible',
      recurring: false,
    },
    ...change,
  }
}

/** What is typed for two parts of 0.0004. */
const typed = { units: 0.0008, unitPrice: 62500, fee: 0 }
const untyped = { units: 0, unitPrice: 0, fee: 0 }
const found = (movements: Transaction[], figures = typed, pendings = [pending]) =>
  importedPurchase(movements, pendings, pending, figures, 'EUR')?.map(({ id }) => id) ?? null

describe('compra recurrente que un proveedor ya trajo', () => {
  it.each<[string, Transaction[], typeof typed]>([
    [
      'in parts, by their units',
      [brought('a', { amount: 40 }), brought('b')],
      { ...typed, unitPrice: 1 },
    ],
    [
      'in parts of two days',
      [brought('a', { amount: 40 }), brought('b', { date: '2026-11-15' })],
      { ...typed, unitPrice: 1 },
    ],
    // 50,04 €: each part was rounded to the cent on its own.
    [
      'by the planned amount, fee included',
      [brought('a', { amount: 25.02 }), brought('b', { amount: 25.02 })],
      untyped,
    ],
    ['by the planned amount, fee apart', [brought('a'), brought('b')], untyped],
  ])('is recognised %s', (_case, movements, figures) => {
    expect(found(movements, figures)).toEqual(['a', 'b'])
  })

  it('is the whole one, and not another purchase of that day', () => {
    const extra = brought('extra', { time: '09:00', units: 0.0001, amount: 6.27 })
    const whole = brought('whole', { units: 0.0008, amount: 50.12, fee: 0.12 })
    expect(found([{ ...extra, time: whole.time }, whole])).toEqual(['whole'])
    expect(found([extra, brought('a'), brought('b')])).toEqual(['a', 'b'])
  })

  it.each<[string, Partial<Transaction>]>([
    ['of other figures', { units: 0.0005, amount: 31.31 }],
    ['out of the window of the sync', { date: '2026-11-17' }],
    ['of another account', { accountId: 'other' }],
    ['another currency, when only its amount fits', { units: 1, movementCurrency: 'USD' }],
  ])('is not one %s', (_case, change) => {
    const whole = brought('whole', { units: 0.0008, amount: 50, fee: 0, ...change })
    expect(found([whole])).toBeNull()
  })

  it.each<[string, Partial<Transaction['provenance']>]>([
    ['the person set apart from its occurrence', { confidence: 'explicit' }],
    ['that fulfils another occurrence', { recurring: true }],
    ['linked to what had been written by hand', { reason: LINK_REASON.explicitMovement }],
  ])('is not one %s', (_case, change) => {
    const whole = brought('whole', { units: 0.0008, amount: 50 })
    expect(found([{ ...whole, provenance: { ...whole.provenance!, ...change } }])).toBeNull()
  })

  it('is not one nearer to the next occurrence of the rule', () => {
    const next = { ...pending, id: 'next', occurrenceDate: '2026-11-15' }
    const whole = brought('whole', { units: 0.0008, amount: 50, date: '2026-11-15' })
    expect(found([whole], typed, [pending, next])).toBeNull()
  })
})
