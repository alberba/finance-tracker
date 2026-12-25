import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { useEntrySheet } from '../../src/composables/useEntrySheet'
import NeonEntrySheet from '../../src/neon/entry/NeonEntrySheet.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useStockEventsStore } from '../../src/stores/stockevents'
import { useSyncStore } from '../../src/stores/sync'
import { useUiStore } from '../../src/stores/ui'
import { buttonByText } from '../helpers/buttons'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('../../src/scripts/toast', () => ({ showToast }))
vi.mock('../../src/lib/client/movement-commands', async () => {
  const { Effect } = await import('effect')
  const published = vi.fn(() => Effect.succeed(true))
  return {
    publishMovementCreate: published,
    publishMovementUpdate: published,
    publishMovementRemove: published,
    publishMovementsCreate: published,
    publishMovementsUpdate: published,
    publishMovementsRemove: published,
    buildMovementSavePublication: vi.fn(() => Effect.succeed(null)),
    buildMovementData: vi.fn(() => Effect.succeed(null)),
    movementFingerprint: vi.fn(),
  }
})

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
  // No network: a new symbol looks for its price once it is saved.
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  showToast.mockClear()
  pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().commitState((draft) => {
    draft.accounts = [
      { id: 'corriente', kind: 'cash', name: 'Corriente', openingBalance: 0 },
      { id: 'hucha', kind: 'cash', name: 'Hucha', openingBalance: 0 },
    ]
    draft.categories = [
      { id: 'Comida', kind: 'expense', name: 'Comida', sortOrder: 0 },
      { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
      { id: 'Fondo de emergencia', kind: 'saving', name: 'Fondo de emergencia', sortOrder: 0 },
      { id: 'Fondos', kind: 'investment', name: 'Fondos', sortOrder: 0 },
    ]
    draft.transactions = []
  })
})
afterEach(() => {
  useEntrySheet().closeEntrySheet()
  vi.unstubAllGlobals()
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
})

/** Submits and waits for the queue's answer. */
async function submit(wrapper: Awaited<ReturnType<typeof openSheet>>): Promise<void> {
  await wrapper.get('form').trigger('submit')
  await flushPromises()
}

