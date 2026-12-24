import { setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import type { State } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSettingsStore } from '../../src/stores/settings'
import { createTestPinia } from '../helpers/pinia'

const movement = {
  id: 'm1',
  date: '2026-03-02',
  month: 3,
  type: 'expense',
  accountId: 'otra',
  categoryId: null,
  description: 'Cine',
  amount: 12,
} as const
const subscription = {
  id: 's1',
  name: 'Música',
  amount: 10,
  accountId: 'otra',
  categoryId: null,
  frequency: 'monthly',
  startDate: '2026-01-01',
  nextChargeDate: '2026-04-01',
  active: true,
} as const
const rule = { id: 'r1', type: 'saving', accountId: 'otra', categoryId: null }
const pending = {
  id: 'p1',
  ruleId: 'r1',
  type: 'saving',
  status: 'skipped',
  accountId: 'otra',
  categoryId: null,
}

/** Only the fields a removal reads matter in the rules and the pendings. */
const state = (patch: object) => patch as Partial<State>

function start(patch: Partial<State>) {
  setActivePinia(createTestPinia())
  const financial = useFinancialStateStore()
  financial.commitState((draft) => {
    Object.assign(
      draft,
      {
        accounts: [{ id: 'cuenta', kind: 'cash', name: 'Nómina', openingBalance: 0 }],
        categories: [{ id: 'cat', kind: 'expense', name: 'Ocio', sortOrder: 0 }],
      },
      patch,
    )
  })
  return { financial, settings: useSettingsStore() }
}

