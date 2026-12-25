import { flushPromises } from '@vue/test-utils'
import { Effect } from 'effect'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('../../src/scripts/toast', () => ({ showToast }))
const publishMovementCreate = vi.hoisted(() => vi.fn())
vi.mock('../../src/lib/client/movement-commands', () => ({
  publishMovementCreate,
  publishMovementUpdate: vi.fn(),
  publishMovementRemove: vi.fn(),
  publishMovementsCreate: vi.fn(),
  publishMovementsUpdate: vi.fn(),
  publishMovementsRemove: vi.fn(),
  buildMovementSavePublication: vi.fn(),
}))

import { useEntrySheet } from '../../src/composables/useEntrySheet'
import { useEntryForm } from '../../src/neon/entry/use-entry-form'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import type { PendingMovement } from '../../src/scripts/types'

let pinia: Pinia
const hooks = {
  refuse: vi.fn(),
  validateDate: vi.fn(() => true),
  saveInvestment: vi.fn(() => Promise.resolve(true)),
  afterReset: vi.fn(),
  investmentOnly: vi.fn(() => false),
}

beforeEach(() => {
  vi.unstubAllGlobals()
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media.includes('width >='),
    media,
    addEventListener() {},
    removeEventListener() {},
  }))
  showToast.mockClear()
  publishMovementCreate.mockReset().mockReturnValue(Effect.succeed(true))
  hooks.refuse.mockClear()
  hooks.validateDate.mockClear()
  hooks.saveInvestment.mockClear()
  hooks.afterReset.mockClear()
  hooks.investmentOnly.mockReturnValue(false)
  pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().commitState((draft) => {
    draft.accounts = [
      { id: 'corriente', kind: 'cash', name: 'Corriente', openingBalance: 0 },
      { id: 'hucha', kind: 'cash', name: 'Hucha', openingBalance: 0 },
      { id: 'crypto', kind: 'investment', name: 'Crypto', openingBalance: 0 },
    ]
    draft.categories = [
      { id: 'Comida', kind: 'expense', name: 'Comida', sortOrder: 0 },
      { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
      { id: 'Fondo de emergencia', kind: 'saving', name: 'Fondo de emergencia', sortOrder: 0 },
      { id: 'Fondos', kind: 'investment', name: 'Fondos', sortOrder: 0 },
      { id: 'Crypto', kind: 'investment', name: 'Crypto', sortOrder: 1 },
    ]
    draft.transactions = []
    draft.pendingMovements = []
    draft.instruments = [
      {
        id: 'i-eth',
        type: 'crypto',
        symbol: 'ETH',
        market: '',
        currency: 'EUR',
        provider: 'coingecko',
        active: true,
      },
    ]
  })
})

afterEach(() => {
  useEntrySheet().closeEntrySheet()
  vi.unstubAllGlobals()
})

function pendingInvestment(): PendingMovement {
  return {
    id: 'pm-inv',
    occurrenceKey: 'rule-inv:2026-02-01',
    ruleId: 'rule-inv',
    occurrenceDate: '2026-02-01',
    type: 'investment',
    accountId: 'crypto',
    categoryId: 'Crypto',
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
  }
}

