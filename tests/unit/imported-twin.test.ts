import { describe, expect, it } from 'vitest'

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
