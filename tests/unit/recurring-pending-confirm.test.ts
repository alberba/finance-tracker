import { makeState } from '../helpers/state'
import { setActivePinia } from 'pinia'
import { describe, expect, it } from 'vitest'

import { createTestPinia } from '../helpers/pinia'
import type { PendingMovement } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useRecurringStore } from '../../src/stores/recurring'

function expensePending(overrides: Partial<PendingMovement> = {}): PendingMovement {
  return {
    id: 'pm-exp',
    occurrenceKey: 'rule-exp:2024-02-01',
    ruleId: 'rule-exp',
    occurrenceDate: '2024-02-01',
    type: 'expense',
    accountId: 'checking',
    categoryId: 'Vivienda',
    description: 'Alquiler',
    amount: 900,
    status: 'pending',
    createdAt: '2024-02-01T00:00:00.000Z',
    updatedAt: '2024-02-01T00:00:00.000Z',
    transactionId: null,
    ...overrides,
  }
}

function investmentPending(overrides: Partial<PendingMovement> = {}): PendingMovement {
  return {
    id: 'pm-inv',
    occurrenceKey: 'rule-inv:2024-02-01',
    ruleId: 'rule-inv',
    occurrenceDate: '2024-02-01',
    type: 'investment',
    accountId: 'broker',
    destinationAccountId: 'broker',
    categoryId: 'Cripto',
    description: 'Aportación BTC',
    amount: 100,
    instrumentId: 'i-btc',
    side: 'buy',
    units: 1,
    unitPrice: 100,
    fee: 0,
    status: 'pending',
    createdAt: '2024-02-01T00:00:00.000Z',
    updatedAt: '2024-02-01T00:00:00.000Z',
    transactionId: null,
    ...overrides,
  }
}

function setupState(pendingMovements: PendingMovement[]) {
  setActivePinia(createTestPinia())
  const financialStore = useFinancialStateStore()
  financialStore.replaceState(
    makeState({
      year: 2024,
      currency: 'EUR',
      accounts: [
        { kind: 'cash', id: 'checking', name: 'Cuenta', openingBalance: 1000 },
        { kind: 'cash', id: 'savings', name: 'Ahorro', openingBalance: 0 },
        { kind: 'investment', id: 'broker', name: 'Binance', openingBalance: 500 },
      ],
      categories: [
        { id: 'Vivienda', kind: 'expense', name: 'Vivienda', sortOrder: 0 },
        { id: 'Ocio', kind: 'expense', name: 'Ocio', sortOrder: 1 },
        { id: 'Cripto', kind: 'investment', name: 'Cripto', sortOrder: 0 },
      ],
      transactions: [],
      wealthSnapshots: [],
      budgetCells: [],
      goals: [],
      contributions: [],
      recurringRules: [],
      pendingMovements,
      instruments: [
        {
          id: 'i-btc',
          type: 'crypto',
          symbol: 'BTC',
          market: 'cripto',
          currency: 'EUR',
          provider: 'coingecko',
          active: true,
        },
        {
          id: 'i-eth',
          type: 'crypto',
          symbol: 'ETH',
          market: 'cripto',
          currency: 'EUR',
          provider: 'coingecko',
          active: true,
        },
      ],
      quotes: {},
    }),
  )
  return { financialStore, recurringStore: useRecurringStore() }
}

/**
 * The financial decision keeps living in the store; #492 only changed when it
 * reports acceptance. `confirmPending` now resolves after the durable
 * reservation, so the calls below await it. The durable acceptance, restart,
 * publication-order and repeat coverage moved to
 * `tests/integration/client-storage/recurring-confirm-durable.test.ts` and
 * `tests/integration/server/round-trip/recurring-durable.test.ts`.
 */