async function openSheet(open = () => useEntrySheet().openEntrySheet()) {
  const wrapper = mount(NeonEntrySheet, { attachTo: document.body, global: { plugins: [pinia] } })
  wrappers.push(wrapper)
  open()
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
  ] as const)('saves a %s', async (type, category) => {
    const wrapper = await openSheet()
    await wrapper.get(`[data-entry-type="${type}"]`).trigger('click')
    await wrapper.get('[name="amount"]').setValue('12,5')
    await submit(wrapper)

    expect(transactions()).toHaveLength(1)
    expect(transactions()[0]).toMatchObject({ type, categoryId: category, amount: 12.5 })
    expect(useEntrySheet().open.value).toBe(false)
  })

  it('guarda «1.250» como mil doscientos cincuenta en el escritorio', async () => {
    const wrapper = await openSheet()
    await wrapper.get('[name="amount"]').setValue('1.250')
    await submit(wrapper)

    expect(transactions()).toMatchObject([{ amount: 1250 }])
  })

  it.each(['1.250,50\u00a0€', '1,250.50', '−1.250,50 EUR', 'US$ 1.250,50', '1.250,50\u00a0CHF'])(
    'guarda el importe pegado «%s»',
    async (text) => {
      const wrapper = await openSheet()
      await wrapper.get('[name="amount"]').setValue(text)
      await submit(wrapper)

      expect(transactions()).toMatchObject([{ amount: 1250.5 }])
    },
  )

  it('pegar un texto que no es un importe conserva el que había', async () => {
    const wrapper = await openSheet()
    const amount = wrapper.get<HTMLInputElement>('[name="amount"]')
    await amount.setValue('12,5')
    await amount.setValue('Total: 1.250,50 €')

    expect(amount.element.value).toBe('12,5')
  })

  it.each([
    ['un espacio', '1 2345', 2, '12345', 1],
    ['un importe con su euro', '1250 €345', 6, '1250345', 4],
  ])('tras %s en medio, el cursor no salta al final', async (_, text, caret, shown, position) => {
    const wrapper = await openSheet()
    const amount = wrapper.get<HTMLInputElement>('[name="amount"]')
    await amount.setValue('12345')
    amount.element.value = text
    amount.element.setSelectionRange(caret, caret)
    await amount.trigger('input')

    expect(amount.element.value).toBe(shown)
    expect(amount.element.selectionStart).toBe(position)
  })

  it('pegar solo «€» con todo seleccionado conserva el importe', async () => {
    const wrapper = await openSheet()
    const amount = wrapper.get<HTMLInputElement>('[name="amount"]')
    await amount.setValue('12,5')
    await amount.setValue('€')
    expect(amount.element.value).toBe('12,5')
    await amount.setValue('')
    expect(amount.element.value).toBe('')
  })

  it('asks for the operation when «Inversión» is chosen outside Inversión, and lets one go back', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.accounts.push({ id: 'broker', kind: 'investment', name: 'Broker', openingBalance: 0 })
    })
    const wrapper = await openSheet()
    await wrapper.get('[data-entry-type="investment"]').trigger('click')
    expect(wrapper.find('[name="amount"]').exists()).toBe(false)
    await wrapper.get('[data-entry-type="expense"]').trigger('click')
    expect(wrapper.find('[name="amount"]').exists()).toBe(true)

    await wrapper.get('[data-entry-type="investment"]').trigger('click')
    await wrapper.get('[name="symbol"]').setValue('VWCE')
    await wrapper.get('[name="units"]').setValue('2')
    await wrapper.get('[name="unitPrice"]').setValue('100')
    await submit(wrapper)

    expect(transactions()).toMatchObject([
      {
        type: 'investment',
        symbol: 'VWCE',
        units: 2,
        unitPrice: 100,
        destinationAccountId: 'broker',
      },
    ])
    expect(useEntrySheet().open.value).toBe(false)
  })

  it('dice bajo el importe que falta, lleva allí el foco y lo retira al corregirlo', async () => {
    const wrapper = await openSheet()
    const amount = wrapper.get<HTMLInputElement>('[name="amount"]')
    await new Promise((resolve) => requestAnimationFrame(resolve))
    wrapper.get<HTMLInputElement>('[name="description"]').element.focus()
    await submit(wrapper)
    await nextTick()

    const error = wrapper.get('[role="alert"]')
    expect(error.text()).toBe('El importe debe ser mayor que 0.')
    expect(amount.attributes()).toMatchObject({
      'aria-invalid': 'true',
      'aria-describedby': error.attributes('id'),
    })
    expect(document.activeElement).toBe(amount.element)
    expect(transactions()).toHaveLength(0)
    expect(useEntrySheet().open.value).toBe(true)

    await amount.setValue('5')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(amount.attributes('aria-invalid')).toBeUndefined()

    // Another type has other fields: the error does not stay behind.
    await amount.setValue('')
    await submit(wrapper)
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(1)
    await wrapper.get('[data-entry-type="investment"]').trigger('click')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    // Nor does it wait for the next opening.
    await wrapper.get('[data-entry-type="expense"]').trigger('click')
    await submit(wrapper)
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(1)
    await wrapper.get('[aria-label="Cerrar"]').trigger('click')
    await nextTick()
    useEntrySheet().openEntrySheet()
    await nextTick()
    await nextTick()
    await nextTick()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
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

  it('solo se cierra al pulsar el velo si la pulsación empieza y termina fuera', async () => {
    const wrapper = await openSheet()
    const dialog = wrapper.get('dialog').element as HTMLDialogElement
    dialog.getBoundingClientRect = () =>
      ({ left: 100, right: 500, top: 100, bottom: 300, width: 400, height: 200 }) as DOMRect
    const point = (type: string, clientX: number, clientY: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperties(event, {
        clientX: { value: clientX },
        clientY: { value: clientY },
        button: { value: 0 },
        pointerId: { value: 1 },
      })
      return event
    }

    wrapper.get('form').element.dispatchEvent(point('pointerdown', 200, 150))
    dialog.dispatchEvent(point('click', 600, 10))
    await nextTick()
    expect(useEntrySheet().open.value).toBe(true)

    dialog.dispatchEvent(point('pointerdown', 600, 10))
    dialog.dispatchEvent(point('click', 600, 10))
    expect(useEntrySheet().open.value).toBe(false)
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
    useFinancialStateStore().commitState((draft) => {
      draft.accounts = [
        ...draft.accounts,
        { id: 'crypto', kind: 'investment', name: 'Crypto', openingBalance: 0 },
        { id: 'bitvavo', kind: 'investment', name: 'Bitvavo', openingBalance: 0 },
      ]
      draft.instruments = [
        {
          id: 'i-eth',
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

  it('al pasar a «Apertura» se va el error del precio, que ahí no hace falta', async () => {
    const wrapper = await openSheet()
    await fillPurchase(wrapper, 'eth')
    await wrapper.get('[name="unitPrice"]').setValue('')
    await submit(wrapper)
    expect(wrapper.get('[role="alert"]').text()).toBe('Indica el precio.')

    const opening = wrapper.findAll('[role="radio"]').find((item) => item.text() === 'Apertura')!
    await opening.trigger('click')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('«10 €» no son 10 títulos, pero el precio sí admite su euro', async () => {
    const wrapper = await openSheet()
    await fillPurchase(wrapper, 'eth')
    await wrapper.get('[name="unitPrice"]').setValue('1.250,50 €')
    await wrapper.get('[name="units"]').setValue('10 €')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.get('[role="alert"]').text()).toBe('Indica los títulos.')

    await wrapper.get('[name="units"]').setValue('2')
    await submit(wrapper)
    expect(transactions()).toMatchObject([{ units: 2, unitPrice: 1250.5 }])
  })

  it('pide la cuenta de inversión y propone la del instrumento del símbolo', async () => {
    const wrapper = await openSheet()
    await fillPurchase(wrapper, 'eth')

    expect(picker(wrapper, 'Cuenta de inversión')?.props('modelValue')).toBe('crypto')

    await submit(wrapper)

    expect(transactions()[0]).toMatchObject({
      type: 'investment',
      symbol: 'ETH',
      instrumentId: 'i-eth',
      destinationAccountId: 'crypto',
    })
  })

  function buyEthAsCripto(): void {
    useFinancialStateStore().commitState((draft) => {
      draft.categories.push({ id: 'Cripto', kind: 'investment', name: 'Cripto', sortOrder: 1 })
      draft.transactions = [
        {
          id: 'eth-1',
          date: '2026-01-10',
          month: 1,
          type: 'investment',
          accountId: 'corriente',
          destinationAccountId: 'crypto',
          categoryId: 'Cripto',
          description: 'Compra ETH',
          amount: 100,
          instrumentId: 'i-eth',
          symbol: 'ETH',
          side: 'buy',
          units: 1,
          unitPrice: 100,
          createdAt: '2026-01-10T00:00:00.000Z',
        },
      ]
    })
  }

  it('propone la categoría de la última operación del símbolo y la dice en la fila plegada', async () => {
    buyEthAsCripto()
    const wrapper = await openSheet()
    const details = () => wrapper.get('[data-operation-details]').text()
    expect(details()).toContain('Corriente → Crypto · Fondos')

    await fillPurchase(wrapper, 'ETH')
    expect(details()).toContain('Corriente → Crypto · Cripto')
    await submit(wrapper)

    expect(transactions().map((tx) => tx.categoryId)).toEqual(['Cripto', 'Cripto'])
  })

  it('la categoría elegida a mano no cambia al escribir el símbolo', async () => {
    buyEthAsCripto()
    const wrapper = await openSheet()
    picker(wrapper, 'Categoría')!.vm.$emit('update:modelValue', 'Fondos')
    await fillPurchase(wrapper, 'ETH')
    await submit(wrapper)

    expect(transactions().find((tx) => tx.id !== 'eth-1')?.categoryId).toBe('Fondos')
  })

  it('en una apertura, la fila plegada no nombra el broker', async () => {
    const wrapper = await openSheet()
    await fillPurchase(wrapper, 'ETH')
    await wrapper
      .findAll('[role="radio"], input[type="radio"]')
      .find(
        (radio) => (radio.element.closest('label') ?? radio.element).textContent === 'Apertura',
      )!
      .trigger('click')

    const details = wrapper.get('[data-operation-details]').text()
    expect(details).toContain('Crypto')
    expect(details).not.toContain('Corriente')
  })

  it('pliega cuentas, categoría y hora, y las despliega al guardar si falta una', async () => {
    const wrapper = await openSheet()
    await fillPurchase(wrapper, 'ETH')
    const details = wrapper.get('[data-operation-details]')
    expect(details.attributes('aria-expanded')).toBe('false')
    expect(details.text()).toContain('→ Crypto')

    await wrapper.get('[name="time"]').setValue('')
    await details.trigger('click')
    expect(details.attributes('aria-expanded')).toBe('false')
    await submit(wrapper)

    expect(details.attributes('aria-expanded')).toBe('true')
    expect(transactions()).toHaveLength(0)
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
    await submit(wrapper)
    delete (HTMLElement.prototype as { hidePopover?: () => void }).hidePopover

    expect(transactions()[0]).toMatchObject({
      instrumentId: 'i-eth',
      destinationAccountId: 'bitvavo',
    })
  })
})

describe('NeonEntrySheet: apertura desde el cierre (#703)', () => {
  const aaa = (id: string, market: string) => ({
    id,
    type: 'stock' as const,
    symbol: 'AAA',
    market,
    currency: 'EUR',
    active: true,
  })

  async function openOpening() {
    useFinancialStateStore().commitState((draft) => {
      draft.accounts = [
        ...draft.accounts,
        { id: 'viva', kind: 'investment', name: 'Viva', openingBalance: 0 },
        { id: 'vieja', kind: 'investment', name: 'Vieja', openingBalance: 400, archived: true },
      ]
      draft.instruments = [aaa('aaa-1', 'XETRA'), aaa('aaa-2', 'NYSE')]
    })
    const wrapper = await openSheet(() =>
      useEntrySheet().openInvestmentEntry({
        side: 'opening',
        symbol: 'AAA',
        instrumentId: 'aaa-2',
        categoryId: 'Fondos',
        destinationAccountId: 'vieja',
        before: { year: 2026, month: 1 },
      }),
    )
    await wrapper.get('[name="units"]').setValue('4')
    await wrapper.get('[name="unitPrice"]').setValue('100')
    return wrapper
  }

  it('va al instrumento y a la cuenta pedidos, y no descuenta efectivo en Stock Events', async () => {
    const stockEvents = useStockEventsStore()
    vi.spyOn(stockEvents, 'canSyncSymbol').mockReturnValue(true)
    stockEvents.settings.tradesToCash = true
    const sync = vi.spyOn(stockEvents, 'syncMovement').mockResolvedValue('synced')
    const wrapper = await openOpening()
    expect(wrapper.text()).not.toContain('efectivo en Stock Events')
    await submit(wrapper)

    expect(useFinancialStateStore().instruments).toHaveLength(2)
    expect(transactions()).toMatchObject([
      { side: 'opening', instrumentId: 'aaa-2', destinationAccountId: 'vieja', date: '2026-01-01' },
    ])
    expect(sync).toHaveBeenCalledWith(expect.anything(), { toCash: false })
  })

  it('con otro símbolo escrito ya no es el instrumento pedido', async () => {
    const wrapper = await openOpening()
    await wrapper.get('[name="symbol"]').setValue('BBB')
    await submit(wrapper)

    expect(transactions()).toHaveLength(1)
    expect(transactions()[0].instrumentId).not.toBe('aaa-2')
  })
})

describe('NeonEntrySheet: Stock Events sin haber abierto Configuración', () => {
  /** Answers only for Stock Events; returns the operations sent to it. */
  async function openPurchase(keyStatus: () => Promise<Response>) {
    const sent: Array<Record<string, unknown>> = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/integrations/stockevents') return keyStatus()
      if (url !== '/api/stockevents/transactions') throw new TypeError('Failed to fetch')
      sent.push(JSON.parse(String(init?.body)).transaction)
      return Response.json({ transaction: { id: 'x', watchlistId: 'w', symbol: 'VWCE' } })
    })
    useFinancialStateStore().commitState((draft) => {
      draft.accounts = [
        ...draft.accounts,
        { id: 'broker', kind: 'investment', name: 'Broker', openingBalance: 0 },
      ]
      draft.stockEvents = {
        ...draft.stockEvents,
        enabled: true,
        tradesToCash: true,
        symbolMappings: [
          { symbol: 'VWCE', sync: true, watchlistId: 'w', targetSymbol: '', hidden: false },
        ],
      }
    })
    const wrapper = await openSheet()
    await wrapper.get('[data-entry-type="investment"]').trigger('click')
    await flushPromises()
    await wrapper.get('[name="symbol"]').setValue('VWCE')
    await wrapper.get('[name="units"]').setValue('2')
    await wrapper.get('[name="unitPrice"]').setValue('100')
    return { wrapper, sent }
  }
  const cashSwitch = '[role="switch"][aria-label="Descontar del efectivo en Stock Events"]'

  it('ofrece descontar el efectivo y manda lo que se elige', async () => {
    const { wrapper, sent } = await openPurchase(async () => Response.json({ configured: true }))
    expect(wrapper.get(cashSwitch).attributes('aria-checked')).toBe('true')
    await wrapper.get(cashSwitch).trigger('click')
    await submit(wrapper)

    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).not.toHaveProperty('toCash')
  })

  it.each([
    ['falla', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['no llega', () => new Promise<Response>(() => {})],
  ])('si la consulta de la clave %s, guarda y manda el ajuste guardado', async (_, keyStatus) => {
    const { wrapper, sent } = await openPurchase(keyStatus)
    expect(wrapper.find(cashSwitch).exists()).toBe(false)
    await submit(wrapper)

    expect(transactions()).toHaveLength(1)
    await vi.waitFor(() => expect(sent).toMatchObject([{ symbol: 'VWCE', toCash: true }]))
  })
})

describe('NeonEntrySheet: cuentas de inversión archivadas', () => {
  beforeEach(() => {
    useFinancialStateStore().commitState((draft) => {
      draft.accounts = [
        ...draft.accounts,
        { id: 'etf', kind: 'investment', name: 'ETF', openingBalance: 0, archived: true },
        { id: 'tr', kind: 'investment', name: 'Trade Republic', openingBalance: 0 },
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
    await submit(wrapper)

    expect(transactions()[0]).toMatchObject({ symbol: 'XYZ', destinationAccountId: 'tr' })
  })
})

describe('NeonEntrySheet: vender más títulos de los que hay', () => {
  beforeEach(() => {
    useFinancialStateStore().commitState((draft) => {
      draft.accounts.push({ id: 'broker', kind: 'investment', name: 'Broker', openingBalance: 0 })
      draft.instruments = [
        { id: 'vwce', type: 'etf', symbol: 'VWCE', market: '', currency: 'EUR', active: true },
      ]
      draft.transactions = [
        {
          id: 'held',
          date: '2020-01-10',
          month: 1,
          type: 'investment',
          accountId: 'corriente',
          destinationAccountId: 'broker',
          categoryId: 'Fondos',
          description: 'Compra 6 VWCE',
          amount: 600,
          side: 'buy',
          units: 6,
          unitPrice: 100,
          instrumentId: 'vwce',
        },
      ]
    })
  })

  const saved = (side: string) => transactions().find((movement) => movement.side === side)

  async function sellTen(prepare?: (wrapper: Awaited<ReturnType<typeof openSheet>>) => unknown) {
    const wrapper = await openSheet(() =>
      useEntrySheet().openInvestmentEntry({ side: 'sell', symbol: 'VWCE', categoryId: 'Fondos' }),
    )
    await wrapper.get('[name="units"]').setValue('10')
    await wrapper.get('[name="unitPrice"]').setValue('200')
    await wrapper.get('input[placeholder="DD/MM/AAAA"]').setValue('12/03/2020')
    await wrapper.get('input[placeholder="DD/MM/AAAA"]').trigger('change')
    await prepare?.(wrapper)
    await submit(wrapper)
    return wrapper
  }

  it('la venta en espera conserva su instrumento, su cambio y su moneda', async () => {
    const wrapper = await sellTen(async (sheet) => {
      await sheet.get('[name="currency"]').setValue('USD')
      await sheet.get('[name="exchangeRate"]').setValue('0,9')
      await buttonByText(sheet, 'USD').trigger('click')
    })
    await buttonByText(wrapper, 'Registrar la apertura que falta').trigger('click')
    await wrapper.get('[name="unitPrice"]').setValue('80')
    await wrapper.get('[name="exchangeRate"]').setValue('0,8')
    await submit(wrapper)
    // The catalog has not come back yet: the instrument is there without its symbol.
    useFinancialStateStore().commitState((draft) => {
      draft.instruments[0].symbol = ''
    })
    await submit(wrapper)

    expect(saved('sell')).toMatchObject({
      instrumentId: 'vwce',
      exchange: { currency: 'USD', rate: 0.9, shownIn: 'operation' },
    })
    expect(transactions()).toHaveLength(3)
  })

  it.each([
    ['saldo inicial', 5000, []],
    [
      'un cierre anterior',
      0,
      [{ id: 'c', year: 2019, month: 12 as const, balances: { broker: 5000 } }],
    ],
  ])('con %s sin apertura no ofrece registrarla', async (_, openingBalance, wealthSnapshots) => {
    useFinancialStateStore().commitState((draft) => {
      draft.year = 2020
      draft.accounts.find(({ id }) => id === 'broker')!.openingBalance = openingBalance
      draft.wealthSnapshots = wealthSnapshots
    })
    const wrapper = await sellTen()

    const dialog = wrapper.get('[role="alertdialog"]')
    expect(dialog.text()).toContain('Tienes 6 títulos')
    expect(dialog.text()).not.toContain('apertura')
  })

  it('dice cuántos hay y solo guarda si se confirma', async () => {
    const wrapper = await sellTen()

    expect(wrapper.get('[role="alertdialog"]').text()).toContain(
      'Tienes 6 títulos de VWCE el 12 de marzo de 2020.',
    )
    expect(transactions()).toHaveLength(1)
    expect(useEntrySheet().open.value).toBe(true)

    const confirm = buttonByText(wrapper, 'Guardar igualmente')
    await Promise.all([confirm.trigger('click'), confirm.trigger('click')])
    await flushPromises()
    expect(transactions()).toHaveLength(2)
    expect(saved('sell')).toMatchObject({ units: 10, date: '2020-03-12' })
    expect(useEntrySheet().open.value).toBe(false)
  })

  it('registra la apertura con los que faltan y vuelve a la venta escrita', async () => {
    const wrapper = await sellTen()
    await buttonByText(wrapper, 'Registrar la apertura que falta').trigger('click')
    await wrapper.get('[name="unitPrice"]').setValue('80')
    await submit(wrapper)

    expect(saved('opening')).toMatchObject({ units: 4, date: '2020-01-01' })
    expect(useEntrySheet().open.value).toBe(true)

    await submit(wrapper)
    expect(saved('sell')).toMatchObject({
      units: 10,
      unitPrice: 200,
      date: '2020-03-12',
    })
    expect(useEntrySheet().open.value).toBe(false)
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
    await submit(wrapper)

    expect(transactions()).toHaveLength(1)
    expect(transactions()[0]).toMatchObject({ type: 'expense', amount: 20 })
  })

  it.each([
    ['1.250', '1.250', 1250],
    ['0.500', '0,500', 0.5],
    ['1.250,50\u00a0€', '1.250,50', 1250.5],
    ['1,250.50', '1.250,50', 1250.5],
    ['US$ 1.250,50', '1.250,50', 1250.5],
    ['−US$ 1.250,50', '1.250,50', 1250.5],
    ['1.250,50\u00a0US$', '1.250,50', 1250.5],
  ])('un importe pegado como «%s» se guarda como en el escritorio', async (text, shown, amount) => {
    const wrapper = await openSheet()
    const field = wrapper.get<HTMLInputElement>('[name="amount"]')
    await field.setValue(text)
    expect(field.element.value).toBe(shown)
    await submit(wrapper)

    expect(transactions()).toMatchObject([{ amount }])
  })

  it('pegar solo «€» con todo seleccionado conserva el importe', async () => {
    const wrapper = await openSheet()
    const amount = wrapper.get<HTMLInputElement>('[name="amount"]')
    await amount.setValue('1250')
    amount.element.value = '€'
    amount.element.setSelectionRange(1, 1)
    amount.element.dispatchEvent(
      new InputEvent('input', { data: '€', inputType: 'insertFromPaste' }),
    )
    await nextTick()

    expect(amount.element.value).toBe('1.250')
  })

  it.each([
    ['una cifra', ['1', '2'], '12'],
    ['una cuenta', ['1', '2', 'Sumar'], ''],
  ])('pegar un importe con signo detrás de %s no toca el campo', async (_, keys, shown) => {
    const wrapper = await openSheet()
    for (const key of keys) await wrapper.get(`button[aria-label="${key}"]`).trigger('click')
    const amount = wrapper.get<HTMLInputElement>('[name="amount"]')
    expect(amount.element.value).toBe(shown)
    amount.element.value = `${shown}-45,30`
    amount.element.dispatchEvent(
      new InputEvent('input', { data: '-45,30', inputType: 'insertFromPaste' }),
    )
    await nextTick()

    expect(amount.element.value).toBe(shown)
  })
})

describe('NeonEntrySheet: mes contable visible y en todos los flujos (#573)', () => {
  const accountingMonthSelect = (wrapper: Awaited<ReturnType<typeof openSheet>>) =>
    wrapper
      .findAll('select')
      .find((select) => select.element.closest('label')?.textContent?.includes('Cuenta en el mes'))

  it('el alta muestra el selector de mes contable sin abrir el calendario y lo guarda', async () => {
    const wrapper = await openSheet()

    // Sin abrir el calendario en ningún momento: el selector está en el alta.
    const select = accountingMonthSelect(wrapper)
    expect(select).toBeDefined()

    await wrapper.get('input[placeholder="DD/MM/AAAA"]').setValue('28/08/2026')
    await wrapper.get('input[placeholder="DD/MM/AAAA"]').trigger('change')
    await select!.setValue('9')
    await wrapper.get('[name="amount"]').setValue('50')
    await submit(wrapper)

    expect(transactions()[0]).toMatchObject({ date: '2026-08-28', month: 9 })
  })

  it('el alta de inversión guarda un mes contable distinto del de la fecha', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.accounts = [
        ...draft.accounts,
        { id: 'crypto', kind: 'investment', name: 'Crypto', openingBalance: 0 },
      ]
      draft.categories = [{ id: 'Fondos', kind: 'investment', name: 'Fondos', sortOrder: 0 }]
    })
    useUiStore().ui.activeSection = 'investment'
    const wrapper = await openSheet()

    await wrapper.get('[name="symbol"]').setValue('VWCE')
    await wrapper.get('[name="units"]').setValue('2')
    await wrapper.get('[name="unitPrice"]').setValue('100')
    await wrapper.get('input[placeholder="DD/MM/AAAA"]').setValue('28/08/2026')
    await wrapper.get('input[placeholder="DD/MM/AAAA"]').trigger('change')
    const select = accountingMonthSelect(wrapper)
    expect(select).toBeDefined()
    await select!.setValue('9')
    await submit(wrapper)

    expect(transactions()[0]).toMatchObject({ type: 'investment', date: '2026-08-28', month: 9 })
  })

  it('al confirmar un pendiente desde la hoja, el movimiento cuenta en el mes elegido', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.pendingMovements = [
        {
          id: 'pm-exp',
          occurrenceKey: 'rule-exp:2026-02-01',
          ruleId: 'rule-exp',
          occurrenceDate: '2026-02-01',
          type: 'expense',
          accountId: 'corriente',
          categoryId: 'Comida',
          description: 'Compra',
          amount: 50,
          status: 'pending',
          createdAt: '2026-02-01T00:00:00.000Z',
          updatedAt: '2026-02-01T00:00:00.000Z',
          transactionId: null,
        },
      ]
    })
    const wrapper = mount(NeonEntrySheet, {
      attachTo: document.body,
      global: { plugins: [pinia] },
    })
    wrappers.push(wrapper)
    useEntrySheet().openPendingEdit(useFinancialStateStore().state.pendingMovements[0])
    await nextTick()
    await nextTick()

    const select = accountingMonthSelect(wrapper)
    expect(select).toBeDefined()
    await select!.setValue('3')
    await submit(wrapper)

    await vi.waitFor(() => expect(transactions()).toHaveLength(1))
    expect(transactions()[0]).toMatchObject({ date: '2026-02-01', month: 3 })
  })

  it('al confirmar un pendiente con el importe vacío avisa y deja la hoja abierta', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.pendingMovements = [
        {
          id: 'pm-exp',
          occurrenceKey: 'rule-exp:2026-02-01',
          ruleId: 'rule-exp',
          occurrenceDate: '2026-02-01',
          type: 'expense',
          accountId: 'corriente',
          categoryId: 'Comida',
          description: 'Compra',
          amount: 50,
          status: 'pending',
          createdAt: '2026-02-01T00:00:00.000Z',
          updatedAt: '2026-02-01T00:00:00.000Z',
          transactionId: null,
        },
      ]
    })
    const wrapper = mount(NeonEntrySheet, {
      attachTo: document.body,
      global: { plugins: [pinia] },
    })
    wrappers.push(wrapper)
    useEntrySheet().openPendingEdit(useFinancialStateStore().state.pendingMovements[0])
    await nextTick()
    await nextTick()

    await wrapper.get('[name="amount"]').setValue('')
    await submit(wrapper)
    await nextTick()

    expect(wrapper.get('[role="alert"]').text()).toBe('El importe debe ser mayor que 0.')
    expect(transactions()).toHaveLength(0)
    expect(useEntrySheet().open.value).toBe(true)
  })
})