describe('eliminar una cuenta o una categoría', () => {
  beforeEach(() => setActivePinia(createTestPinia()))

  it.each([
    ['un movimiento', { transactions: [{ ...movement, accountId: 'cuenta' }] }, '1 movimiento'],
    [
      'el destino de un movimiento',
      { transactions: [{ ...movement, type: 'saving', destinationAccountId: 'cuenta' }] },
      '1 movimiento',
    ],
    [
      'una suscripción',
      { subscriptions: [{ ...subscription, accountId: 'cuenta' }] },
      '1 suscripción',
    ],
    [
      'una regla recurrente',
      { recurringRules: [{ ...rule, accountId: 'cuenta' }] },
      '1 regla recurrente',
    ],
    [
      'el destino de una regla recurrente',
      { recurringRules: [{ ...rule, destinationAccountId: 'cuenta' }] },
      '1 regla recurrente',
    ],
    [
      'un pendiente ya omitido',
      { recurringRules: [rule], pendingMovements: [{ ...pending, accountId: 'cuenta' }] },
      '1 ocurrencia de una regla',
    ],
    [
      'el destino de un pendiente',
      {
        recurringRules: [rule],
        pendingMovements: [{ ...pending, destinationAccountId: 'cuenta' }],
      },
      '1 ocurrencia de una regla',
    ],
    [
      'un cierre con saldo cero',
      { wealthSnapshots: [{ id: 'w1', year: 2026, month: 2, balances: { cuenta: 0 } }] },
      '1 cierre de patrimonio',
    ],
    [
      'una aportación',
      {
        contributions: [{ id: 'c1', flowAllocations: [{ accountId: 'cuenta', amount: 50 }] }],
      },
      '1 aportación',
    ],
  ])('no elimina la cuenta que usa %s y dice por qué', (_use, patch, words) => {
    const { financial, settings } = start(state(patch))

    expect(settings.entityBlock('cuenta')).toContain(`«Nómina» está en uso en ${words}.`)
    settings.removeEntity('cuenta')

    expect(financial.state.accounts.map(({ id }) => id)).toEqual(['cuenta'])
    expect(financial.state).toMatchObject(patch)
  })

  it.each([
    ['un movimiento', { transactions: [{ ...movement, categoryId: 'cat' }] }, '1 movimiento'],
    [
      'una suscripción',
      { subscriptions: [{ ...subscription, categoryId: 'cat' }] },
      '1 suscripción',
    ],
    [
      'una regla recurrente',
      { recurringRules: [{ ...rule, categoryId: 'cat' }] },
      '1 regla recurrente',
    ],
    [
      'un pendiente',
      { recurringRules: [rule], pendingMovements: [{ ...pending, categoryId: 'cat' }] },
      '1 ocurrencia de una regla',
    ],
    [
      'una celda de presupuesto a cero',
      { budgetCells: [{ categoryId: 'cat', year: 2026, month: 1, amount: 0 }] },
      'el presupuesto',
    ],
    [
      'un objetivo',
      { goals: [{ id: 'g1', key: 'saving:g1', name: 'Colchón', categoryId: 'cat' }] },
      'el objetivo de ahorro «Colchón»',
    ],
  ])('no elimina la categoría que usa %s y dice por qué', (_use, patch, words) => {
    const { financial, settings } = start(state(patch))

    expect(settings.categoryBlock('cat')).toContain(`«Ocio» está en uso en ${words}.`)
    settings.removeCategory('cat')

    expect(financial.state.categories.map(({ id }) => id)).toEqual(['cat'])
  })

  it('elimina las que no usa nadie, aunque otras sí estén en uso', () => {
    const { financial, settings } = start(
      state({
        accounts: [
          { id: 'cuenta', kind: 'cash', name: 'Nómina', openingBalance: 0 },
          { id: 'otra', kind: 'cash', name: 'Otra', openingBalance: 0 },
        ],
        categories: [
          { id: 'cat', kind: 'expense', name: 'Ocio', sortOrder: 0 },
          { id: 'casa', kind: 'expense', name: 'Casa', sortOrder: 1 },
        ],
        transactions: [{ ...movement, categoryId: 'casa' }],
        twrLiquidityAccountIds: ['cuenta', 'otra'],
      }),
    )

    settings.removeEntity('cuenta')
    settings.removeCategory('cat')

    expect(financial.state.accounts.map(({ id }) => id)).toEqual(['otra'])
    expect(financial.state.categories.map(({ id }) => id)).toEqual(['casa'])
    expect(financial.state.twrLiquidityAccountIds).toEqual(['otra'])
    expect(financial.state.transactions).toHaveLength(1)
  })

  it.each([
    [
      'una ocurrencia ya cumplida',
      {
        recurringRules: [rule],
        pendingMovements: [
          { ...pending, status: 'confirmed', accountId: 'cuenta', categoryId: 'cat' },
        ],
      },
      'El historial de las reglas recurrentes se conserva, así que no se puede eliminar.',
    ],
    [
      'una ocurrencia de una regla eliminada',
      { pendingMovements: [{ ...pending, accountId: 'cuenta', categoryId: 'cat' }] },
      'El historial de las reglas recurrentes se conserva, así que no se puede eliminar.',
    ],
  ])('no aconseja quitar %s, porque borrar la regla no basta', (_use, patch, words) => {
    const { settings } = start(state(patch))

    expect(settings.entityBlock('cuenta')).toContain(words)
    expect(settings.categoryBlock('cat')).toContain(words)
  })

  it('un movimiento importado puede cambiar de categoría, pero no de cuenta', () => {
    const { settings } = start(
      state({
        transactions: [
          {
            ...movement,
            accountId: 'cuenta',
            categoryId: 'cat',
            provenance: { provider: 'bitvavo', externalId: 'ext-1', recurring: false },
          },
        ],
      }),
    )

    expect(settings.entityBlock('cuenta')).toBe(
      '«Nómina» está en uso en 1 movimiento importado. Los movimientos importados no cambian de cuenta, así que no se puede eliminar. Sí puedes cambiarle el nombre.',
    )
    expect(settings.categoryBlock('cat')).toBe(
      '«Ocio» está en uso en 1 movimiento. Cámbialo todo de categoría o elimínalo antes.',
    )
  })

  it('no propone quitar lo que se conserva siempre, sino cambiar el nombre', () => {
    const { settings } = start(
      state({
        transactions: [{ ...movement, accountId: 'cuenta', categoryId: 'cat' }],
        wealthSnapshots: [{ id: 'w1', year: 2026, month: 2, balances: { cuenta: 10 } }],
      }),
    )

    expect(settings.entityBlock('cuenta')).toBe(
      '«Nómina» está en uso en 1 movimiento y 1 cierre de patrimonio. Los cierres de patrimonio se conservan, así que no se puede eliminar. Sí puedes cambiarle el nombre.',
    )
    expect(settings.categoryBlock('cat')).toBe(
      '«Ocio» está en uso en 1 movimiento. Cámbialo todo de categoría o elimínalo antes.',
    )
  })
})
