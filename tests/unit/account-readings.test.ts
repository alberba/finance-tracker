import { describe, expect, it } from 'vitest'
import { getSnapshotValue, type MonthSnapshotBalances } from '../../src/domain/wealth/snapshots'
import { movementBelongsToInvestmentAsset } from '../../src/domain/accounts/accounts'
import type { Account, Transaction } from '../../src/domain/model'

const accounts = [
  { id: 'revolut', kind: 'cash', name: 'Revolut', openingBalance: 1000 },
  { id: 'santander', kind: 'cash', name: 'Santander', openingBalance: 500 },
  { id: 'fondos-indexados', kind: 'investment', name: 'Fondos Indexados', openingBalance: 2000 },
  { id: 'crypto', kind: 'investment', name: 'Crypto', openingBalance: 300 },
  { id: 'hipoteca', kind: 'liability', name: 'Hipoteca', openingBalance: 90000 },
] satisfies Account[]

const investments = accounts.filter((account) => account.kind === 'investment')

const trade: Transaction = {
  id: 'tx-3',
  date: '2026-01-10',
  month: 1,
  type: 'investment',
  accountId: 'revolut',
  destinationAccountId: 'fondos-indexados',
  // La categoría no atribuye la cuenta (#622): esta dice otra cosa a propósito.
  categoryId: 'Crypto',
  description: '',
  amount: 500,
}

const snapshots: Record<string, MonthSnapshotBalances> = {
  '2': {
    month: 2,
    balances: { revolut: 1800, 'fondos-indexados': 2800, hipoteca: 89000 },
  },
}

describe('saldos y cuenta de un movimiento', () => {
  it('resuelve snapshots y la cuenta del movimiento desde los helpers compartidos', () => {
    expect(getSnapshotValue(snapshots, 2, 'revolut')).toBe(1800)
    expect(getSnapshotValue(snapshots, 1, 'revolut')).toBeNull()
    // #622: solo manda la cuenta destino del movimiento (ADR 0012).
    const fondos = investments[0]
    const crypto = investments[1]
    expect(movementBelongsToInvestmentAsset(trade, fondos)).toBe(true)
    expect(movementBelongsToInvestmentAsset(trade, crypto)).toBe(false)
    expect(
      movementBelongsToInvestmentAsset({ ...trade, destinationAccountId: undefined }, fondos),
    ).toBe(false)
  })
})
