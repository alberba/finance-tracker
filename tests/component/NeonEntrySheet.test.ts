import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { useEntrySheet } from '../../src/composables/useEntrySheet'
import NeonEntrySheet from '../../src/neon/entry/NeonEntrySheet.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useUiStore } from '../../src/stores/ui'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('../../src/scripts/toast', () => ({ showToast }))
vi.mock('../../src/lib/client/movement-commands', () => ({ syncMovements: vi.fn() }))

let pinia: Pinia
const wrappers: { unmount(): void }[] = []

beforeEach(() => {
  // The desktop: a phone opens new movements full screen instead.
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media.includes('width >='),
    media,
    addEventListener() {},
    removeEventListener() {},
  }))
  showToast.mockClear()
  pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().patchState((draft) => {
    draft.accounts = [
      { id: 'corriente', name: 'Corriente', openingBalance: 0 },
      { id: 'hucha', name: 'Hucha', openingBalance: 0 },
    ]
    draft.expenseCategories = ['Comida']
    draft.incomeCategories = ['Nómina']
    draft.savingCategories = ['Fondo de emergencia']
    draft.investmentCategories = ['Fondos']
    draft.transactions = []
  })
})
afterEach(() => {
  useEntrySheet().closeEntrySheet()
  vi.unstubAllGlobals()
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
})

async function openSheet() {
  const wrapper = mount(NeonEntrySheet, { attachTo: document.body, global: { plugins: [pinia] } })
  wrappers.push(wrapper)
  useEntrySheet().openEntrySheet()
  await nextTick()
  await nextTick()
  return wrapper
}

const transactions = () => useFinancialStateStore().transactions

describe('NeonEntrySheet', () => {
  it.each([
    ['expense', 'Comida'],
    ['income', 'Nómina'],
    ['saving', 'Fondo de emergencia'],
    ['investment', 'Fondos'],
  ] as const)('saves a %s', async (type, category) => {
    const wrapper = await openSheet()
    await wrapper.get(`[data-entry-type="${type}"]`).trigger('click')
    await wrapper.get('[name="amount"]').setValue('12,5')
    await wrapper.get('form').trigger('submit')

    expect(transactions()).toHaveLength(1)
    expect(transactions()[0]).toMatchObject({ type, category, amount: 12.5 })
    expect(useEntrySheet().open.value).toBe(false)
  })

  it('rejects a zero amount and keeps the sheet open', async () => {
    const wrapper = await openSheet()
    await wrapper.get('form').trigger('submit')

    expect(showToast).toHaveBeenCalledWith('El importe debe ser mayor que 0.')
    expect(transactions()).toHaveLength(0)
    expect(useEntrySheet().open.value).toBe(true)
  })

  it('never offers the origin account as destination of a saving', async () => {
    const wrapper = await openSheet()
    await wrapper.get('[data-entry-type="saving"]').trigger('click')

    const destination = wrapper
      .findAllComponents({ name: 'NeonEntryPicker' })
      .map((picker) => picker.props() as { label: string; options: { value: string }[] })
      .find((picker) => picker.label === 'Cuenta destino')
    expect(destination?.options.map((option) => option.value)).toEqual(['hucha'])
  })

  it('saves nothing on close and reopens empty', async () => {
    const wrapper = await openSheet()
    await wrapper.get('[data-entry-type="income"]').trigger('click')
    await wrapper.get('[name="amount"]').setValue('50')
    await wrapper.get('[name="description"]').setValue('Algo')
    await wrapper.get('[aria-label="Cerrar"]').trigger('click')
    await nextTick()
    await nextTick()

    expect(transactions()).toHaveLength(0)

    useEntrySheet().openEntrySheet()
    await nextTick()
    await nextTick()
    await nextTick()
    expect((wrapper.get('[name="amount"]').element as HTMLInputElement).value).toBe('')
    expect((wrapper.get('[name="description"]').element as HTMLInputElement).value).toBe('')
    expect(wrapper.get('[data-entry-type="expense"]').attributes('aria-checked')).toBe('true')
  })
})