describe('useEntryForm adaptation', () => {
  it('leaving investment while editing moves the account to cash and keeps the operation total', async () => {
    const entry = useEntrySheet()
    const item = pendingInvestment()
    entry.openPendingEdit(item)
    const { form, fillFromPending } = useEntryForm(hooks)
    fillFromPending(item)
    await nextTick()
    await nextTick()
    expect(form.type).toBe('investment')
    expect(form.accountId).toBe('crypto')

    form.type = 'expense'
    await nextTick()

    expect(form.accountId).toBe('corriente')
    expect(form.amount).toBe('200')
  })

  it('filling from a pending does not let the watchers replace its own account, category or destination', async () => {
    const entry = useEntrySheet()
    const item: PendingMovement = {
      id: 'pm-sav',
      occurrenceKey: 'rule-sav:2026-02-01',
      ruleId: 'rule-sav',
      occurrenceDate: '2026-02-01',
      type: 'saving',
      accountId: 'corriente',
      // The pending's own destination, even one the options would exclude:
      // the fill must not let ensureDestination swap it on the way in.
      destinationAccountId: 'corriente',
      categoryId: 'Fondo de emergencia',
      description: 'Ahorro',
      amount: 80,
      status: 'pending',
      createdAt: '2026-02-01T00:00:00.000Z',
      updatedAt: '2026-02-01T00:00:00.000Z',
      transactionId: null,
    }
    entry.openPendingEdit(item)
    const { form, fillFromPending } = useEntryForm(hooks)
    fillFromPending(item)
    await nextTick()
    await nextTick()
    await nextTick()

    expect(form.type).toBe('saving')
    expect(form.accountId).toBe('corriente')
    expect(form.destinationAccountId).toBe('corriente')
    expect(form.categoryId).toBe('Fondo de emergencia')
  })
})

describe('useEntryForm amounts of a pending movement', () => {
  it('shows an amount with three decimals as money, so its dot is not read as thousands', async () => {
    const item = { ...pendingInvestment(), amount: 1.234, fee: 1.234 }
    useEntrySheet().openPendingEdit(item)
    const { form, fillFromPending } = useEntryForm(hooks)
    fillFromPending(item)
    await nextTick()

    expect(form.amount).toBe('1,23')
    expect(form.fee).toBe('1,23')
  })

  it('reads the fee as money and leaves units and price as decimals', async () => {
    const item = pendingInvestment()
    useEntrySheet().openPendingEdit(item)
    const { form, fillFromPending, investmentTotal } = useEntryForm(hooks)
    fillFromPending(item)
    await nextTick()
    form.units = '1.250'
    form.unitPrice = '1.200'
    form.fee = '1.250'

    expect(investmentTotal.value).toBe(1251.5)
  })
})

