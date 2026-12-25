import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useEntrySheet } from '../../src/composables/useEntrySheet'
import NeonEntrySheet from '../../src/neon/entry/NeonEntrySheet.vue'
import NeonMovementDetail from '../../src/neon/sections/transactions/NeonMovementDetail.vue'
import { movementDetail } from '../../src/neon/sections/transactions/registry-view-model'
import type { Transaction } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useUiStore } from '../../src/stores/ui'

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
/** The rate requests, each waiting for its answer. */
let asked: { url: URL; answer(rate: number | null): void }[]

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-03-20T12:00:00') })
  asked = []
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media.includes('width >='),
    media,
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.stubGlobal('fetch', (request: string) => {
    const url = new URL(request, 'https://app.test')
    if (url.pathname !== '/api/market/operation-rate') throw new Error(`Sin red: ${url.pathname}`)
    return new Promise<Response>((resolve) =>
      asked.push({
        url,
        answer: (rate) =>
          resolve(
            rate === null
              ? Response.json({ error: 'Sin red' }, { status: 503 })
              : Response.json({ rate: { rate, date: '2026-03-20', stale: false } }),
          ),
      }),
    )
  })
  showToast.mockClear()
  pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().commitState((draft) => {
    draft.accounts = [
      { id: 'corriente', kind: 'cash', name: 'Corriente', openingBalance: 0 },
      { id: 'broker', kind: 'investment', name: 'Broker', openingBalance: 0 },
    ]
    draft.categories = [{ id: 'Fondos', kind: 'investment', name: 'Fondos', sortOrder: 0 }]
    draft.transactions = []
  })
  useUiStore().ui.activeSection = 'investment'
})