describe('NeonEntrySheet: compra desde Inversión', () => {
  beforeEach(() => {
    useFinancialStateStore().patchState((draft) => {
      draft.investmentAssets = [
        { id: 'crypto', name: 'Crypto', openingBalance: 0 },
        { id: 'bitvavo', name: 'Bitvavo', openingBalance: 0 },
      ]
      draft.instruments = [
        {
          id: 'i-eth',
          investmentAssetId: 'crypto',
          type: 'crypto',
          symbol: 'ETH',
          market: 'CRYPTO',
          currency: 'EUR',
          provider: 'yahoo',
          active: true,
        },
      ]
    })
    useUiStore().ui.activeSection = 'investment'
  })

  const picker = (wrapper: Awaited<ReturnType<typeof openSheet>>, label: string) =>
    wrapper
      .findAllComponents({ name: 'NeonEntryPicker' })
      .find((item) => (item.props() as { label: string }).label === label)

  async function fillPurchase(wrapper: Awaited<ReturnType<typeof openSheet>>, symbol: string) {
    await wrapper.get('[name="symbol"]').setValue(symbol)
    await wrapper.get('[name="units"]').setValue('2')
    await wrapper.get('[name="unitPrice"]').setValue('100')
  }

  it('pide la cuenta de inversión y propone la del instrumento del símbolo', async () => {
    const wrapper = await openSheet()
    await fillPurchase(wrapper, 'eth')

    expect(picker(wrapper, 'Cuenta de inversión')?.props('modelValue')).toBe('crypto')

    await wrapper.get('form').trigger('submit')

    expect(transactions()[0]).toMatchObject({
      type: 'investment',
      symbol: 'ETH',
      instrumentId: 'i-eth',
      destinationAccountId: 'crypto',
    })
  })

  it('guarda la cuenta de inversión que el usuario elige', async () => {
    const wrapper = await openSheet()
    await fillPurchase(wrapper, 'ETH')

    // happy-dom has no popover API: choosing an option closes its panel with it.
    Object.assign(HTMLElement.prototype, { hidePopover() {} })
    const choice = picker(wrapper, 'Cuenta de inversión')!
    const bitvavo = choice
      .findAll('[data-picker-option]')
      .find((option) => option.text() === 'Bitvavo')!
    await bitvavo.trigger('click')
    await wrapper.get('form').trigger('submit')
    delete (HTMLElement.prototype as { hidePopover?: () => void }).hidePopover

    expect(transactions()[0]).toMatchObject({
      instrumentId: 'i-eth',
      destinationAccountId: 'bitvavo',
    })
  })
})

describe('NeonEntrySheet: cuentas de inversión archivadas', () => {
  beforeEach(() => {
    useFinancialStateStore().patchState((draft) => {
      draft.investmentAssets = [
        { id: 'etf', name: 'ETF', openingBalance: 0, archived: true },
        { id: 'tr', name: 'Trade Republic', openingBalance: 0 },
      ]
    })
    useUiStore().ui.activeSection = 'investment'
  })

  const picker = (wrapper: Awaited<ReturnType<typeof openSheet>>) =>
    wrapper
      .findAllComponents({ name: 'NeonEntryPicker' })
      .find((item) => (item.props() as { label: string }).label === 'Cuenta de inversión')!

  it('no ofrece la cuenta archivada y arranca en la primera activa aunque el símbolo no tenga instrumento', async () => {
    const wrapper = await openSheet()

    expect((picker(wrapper).props() as { options: { value: string }[] }).options).toEqual([
      expect.objectContaining({ value: 'tr' }),
    ])
    expect(picker(wrapper).props('modelValue')).toBe('tr')

    await wrapper.get('[name="symbol"]').setValue('XYZ')
    await wrapper.get('[name="units"]').setValue('2')
    await wrapper.get('[name="unitPrice"]').setValue('100')
    await wrapper.get('form').trigger('submit')

    expect(transactions()[0]).toMatchObject({ symbol: 'XYZ', destinationAccountId: 'tr' })
  })
})

describe('NeonEntrySheet: teclado del móvil', () => {
  beforeEach(() => {
    // A phone: a new movement fills the screen and has its own keypad.
    vi.stubGlobal('matchMedia', (media: string) => ({
      matches: false,
      media,
      addEventListener() {},
      removeEventListener() {},
    }))
  })

  it('una cuenta se resuelve al pulsar el siguiente operador y se guarda su resultado', async () => {
    const wrapper = await openSheet()
    // 2 + 3 × 4: «×» settles 2 + 3 first, so it comes to 20, not 14.
    for (const key of ['2', 'Sumar', '3', 'Multiplicar', '4']) {
      await wrapper.get(`button[aria-label="${key}"]`).trigger('click')
    }
    await wrapper.get('form').trigger('submit')

    expect(transactions()).toHaveLength(1)
    expect(transactions()[0]).toMatchObject({ type: 'expense', amount: 20 })
  })
})
