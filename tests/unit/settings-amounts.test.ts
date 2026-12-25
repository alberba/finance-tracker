import { describe, expect, it } from 'vitest'

import { hasAmounts } from '../../src/domain/settings/amounts'
import type { State } from '../../src/scripts/types'
import { createEmptyState } from '../../src/stores/financial-state'

const withRows = (patch: object): State => ({ ...createEmptyState(2026), ...patch }) as State

describe('hasAmounts', () => {
  it('no cuenta lo que no lleva importe: categorías, cuentas a cero y celdas a cero', () => {
    expect(
      hasAmounts(
        withRows({ accounts: [{ id: 'a', openingBalance: 0 }], budgetCells: [{ amount: 0 }] }),
      ),
    ).toBe(false)
  })

  it.each([
    ['un movimiento', { transactions: [{ id: 't' }] }],
    ['una operación', { contributions: [{ id: 'c' }] }],
    ['un cierre', { wealthSnapshots: [{ id: 'w' }] }],
    ['un objetivo', { goals: [{ id: 'g' }] }],
    ['una regla', { recurringRules: [{ id: 'r' }] }],
    ['una suscripción', { subscriptions: [{ id: 's' }] }],
    ['un saldo inicial, también negativo', { accounts: [{ id: 'a', openingBalance: -50 }] }],
    ['un presupuesto', { budgetCells: [{ amount: 300 }] }],
  ])('cuenta %s', (_name, patch) => {
    expect(hasAmounts(withRows(patch))).toBe(true)
  })
})