describe('useEntryForm save dispatch', () => {
  it('a new movement settles the calculator, saves and closes', async () => {
    useEntrySheet().openEntrySheet()
    const { form, save } = useEntryForm(hooks)
    form.type = 'expense'
    form.amount = '12,5'
    form.accountId = 'corriente'
    form.categoryId = 'Comida'
    form.date = '2026-09-12'

    await save()

    expect(useFinancialStateStore().transactions).toHaveLength(1)
    expect(useFinancialStateStore().transactions[0]).toMatchObject({ amount: 12.5 })
    expect(useEntrySheet().open.value).toBe(false)
  })

  it('add-another resets through the hook and stays open', async () => {
    useEntrySheet().openEntrySheet()
    const { form, save } = useEntryForm(hooks)
    form.amount = '10'
    form.accountId = 'corriente'
    form.categoryId = 'Comida'
    form.date = '2026-09-12'

    await save(true)

    expect(hooks.afterReset).toHaveBeenCalled()
    expect(useEntrySheet().open.value).toBe(true)
    expect(useFinancialStateStore().transactions).toHaveLength(1)
  })

  /** The next save waits for the answer of the queue. */
  function holdSave(): (saved: boolean) => Promise<void> {
    let answer: (saved: boolean) => void = () => {}
    const queued = new Promise<boolean>((resolve) => (answer = resolve))
    publishMovementCreate.mockReturnValueOnce(Effect.promise(() => queued))
    return async (saved) => {
      answer(saved)
      await flushPromises()
    }
  }

  function typeDinner() {
    useEntrySheet().openEntrySheet()
    const entry = useEntryForm(hooks)
    Object.assign(entry.form, { amount: '10', accountId: 'corriente', description: 'Cena' })
    return entry
  }

  it('«Guardar y añadir otro» vacía al pulsar y, si no se guarda, devuelve lo escrito', async () => {
    const { form, save } = typeDinner()
    form.type = 'saving'
    form.categoryId = 'Fondo de emergencia'
    form.destinationAccountId = 'hucha'
    const answer = holdSave()

    void save(true)
    expect(form).toMatchObject({ type: 'expense', amount: '', description: '' })
    await answer(false)

    expect(form).toMatchObject({
      type: 'saving',
      amount: '10',
      description: 'Cena',
      categoryId: 'Fondo de emergencia',
      destinationAccountId: 'hucha',
    })
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'No se pudo guardar el movimiento. Inténtalo de nuevo.',
    )
  })

  it('lo que no se guarda no pisa lo que ya se está escribiendo', async () => {
    const { form, save } = typeDinner()
    const answer = holdSave()

    void save(true)
    form.amount = '25'
    await answer(false)

    expect(form).toMatchObject({ amount: '25', description: '' })
  })

  it.each([
    ['«Guardar y añadir otro»', true, false],
    ['«Guardar»', false, true],
  ])(
    '%s que termina con la hoja abierta otra vez no toca la nueva, que se guarda aparte',
    async (_button, addAnother, saved) => {
      const { form, resetForNew, save } = typeDinner()
      const answer = holdSave()
      void save(addAnother)
      useEntrySheet().closeEntrySheet()
      useEntrySheet().openEntrySheet()
      resetForNew()
      form.amount = '25'

      const answerSecond = holdSave()
      void save()
      form.amount = ''
      await answer(saved)
      expect(form.amount).toBe('')
      expect(useEntrySheet().open.value).toBe(true)

      await answerSecond(true)
      expect(useEntrySheet().open.value).toBe(false)
      const amounts = useFinancialStateStore().transactions.map(({ amount }) => amount)
      expect(amounts.toSorted((a, b) => a - b)).toEqual([10, 25])
    },
  )

  it.each([true, false])(
    'dos pulsaciones seguidas apuntan un solo movimiento (añadir otro: %s)',
    async (addAnother) => {
      const { save } = typeDinner()

      await Promise.all([save(addAnother), save(addAnother)])

      expect(useFinancialStateStore().transactions).toHaveLength(1)
      expect(hooks.refuse).not.toHaveBeenCalled()
      expect(showToast).toHaveBeenCalledExactlyOnceWith('Movimiento guardado.')
    },
  )

  it('the investment branch delegates to the registered saver and closes on success', async () => {
    hooks.investmentOnly.mockReturnValue(true)
    useEntrySheet().openEntrySheet()
    const { save } = useEntryForm(hooks)

    await save()

    expect(hooks.saveInvestment).toHaveBeenCalled()
    expect(useEntrySheet().open.value).toBe(false)
  })

  it('an invalid pending confirmation warns and stays open instead of closing silently', async () => {
    const item: PendingMovement = {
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
    }
    useFinancialStateStore().commitState((draft) => {
      draft.pendingMovements = [item]
    })
    useEntrySheet().openPendingEdit(item)
    const { form, fillFromPending, save } = useEntryForm(hooks)
    fillFromPending(item)
    await nextTick()
    await nextTick()
    form.amount = ''

    await save()
    await nextTick()

    expect(hooks.refuse).toHaveBeenCalledWith('amount', 'El importe debe ser mayor que 0.')
    expect(useEntrySheet().open.value).toBe(true)
    expect(useFinancialStateStore().transactions).toHaveLength(0)
  })
})

describe('useEntryForm con el alta abierta al cambiar de día', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('conserva la fecha elegida y deja de llamarla «Hoy»', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 31, 23) })
    const entry = useEntryForm(hooks)
    entry.resetForNew()
    expect(entry.dateLine.value).toBe('Hoy, 31 de diciembre')

    vi.setSystemTime(new Date(2027, 0, 1, 0, 5))
    window.dispatchEvent(new Event('focus'))
    await nextTick()

    expect(entry.form.date).toBe('2026-12-31')
    expect(entry.dateLine.value).toBe('Jueves, 31 de diciembre')
    expect(entry.dateSummary.value).not.toContain('Hoy')
  })
})
