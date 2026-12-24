import { makeState } from '../helpers/state'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

import DashboardMobile from '../../src/neon/dashboard/DashboardMobile.vue'
import DashboardMonthCard from '../../src/neon/dashboard/DashboardMonthCard.vue'
import { buildNeonDashboardViewModel } from '../../src/neon/dashboard/view-model'
import type { Transaction } from '../../src/scripts/types'

const wrappers: { unmount(): void }[] = []

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.unstubAllGlobals()
})

function movement(type: Transaction['type'], amount: number): Transaction {
  return {
    id: `${type}-${amount}`,
    date: '2026-10-08',
    month: 10,
    type,
    accountId: 'bank',
    categoryId: null,
    description: `${type} ${amount}`,
    amount,
  }
}

/** October 2026 with 100 € spent and the given investment movement. */
const october = (investment: number) =>
  buildNeonDashboardViewModel({
    state: makeState({
      year: 2026,
      accounts: [{ kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 1000 }],
      transactions: [movement('expense', 100), movement('investment', investment)],
    }),
    pending: [],
    range: '1a',
    today: '2026-10-09',
  })

/** Each figure of the month as «label amount», without repeated or no-break spaces. */
const figures = (items: { text(): string }[]) =>
  items.map((item) => item.text().replace(/\s+/g, ' ').trim())

function mountMobile(investment: number) {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  }))
  const pinia = createPinia()
  setActivePinia(pinia)
  const wrapper = mount(DashboardMobile, {
    global: { plugins: [pinia] },
    props: { viewModel: october(investment) },
  })
  wrappers.push(wrapper)
  return figures(wrapper.findAll('[aria-label="Entradas y salidas del mes"] li'))
}

describe('una venta en el Dashboard', () => {
  it('entra con «+» en la tarjeta del mes del escritorio', () => {
    const vm = october(-500)
    const wrapper = mount(DashboardMonthCard, { props: { month: vm.month, pendingCount: 0 } })
    wrappers.push(wrapper)

    expect(figures(wrapper.findAll('li'))).toContainEqual(expect.stringMatching(/\+500,00 €$/))
  })

  it('conserva el «+» en el móvil, donde lo que va en el sentido de su etiqueta no lleva signo', () => {
    expect(mountMobile(-500)[2]).toMatch(/[^−]\+500,00 €$/)
    expect(mountMobile(500).slice(1)).toEqual([
      expect.stringMatching(/[^+−]100,00 €$/),
      expect.stringMatching(/[^+−]500,00 €$/),
    ])
  })
})
