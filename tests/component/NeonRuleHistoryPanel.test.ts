import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import NeonRuleHistoryPanel from '../../src/neon/sections/settings/NeonRuleHistoryPanel.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'

describe('historial de la regla (#664)', () => {
  let pinia: ReturnType<typeof createPinia>
  const mounted: Array<{ unmount(): void }> = []

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    useFinancialStateStore().commitState((draft) => {
      draft.accounts = [
        {
          id: 'cash',
          kind: 'cash',
          name: 'Cuenta',
          openingBalance: 0,
          currency: 'EUR',
          archived: false,
        },
        {
          id: 'inv',
          kind: 'investment',
          name: 'Inversión',
          openingBalance: 0,
          currency: 'EUR',
          archived: false,
        },
      ] as never
      draft.categories = [{ id: 'cat', kind: 'investment', name: 'Cripto', sortOrder: 0 }] as never
      draft.recurringRules = [
        {
          id: 'rule-1',
          type: 'investment',
          accountId: 'cash',
          destinationAccountId: 'inv',
          categoryId: 'cat',
          description: 'Compra BTC recurrente',
          amount: 100,
          currency: 'EUR',
          frequency: 'monthly',
          interval: 1,
          startDate: '2026-01-01',
          endDate: null,
          active: true,
          lastExecutionDate: '2026-03-10',
          nextOccurrenceDate: '2026-04-10',
        },
      ] as never
      draft.transactions = [
        {
          id: 'tx-1',
          date: '2026-03-12',
          month: 3,
          type: 'investment',
          accountId: 'cash',
          destinationAccountId: 'inv',
          categoryId: 'cat',
          description: 'Compra BTC',
          amount: -101,
        },
      ] as never
      draft.pendingMovements = [
        {
          id: 'occ-1',
          occurrenceKey: 'rule-1:2026-03-10',
          ruleId: 'rule-1',
          occurrenceDate: '2026-03-10',
          type: 'investment',
          accountId: 'cash',
          destinationAccountId: 'inv',
          categoryId: 'cat',
          description: 'Compra BTC recurrente',
          amount: 100,
          status: 'confirmed',
          transactionId: 'tx-1',
          createdAt: '2026-03-10T00:00:00.000Z',
          updatedAt: '2026-03-12T00:00:00.000Z',
        },
      ] as never
    })
  })

  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
  })

  it('shows a fulfilled occurrence as fulfilled and linked with its Movement link and next occurrence', async () => {
    const wrapper = mount(NeonRuleHistoryPanel, {
      attachTo: document.body,
      global: { plugins: [pinia] },
      props: { open: true, ruleId: 'rule-1' },
    })
    mounted.push(wrapper)
    expect(wrapper.get('[data-rule-history-next]').text()).toContain('10 abr')
    expect(wrapper.get('[data-occurrence-status-label]').text()).toBe('Cumplida y enlazada')
    expect(wrapper.get('[data-occurrence-movement]').text()).toContain('Compra BTC')
    const button = wrapper
      .findAll('button')
      .find((candidate) => candidate.text() === 'Ver movimiento')
    expect(button).toBeDefined()
    await button!.trigger('click')
    expect(wrapper.emitted('openMovement')).toEqual([['tx-1']])
  })
})
