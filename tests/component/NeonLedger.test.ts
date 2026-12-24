import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'

import NeonLedger from '../../src/neon/sections/transactions/NeonLedger.vue'
import type {
  LedgerMonthView,
  LedgerRowView,
} from '../../src/neon/sections/transactions/registry-view-model'

function row(id: string): LedgerRowView {
  return {
    id,
    description: id,
    meta: 'Cuenta',
    category: 'Comida',
    type: 'expense',
    amount: '−1,00 €',
    tone: 'text',
    label: id,
    remote: false,
    provider: null,
    providerName: null,
    recurring: false,
  }
}

function october(ids: string[]): LedgerMonthView {
  return {
    key: '2026-10',
    month: 10,
    title: 'Octubre 2026',
    count: `${ids.length} movimientos`,
    net: '',
    days: [{ date: '2026-10-09', label: 'Hoy', net: '', rows: ids.map(row) }],
  }
}

let wrapper: ReturnType<typeof mount<typeof NeonLedger>>

function mountLedger(ids: string[]) {
  wrapper = mount(NeonLedger, {
    attachTo: document.body,
    props: {
      months: [october(ids)],
      olderLabel: '',
      moreLabel: '',
      openId: null,
      staggerRows: false,
    },
    // Test utils replaces Vue's group with a stub that never measures or animates.
    global: { stubs: { 'transition-group': false } },
  })
  return wrapper
}

const shownRows = () =>
  wrapper.findAll('[data-tx-id]').map((button) => button.attributes('data-tx-id'))

afterEach(() => {
  wrapper.unmount()
  vi.unstubAllGlobals()
  // happy-dom has no `animate`, and the other files share this document.
  Reflect.deleteProperty(Element.prototype, 'animate')
})

it('no mide las filas al cambiar la lista: con cientos, buscar bloqueaba la página', async () => {
  const ids = Array.from({ length: 50 }, (_, index) => `fila-${index}`)
  mountLedger(ids)
  const measured = vi.spyOn(Element.prototype, 'getBoundingClientRect')

  await wrapper.setProps({ months: [october(ids.slice(0, 5))] })

  expect(shownRows()).toHaveLength(5)
  expect(measured).not.toHaveBeenCalled()
})

it('pliega la fila que sale y abre hueco a la que entra', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const animations: { onfinish?: () => void; row?: string }[] = []
  Element.prototype.animate = function (this: Element) {
    const animation = { row: this.querySelector('[data-tx-id]')?.getAttribute('data-tx-id') ?? '' }
    animations.push(animation)
    return animation as unknown as Animation
  }
  mountLedger(['cena', 'nomina'])

  await wrapper.setProps({ months: [october(['nomina', 'libro'])] })

  expect(animations.map((animation) => animation.row).toSorted()).toEqual(['cena', 'libro'])
  // The row that leaves stays until it has folded.
  expect(shownRows()).toContain('cena')
  animations.forEach((animation) => animation.onfinish?.())
  expect(shownRows()).toEqual(['nomina', 'libro'])
})