afterEach(() => {
  useEntrySheet().closeEntrySheet()
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Lets the request leave (it waits for the typing to stop) or its answer arrive. */
const settle = () => vi.advanceTimersByTimeAsync(1000)

const rateOf = (wrapper: Wrapper) =>
  wrapper.get<HTMLInputElement>('[name="exchangeRate"]').element.value

type Wrapper = Awaited<ReturnType<typeof openSheet>> | ReturnType<typeof openEditor>['wrapper']

async function openSheet() {
  const wrapper = mount(NeonEntrySheet, { attachTo: document.body, global: { plugins: [pinia] } })
  wrappers.push(wrapper)
  useEntrySheet().openEntrySheet()
  await settle()
  await wrapper.get('[name="symbol"]').setValue('VWCE')
  await wrapper.get('[name="units"]').setValue('10')
  await wrapper.get('[name="unitPrice"]').setValue('200')
  return wrapper
}

const total = (wrapper: Awaited<ReturnType<typeof openSheet>>) =>
  wrapper.get('[data-investment-total]').text()

describe('apuntar una operación en otra divisa (#694)', () => {
  it('propone el cambio de la fecha y la hora, enseña el total convertido y lo guarda', async () => {
    const wrapper = await openSheet()
    await wrapper.get('[name="currency"]').setValue('USD')
    expect(total(wrapper)).toBe('—')
    await settle()

    expect(Object.fromEntries(asked[0].url.searchParams)).toEqual({
      from: 'USD',
      to: 'EUR',
      day: '2026-03-20',
      at: new Date('2026-03-20T12:00').toISOString(),
    })
    asked[0].answer(0.93680001)
    await settle()

    expect(rateOf(wrapper)).toBe('0,9368')
    expect(total(wrapper)).toBe('1.873,60\u00a0€')
    expect(wrapper.get('[data-investment-breakdown]').text()).toBe(
      '10 × 200,00\u00a0US$ = 2.000,00\u00a0US$',
    )

    const dollars = wrapper
      .get('[aria-label="Guardar en"]')
      .findAll('button')
      .find((option) => option.text() === 'USD')
    await dollars!.trigger('click')
    await wrapper.get('form').trigger('submit')
    expect(useFinancialStateStore().transactions).toMatchObject([
      {
        amount: 1873.6,
        movementCurrency: 'EUR',
        exchange: { currency: 'USD', rate: 0.9368, shownIn: 'operation' },
      },
    ])
  })

  it('una apertura no cuenta la comisión escrita y una comisión en yenes no lleva decimales', async () => {
    const wrapper = await openSheet()
    await wrapper.get('[name="currency"]').setValue('JPY')
    await wrapper.get('[name="fee"]').setValue('100,5')
    await wrapper.get('[name="exchangeRate"]').setValue('0,006')
    const breakdown = () =>
      wrapper.get('[data-investment-breakdown]').text().replaceAll('\u00a0', ' ')
    expect(breakdown()).toBe('10 × 200 JPY + 101 JPY = 2.101 JPY')

    const opening = wrapper
      .get('[aria-label="Operación"]')
      .findAll('button')
      .find((option) => option.text() === 'Apertura')
    await opening!.trigger('click')
    expect(breakdown()).toBe('10 × 200 JPY = 2.000 JPY · 12,00 €')
  })

  it('«Guardar en» es una sola parada del tabulador y se cambia con las flechas', async () => {
    const wrapper = await openSheet()
    await wrapper.get('[name="currency"]').setValue('USD')
    const options = wrapper.get('[aria-label="Guardar en"]').findAll('button')
    const state = () =>
      options.map((option) => [option.attributes('aria-checked'), option.attributes('tabindex')])
    expect(state()).toEqual([
      ['true', '0'],
      ['false', '-1'],
    ])

    await options[0].trigger('keydown', { key: 'ArrowRight' })
    expect(state()).toEqual([
      ['false', '-1'],
      ['true', '0'],
    ])
    expect(document.activeElement).toBe(options[1].element)
  })

  it('un cambio que llega tarde no pisa el que se ha escrito', async () => {
    const wrapper = await openSheet()
    await wrapper.get('[name="currency"]').setValue('USD')
    await settle()
    await wrapper.get('[name="exchangeRate"]').setValue('0,95')
    asked[0].answer(0.9368)
    await settle()

    expect(rateOf(wrapper)).toBe('0,95')
    expect(total(wrapper)).toBe('1.900,00\u00a0€')
  })

  it('la respuesta de una divisa que ya no es la elegida se descarta', async () => {
    const wrapper = await openSheet()
    await wrapper.get('[name="currency"]').setValue('USD')
    await settle()
    await wrapper.get('[name="currency"]').setValue('GBP')
    await settle()
    asked[0].answer(0.9368)
    await settle()
    expect(rateOf(wrapper)).toBe('')

    asked[1].answer(1.15)
    await settle()
    expect(rateOf(wrapper)).toBe('1,15')
  })

  it('sin cambio lo pide y no guarda hasta tenerlo', async () => {
    const wrapper = await openSheet()
    await wrapper.get('[name="currency"]').setValue('USD')
    await settle()
    asked[0].answer(null)
    await settle()

    expect(wrapper.get('[data-operation-exchange] [role="status"]').text()).toBe(
      'No se ha encontrado el cambio.',
    )
    await wrapper.get('form').trigger('submit')
    expect(showToast).toHaveBeenLastCalledWith('Escribe el cambio de USD a EUR.')
    expect(useFinancialStateStore().transactions).toHaveLength(0)
    await settle()

    await wrapper.get('[name="exchangeRate"]').setValue('0,9368')
    await wrapper.get('form').trigger('submit')
    expect(useFinancialStateStore().transactions[0].amount).toBe(1873.6)
  })
})

const purchase: Transaction = {
  id: 'tx-usd',
  date: '2026-03-12',
  month: 3,
  time: '10:30',
  type: 'investment',
  accountId: 'corriente',
  destinationAccountId: 'broker',
  categoryId: 'Fondos',
  description: 'Compra 10 VWCE',
  amount: 1900,
  movementCurrency: 'EUR',
  side: 'buy',
  units: 10,
  unitPrice: 200,
  fee: 0,
  symbol: 'VWCE',
  declared: false,
  exchange: { currency: 'USD', rate: 0.95, shownIn: 'operation' },
}

function openEditor(movement: Transaction) {
  const store = useFinancialStateStore()
  store.commitState((draft) => {
    draft.transactions = [movement]
  })
  const wrapper = mount(NeonMovementDetail, {
    attachTo: document.body,
    global: { plugins: [pinia] },
    props: {
      open: true,
      movement: store.transactions[0],
      detail: movementDetail(store.transactions[0], store.transactions, {
        currency: 'EUR',
        categories: store.state.categories,
        accountName: () => 'Corriente',
        plannedFor: () => 0,
      }),
    },
  })
  wrappers.push(wrapper)
  const press = (name: string) =>
    wrapper
      .findAll('button')
      .find((button) => button.text() === name)!
      .trigger('click')
  return { wrapper, press }
}

describe('editar una operación en otra divisa (#694)', () => {
  it('un cambio corregido a mano sobrevive a editar otros campos', async () => {
    const { wrapper, press } = openEditor(purchase)
    await press('Editar')
    await settle()
    expect(rateOf(wrapper)).toBe('0,95')

    await wrapper.get('[name="units"]').setValue('20')
    await wrapper.get('[name="description"]').setValue('Compra revisada')
    await settle()
    await wrapper.get('form').trigger('submit')

    expect(asked).toEqual([])
    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      description: 'Compra revisada',
      amount: 3800,
      exchange: { currency: 'USD', rate: 0.95, shownIn: 'operation' },
    })
  })

  it.each([
    ['la hora', '[name="time"]', '16:00', { from: 'USD', day: '2026-03-12' }],
    ['la fecha', '[placeholder="DD/MM/AAAA"]', '13/03/2026', { from: 'USD', day: '2026-03-13' }],
    ['la moneda', '[name="currency"]', 'GBP', { from: 'GBP', day: '2026-03-12' }],
  ])('al cambiar %s se propone otro cambio', async (_field, selector, value, expected) => {
    const { wrapper, press } = openEditor(purchase)
    await press('Editar')
    const field = wrapper.get(selector)
    await field.setValue(value)
    await field.trigger('change')
    await settle()

    expect(asked).toHaveLength(1)
    expect(Object.fromEntries(asked[0].url.searchParams)).toMatchObject(expected)
    asked[0].answer(0.91)
    await settle()
    expect(rateOf(wrapper)).toBe('0,91')
  })

  it('una operación en divisa anterior, sin cambio, propone uno cada vez que se edita', async () => {
    const { wrapper, press } = openEditor({
      ...purchase,
      amount: 2000,
      movementCurrency: 'USD',
      exchange: undefined,
    })
    await press('Editar')
    await settle()
    await press('Descartar')
    await press('Editar')
    await settle()
    asked[1].answer(0.9368)
    await settle()
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      amount: 1873.6,
      movementCurrency: 'EUR',
      exchange: { currency: 'USD', rate: 0.9368, shownIn: 'base' },
    })
  })

  it('sin cambio, una operación anterior guarda lo demás y no se toca; al cambiarla, lo pide', async () => {
    const { wrapper, press } = openEditor({
      ...purchase,
      amount: 2000,
      movementCurrency: 'USD',
      exchange: undefined,
    })
    await press('Editar')
    await settle()
    asked[0].answer(null)
    await settle()
    await wrapper.get('[name="description"]').setValue('Compra revisada')
    await wrapper.get('form').trigger('submit')
    const kept = {
      description: 'Compra revisada',
      amount: 2000,
      movementCurrency: 'USD',
      units: 10,
    }
    expect(useFinancialStateStore().transactions[0]).toMatchObject(kept)
    await settle()

    await press('Editar')
    await wrapper.get('[name="units"]').setValue('20')
    await wrapper.get('form').trigger('submit')
    expect(showToast).toHaveBeenLastCalledWith('Escribe el cambio de USD a EUR.')
    expect(useFinancialStateStore().transactions[0]).toMatchObject(kept)
  })
})
