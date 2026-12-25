import { describe, expect, it } from 'vitest'

import { connectionsToAttend } from '../../src/domain/integrations/attention'
import { importedTwin, LINK_REASON } from '../../src/domain/reconciliation'
import type { Transaction } from '../../src/scripts/types'

const typed = {
  type: 'investment' as const,
  accountId: 'cash',
  date: '2026-11-17',
  side: 'buy' as const,
  instrumentId: 'btc',
  symbol: 'BTC',
  amount: 501.25,
  fee: 1.25,
  movementCurrency: 'EUR',
}

const broughtBecause = (reason: string): Transaction => ({
  ...typed,
  id: reason,
  month: 11,
  categoryId: null,
  description: 'Compra BTC',
  provenance: { provider: 'broker-x', reason, recurring: false },
})

describe('compra apuntada a mano que un proveedor ya trajo (R10-1)', () => {
  it('leaves out the one already linked to a movement written by hand', () => {
    const linked = broughtBecause(LINK_REASON.explicitMovement)
    const imported = broughtBecause(LINK_REASON.imported)
    expect(importedTwin([linked], typed)).toBeNull()
    expect(importedTwin([linked, imported], typed)).toBe(imported)
  })

  it('leaves out one written by hand, which no provider brought', () => {
    const byHand = { ...broughtBecause(''), provenance: undefined }
    expect(importedTwin([byHand], typed)).toBeNull()
  })
})

describe('compra apuntada sin conexión que el proveedor ya había traído', () => {
  const connection = { id: 'c', provider: 'broker-x', accountId: 'cash', needsAttention: false }
  const brought = broughtBecause(LINK_REASON.imported)
  const imported = { ...brought, provenance: { ...brought.provenance!, connectionId: 'c' } }
  const byHand = { ...broughtBecause('a mano'), provenance: undefined, notImported: false }
  const twinsOf = (movement: Transaction, accountId: string | null = 'cash') =>
    connectionsToAttend([{ ...connection, accountId }], [], [imported, movement]).flatMap(
      ({ twins }) => twins,
    )

  it('asks about it once, as something the connection needs', () => {
    expect(connectionsToAttend([connection], [], [imported, byHand])).toEqual([
      {
        provider: 'broker-x',
        keyRejected: false,
        reviews: 1,
        twins: [{ movementId: byHand.id, importedId: imported.id }],
      },
    ])
  })

  it.each<[string, Partial<Transaction>]>([
    ['the person said they are two', { notImported: true }],
    ['the row was kept from before the field', { notImported: undefined }],
    ['it fulfils a recurring occurrence', { provenance: { recurring: true } }],
    ['it is of another day', { date: '2026-11-18' }],
  ])('does not ask when %s', (_case, change) => {
    expect(twinsOf({ ...byHand, ...change })).toEqual([])
  })

  it('does not ask once the connection is disconnected', () => {
    expect(twinsOf(byHand, null)).toEqual([])
  })
})