describe('NeonEntrySheet: lo que falta para apuntar una inversión (#330)', () => {
  const requirements = (wrapper: Awaited<ReturnType<typeof openSheet>>) =>
    wrapper
      .findAll('[data-investment-requirement]')
      .map((row) => row.attributes('data-investment-requirement'))

  async function create(wrapper: Awaited<ReturnType<typeof openSheet>>, name?: string) {
    if (name) await wrapper.get('[name="requirementName"]').setValue(name)
    await submit(wrapper)
    await flushPromises()
  }

  /** This device's storage takes every write. */
  const openStorage = () => vi.spyOn(useSyncStore(), 'publishShown').mockResolvedValue(true)

  async function buy(wrapper: Awaited<ReturnType<typeof openSheet>>) {
    await wrapper.get('[name="symbol"]').setValue('VWCE')
    await wrapper.get('[name="units"]').setValue('2')
    await wrapper.get('[name="unitPrice"]').setValue('100')
    await submit(wrapper)
  }

  beforeEach(() => {
    useUiStore().ui.activeSection = 'investment'
  })

  it('si la última que falta no se guarda, la sigue pidiendo con lo escrito', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.accounts = draft.accounts.filter((account) => account.kind !== 'investment')
    })
    // Nobody opened this device's storage, so nothing can be queued: what is saved is this.
    const financial = useFinancialStateStore()
    const saved = financial.state
    vi.spyOn(useSyncStore(), 'repaintSaved').mockImplementation(async () => {
      financial.replaceState(saved)
    })
    const wrapper = await openSheet()
    await create(wrapper, 'Trade Republic')

    expect(requirements(wrapper)).toEqual(['investment'])
    const name = wrapper.get<HTMLInputElement>('[name="requirementName"]')
    expect(name.element.value).toBe('Trade Republic')
  })

  it('sin cuentas, las crea en la hoja y deja apuntar la compra en ellas', async () => {
    openStorage()
    const store = useFinancialStateStore()
    store.commitState((draft) => {
      draft.accounts = []
      draft.categories = draft.categories.filter((category) => category.kind !== 'investment')
    })
    const wrapper = await openSheet()

    expect(requirements(wrapper)).toEqual(['cash', 'investment'])
    expect(wrapper.find('[name="symbol"]').exists()).toBe(false)

    await wrapper.get('[name="requirementBalance"]').setValue('1500')
    await create(wrapper, 'Nómina')
    await create(wrapper, 'Trade Republic')
    await buy(wrapper)

    const [bank, broker] = store.state.accounts
    expect(bank).toMatchObject({ kind: 'cash', name: 'Nómina', openingBalance: 1500 })
    expect(broker).toMatchObject({ kind: 'investment', name: 'Trade Republic', openingBalance: 0 })
    expect(transactions()[0]).toMatchObject({
      accountId: bank?.id,
      destinationAccountId: broker?.id,
      categoryId: store.state.categories.find((item) => item.name === 'Trade Republic')?.id,
    })
  })

  it('desde Apuntar, elegir «Inversión» también pide la cuenta que falta', async () => {
    openStorage()
    useUiStore().ui.activeSection = 'transactions'
    const wrapper = await openSheet()
    await wrapper.get('[data-entry-type="investment"]').trigger('click')

    expect(requirements(wrapper)).toEqual(['investment'])
    await wrapper.get('[data-entry-type="expense"]').trigger('click')
    expect(requirements(wrapper)).toEqual([])
    await wrapper.get('[data-entry-type="investment"]').trigger('click')

    await create(wrapper, 'Trade Republic')
    await buy(wrapper)

    const broker = useFinancialStateStore().state.accounts.find(
      (account) => account.kind === 'investment',
    )
    expect(transactions()[0]).toMatchObject({ symbol: 'VWCE', destinationAccountId: broker?.id })
  })

  it('sin categoría de inversión, la pide antes de mostrar la operación', async () => {
    openStorage()
    const store = useFinancialStateStore()
    store.commitState((draft) => {
      draft.accounts.push({ id: 'tr', kind: 'investment', name: 'TR', openingBalance: 0 })
      draft.categories = draft.categories.filter((category) => category.kind !== 'investment')
    })
    const wrapper = await openSheet()

    expect(requirements(wrapper)).toEqual(['category'])

    await create(wrapper)
    await buy(wrapper)

    const category = store.state.categories.find((item) => item.kind === 'investment')
    expect(category?.name).toBe('Inversión')
    expect(transactions()[0]).toMatchObject({ categoryId: category?.id })
  })

  it.each([
    ['sin «Crypto» guarda la categoría ofrecida', false, 'Fondos'],
    ['con «Crypto» la impone', true, 'Crypto'],
  ])('un broker Bitvavo %s', async (_case, withCrypto, expected) => {
    useFinancialStateStore().commitState((draft) => {
      draft.accounts = [
        { id: 'bitvavo', kind: 'cash', name: 'Bitvavo', openingBalance: 0 },
        { id: 'cripto', kind: 'investment', name: 'Cripto', openingBalance: 0 },
      ]
      if (withCrypto)
        draft.categories.push({ id: 'Crypto', kind: 'investment', name: 'Crypto', sortOrder: 1 })
    })
    const wrapper = await openSheet()
    await buy(wrapper)

    expect(transactions()[0]).toMatchObject({ categoryId: expected })
  })

  it('si la categoría desaparece con la hoja abierta, no guarda ni crea el instrumento', async () => {
    const store = useFinancialStateStore()
    store.commitState((draft) => {
      draft.accounts.push({ id: 'tr', kind: 'investment', name: 'TR', openingBalance: 0 })
    })
    const wrapper = await openSheet()
    store.commitState((draft) => {
      draft.categories = draft.categories.filter((category) => category.kind !== 'investment')
    })
    await buy(wrapper)

    expect(showToast).toHaveBeenCalledWith('Selecciona una categoría de inversión.')
    expect(transactions()).toHaveLength(0)
    expect(store.state.instruments).toHaveLength(0)
    expect((wrapper.get('[name="symbol"]').element as HTMLInputElement).value).toBe('VWCE')
  })
})