describe('confirmPending — editing and confirming in one step (issue #408)', () => {
  it('applies the edit and the confirmation together', async () => {
    const { financialStore, recurringStore } = setupState([expensePending()])

    expect(
      (
        await recurringStore.confirmPending('pm-exp', {
          date: '2024-02-03',
          accountId: 'checking',
          categoryId: 'Ocio',
          description: 'Alquiler ajustado',
          amount: 925,
        })
      ).accepted,
    ).toBe(true)

    expect(recurringStore.openPendingMovements).toHaveLength(0)
    expect(recurringStore.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      description: 'Alquiler ajustado',
      amount: 925,
      occurrenceDate: '2024-02-01',
    })
    expect(financialStore.transactions).toHaveLength(1)
    expect(financialStore.transactions[0]).toMatchObject({
      type: 'expense',
      date: '2024-02-03',
      accountId: 'checking',
      categoryId: 'Ocio',
      description: 'Alquiler ajustado',
      amount: 925,
    })
  })

  it('recomputes a purchase from units, price and fee instead of the previous amount', async () => {
    const { financialStore, recurringStore } = setupState([investmentPending()])

    expect(
      (
        await recurringStore.confirmPending('pm-inv', {
          date: '2024-02-02',
          accountId: 'broker',
          categoryId: 'Cripto',
          description: 'Compra BTC',
          amount: 999,
          instrumentId: 'i-btc',
          side: 'buy',
          units: 0.5,
          unitPrice: 20000,
          fee: 10,
          time: '10:30',
        })
      ).accepted,
    ).toBe(true)

    expect(financialStore.transactions[0]).toMatchObject({
      type: 'investment',
      instrumentId: 'i-btc',
      symbol: 'BTC',
      side: 'buy',
      units: 0.5,
      unitPrice: 20000,
      fee: 10,
      time: '10:30',
      description: 'Compra BTC',
      amount: 10010,
    })
    expect(recurringStore.pendingMovements[0].amount).toBe(10010)
  })

  it('recomputes a sale as a negative amount', async () => {
    const { financialStore, recurringStore } = setupState([investmentPending()])

    expect(
      (
        await recurringStore.confirmPending('pm-inv', {
          date: '2024-02-02',
          accountId: 'broker',
          categoryId: 'Cripto',
          description: 'Venta BTC',
          amount: 1,
          instrumentId: 'i-btc',
          side: 'sell',
          units: 2,
          unitPrice: 100,
          fee: 1,
        })
      ).accepted,
    ).toBe(true)

    expect(financialStore.transactions[0]).toMatchObject({
      type: 'investment',
      side: 'sell',
      amount: -199,
    })
    expect(recurringStore.pendingMovements[0].amount).toBe(199)
  })

  it('recalculates when an expense is reclassified as an investment', async () => {
    const { financialStore, recurringStore } = setupState([expensePending()])

    expect(
      (
        await recurringStore.confirmPending('pm-exp', {
          date: '2024-02-02',
          accountId: 'broker',
          categoryId: 'Cripto',
          description: 'Compra ETH',
          amount: 50,
          type: 'investment',
          destinationAccountId: 'broker',
          instrumentId: 'i-eth',
          side: 'buy',
          units: 2,
          unitPrice: 90,
          fee: 2,
        })
      ).accepted,
    ).toBe(true)

    expect(financialStore.transactions[0]).toMatchObject({
      type: 'investment',
      instrumentId: 'i-eth',
      symbol: 'ETH',
      units: 2,
      unitPrice: 90,
      fee: 2,
      amount: 182,
    })
  })

  it('rejects a saving whose destination is its origin', async () => {
    const { financialStore, recurringStore } = setupState([expensePending()])

    expect(
      (
        await recurringStore.confirmPending('pm-exp', {
          date: '2024-02-01',
          accountId: 'checking',
          type: 'saving',
          destinationAccountId: 'checking',
          categoryId: 'Vivienda',
          description: 'Alquiler',
          amount: 900,
        })
      ).accepted,
    ).toBe(false)

    expectInvalidEdit(financialStore, recurringStore)
  })

  it('rejects a non-positive amount', async () => {
    const { financialStore, recurringStore } = setupState([expensePending()])

    expect(
      (
        await recurringStore.confirmPending('pm-exp', {
          date: '2024-02-01',
          accountId: 'checking',
          categoryId: 'Vivienda',
          description: 'Alquiler',
          amount: 0,
        })
      ).accepted,
    ).toBe(false)

    expectInvalidEdit(financialStore, recurringStore)
  })

  it('rejects a blank description', async () => {
    const { financialStore, recurringStore } = setupState([expensePending()])

    expect(
      (
        await recurringStore.confirmPending('pm-exp', {
          date: '2024-02-01',
          accountId: 'checking',
          categoryId: 'Vivienda',
          description: '   ',
          amount: 900,
        })
      ).accepted,
    ).toBe(false)

    expectInvalidEdit(financialStore, recurringStore)
  })

  it('counts the confirmed movement in the accounting month chosen while editing (#573)', async () => {
    const { financialStore, recurringStore } = setupState([expensePending()])

    expect(
      (
        await recurringStore.confirmPending('pm-exp', {
          date: '2024-02-01',
          accountId: 'checking',
          categoryId: 'Vivienda',
          description: 'Alquiler',
          amount: 900,
          accountingMonth: 3,
        })
      ).accepted,
    ).toBe(true)

    expect(financialStore.transactions[0]).toMatchObject({ date: '2024-02-01', month: 3 })
    expect(recurringStore.pendingMovements[0]).toMatchObject({ accountingMonth: 3 })
  })

  it('keeps the pending row accounting month when confirming without editing (#573)', async () => {
    const { financialStore, recurringStore } = setupState([expensePending({ accountingMonth: 3 })])

    expect((await recurringStore.confirmPending('pm-exp')).accepted).toBe(true)

    expect(financialStore.transactions[0]).toMatchObject({ date: '2024-02-01', month: 3 })
  })

  it('rejects an investment confirmation without a catalog instrument or destination (#654)', async () => {
    const withoutInstrument = setupState([
      investmentPending({ instrumentId: undefined, id: 'pm-no-inst' }),
    ])
    expect((await withoutInstrument.recurringStore.confirmPending('pm-no-inst')).accepted).toBe(
      false,
    )
    expect(withoutInstrument.financialStore.transactions).toHaveLength(0)

    const withoutDestination = setupState([
      investmentPending({ destinationAccountId: undefined, id: 'pm-no-dest' }),
    ])
    expect((await withoutDestination.recurringStore.confirmPending('pm-no-dest')).accepted).toBe(
      false,
    )
    expect(withoutDestination.financialStore.transactions).toHaveLength(0)
  })

  it('confirms without editing exactly as before', async () => {
    const { financialStore, recurringStore } = setupState([
      expensePending({ description: '  Alquiler  ' }),
    ])

    expect((await recurringStore.confirmPending('pm-exp')).accepted).toBe(true)

    expect(financialStore.transactions[0]).toMatchObject({
      type: 'expense',
      date: '2024-02-01',
      description: 'Alquiler',
      amount: 900,
    })
    expect(recurringStore.pendingCount).toBe(0)
    expect(recurringStore.pendingMovements[0].description).toBe('  Alquiler  ')
  })
})

function expectInvalidEdit(
  financialStore: ReturnType<typeof useFinancialStateStore>,
  recurringStore: ReturnType<typeof useRecurringStore>,
): void {
  expect(financialStore.transactions).toHaveLength(0)
  expect(recurringStore.pendingCount).toBe(1)
  expect(recurringStore.openPendingMovements[0]).toMatchObject({
    status: 'pending',
    amount: 900,
    description: 'Alquiler',
  })
}