describe('NeonEntrySheet: editar un pendiente de inversión (#654)', () => {
  it('muestra el instrumento del catálogo y lo conserva al confirmar', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.accounts = [
        { id: 'corriente', kind: 'cash', name: 'Corriente', openingBalance: 0 },
        { id: 'broker', kind: 'investment', name: 'Broker', openingBalance: 0 },
      ]
      draft.categories = [
        ...draft.categories,
        { id: 'Cripto', kind: 'investment', name: 'Cripto', sortOrder: 1 },
      ]
      draft.instruments = [
        {
          id: 'i-eth',
          type: 'crypto',
          symbol: 'ETH',
          market: 'cripto',
          currency: 'EUR',
          provider: 'coingecko',
          active: true,
        },
      ]
      draft.pendingMovements = [
        {
          id: 'pm-inv',
          occurrenceKey: 'rule-inv:2026-02-01',
          ruleId: 'rule-inv',
          occurrenceDate: '2026-02-01',
          type: 'investment',
          accountId: 'corriente',
          destinationAccountId: 'broker',
          categoryId: 'Cripto',
          description: 'Compra ETH',
          amount: 200,
          instrumentId: 'i-eth',
          side: 'buy',
          units: 2,
          unitPrice: 100,
          fee: 0,
          status: 'pending',
          createdAt: '2026-02-01T00:00:00.000Z',
          updatedAt: '2026-02-01T00:00:00.000Z',
          transactionId: null,
        },
      ]
    })
    const wrapper = mount(NeonEntrySheet, {
      attachTo: document.body,
      global: { plugins: [pinia] },
    })
    wrappers.push(wrapper)
    useEntrySheet().openPendingEdit(useFinancialStateStore().state.pendingMovements[0])
    await nextTick()
    await nextTick()
    await nextTick()

    const instrument = wrapper.get('select[name="instrumentId"]').element as HTMLSelectElement
    expect(instrument.value).toBe('i-eth')
    await wrapper.get('[name="units"]').setValue('3')
    await wrapper.get('[name="unitPrice"]').setValue('120')
    await submit(wrapper)

    await vi.waitFor(() => expect(transactions()).toHaveLength(1))
    expect(transactions()[0]).toMatchObject({
      type: 'investment',
      instrumentId: 'i-eth',
      symbol: 'ETH',
      destinationAccountId: 'broker',
      units: 3,
      unitPrice: 120,
    })
    expect(useFinancialStateStore().state.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      instrumentId: 'i-eth',
    })
  })
})
