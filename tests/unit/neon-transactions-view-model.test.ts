import { describe, expect, it } from 'vitest'

import type { MonthGroup } from '../../src/domain/transactions/registry'
import type { Month } from '../../src/lib/month'
import {
  buildLedgerMonths,
  bulkCategoryType,
  bulkTypeLosses,
  categoryBreakdown,
  dayLabel,
  extraMatcher,
  filterSummary,
  firstRows,
  moreFiltersLabel,
  movementDetail,
  movementProvenanceView,
  narrowMonthGroups,
  NO_EXTRA_FILTERS,
  moreRowsLabel,
  olderMonthsLabel,
  selectionSummary,
  shownIds,
  toggleTypeChip,
  monthCells,
} from '../../src/neon/sections/transactions/registry-view-model'
import {
  subscriptionFields,
  subscriptionRows,
  subscriptionsSummary,
} from '../../src/neon/sections/transactions/subscriptions-view-model'
import type {
  Category,
  PendingMovement,
  Subscription,
  Transaction,
  TransactionType,
} from '../../src/scripts/types'

function tx(
  id: string,
  date: string,
  type: TransactionType,
  amount: number,
  overrides: Partial<Transaction> = {},
): Transaction {
  return {
    id,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type,
    accountId: 'nomina',
    categoryId: 'Súper',
    description: id,
    amount,
    ...overrides,
  }
}

function group(month: Month, rows: Transaction[], net: number): MonthGroup {
  return { month, rows, count: rows.length, net }
}

const ACCOUNTS: Record<string, string> = { nomina: 'Cuenta nómina', tarjeta: 'Tarjeta' }
const accountName = (id: string) => ACCOUNTS[id] ?? id
const CATEGORIES = [
  { id: 'Ocio', kind: 'expense' as const, name: 'Ocio', sortOrder: 2 },
  { id: 'Súper', kind: 'expense' as const, name: 'Súper', sortOrder: 0 },
  { id: 'Casa', kind: 'expense' as const, name: 'Casa', sortOrder: 1 },
  { id: 'Nómina', kind: 'income' as const, name: 'Nómina', sortOrder: 0 },
  { id: 'Inversión', kind: 'investment' as const, name: 'Inversión', sortOrder: 0 },
]
const LEDGER = {
  year: 2026,
  today: '2026-10-09',
  currency: 'EUR',
  categories: CATEGORIES,
  accountName,
}

describe('extra filters', () => {
  it('reads «1.000» in the range as a thousand', () => {
    const matches = extraMatcher({ ...NO_EXTRA_FILTERS, min: '1.000' })
    expect(matches(tx('a', '2026-10-01', 'expense', 1000))).toBe(true)
    expect(matches(tx('b', '2026-10-01', 'expense', 999))).toBe(false)
  })

  it('keeps the exact day and the amount range, inclusive, by the absolute amount', () => {
    const matches = extraMatcher({ date: '', min: '10', max: '64,32' })
    expect(matches(tx('a', '2026-10-01', 'expense', 64.32))).toBe(true)
    expect(matches(tx('b', '2026-10-01', 'expense', 9.99))).toBe(false)
    expect(matches(tx('c', '2026-10-01', 'investment', -70))).toBe(false)
    expect(
      extraMatcher({ ...NO_EXTRA_FILTERS, date: '2026-10-02' })(
        tx('d', '2026-10-01', 'expense', 1),
      ),
    ).toBe(false)
  })

  it('recounts the net of a month it narrows and drops the months left empty', () => {
    const october = group(
      10,
      [tx('nomina', '2026-10-03', 'income', 3420), tx('cena', '2026-10-07', 'expense', 48.6)],
      3371.4,
    )
    const september = group(9, [tx('renfe', '2026-09-05', 'expense', 22.8)], -22.8)

    const narrowed = narrowMonthGroups([october, september], { date: '', min: '40', max: '' })

    expect(narrowed).toEqual([{ ...october, rows: october.rows, count: 2, net: 3371.4 }])
    expect(narrowMonthGroups([october], { date: '', min: '', max: '100' })[0]).toMatchObject({
      count: 1,
      net: -48.6,
    })
  })

  it('counts the active filters of «Más filtros»', () => {
    expect(moreFiltersLabel([], NO_EXTRA_FILTERS)).toBe('Más filtros')
    expect(moreFiltersLabel(['tarjeta'], { date: '2026-10-01', min: ' ', max: '5' })).toBe(
      'Más filtros · 3',
    )
  })
})

describe('type chips', () => {
  it('pick one type and go back to every type when the chosen one is pressed again', () => {
    expect(toggleTypeChip([], 'income')).toEqual(['income'])
    expect(toggleTypeChip(['income'], 'expense')).toEqual(['expense'])
    expect(toggleTypeChip(['income'], 'income')).toEqual([])
    expect(toggleTypeChip(['income', 'expense'], 'income')).toEqual(['income'])
  })
})

describe('ledger', () => {
  it('names today and yesterday, and any other day by its date', () => {
    expect(dayLabel('2026-10-09', '2026-10-09')).toBe('Hoy')
    expect(dayLabel('2026-10-08', '2026-10-09')).toBe('Ayer')
    expect(dayLabel('2026-09-30', '2026-10-01')).toBe('Ayer')
    expect(dayLabel('2026-10-05', '2026-10-09')).toBe('5 oct')
  })

  it('splits a month by day in its order, with the net of the days with several movements and the month net', () => {
    const rows = [
      tx('Mercadona', '2026-10-09', 'expense', 64.32),
      tx('MSCI', '2026-10-08', 'investment', 300, { categoryId: 'Inversión' }),
      tx('Nómina', '2026-10-08', 'income', 3420, { categoryId: 'Nómina' }),
      tx('Hucha', '2026-10-08', 'saving', 50, { destinationAccountId: 'tarjeta' }),
    ]
    const [month] = buildLedgerMonths([group(10, rows, 3055.68)], LEDGER)

    expect(month.title).toBe('Octubre 2026')
    expect(month.net).toBe('+3.055,68 €')
    expect(month.days.map((day) => [day.label, day.net, day.rows.length])).toEqual([
      ['Hoy', '', 1],
      ['Ayer', '+3.120,00 €', 3],
    ])
    expect(month.days[1].rows.map((row) => [row.amount, row.tone])).toEqual([
      ['−300,00 €', 'lilac'],
      ['+3.420,00 €', 'gain'],
      ['50,00 €', 'text'],
    ])
    expect(month.days[1].rows[2].meta).toBe('Cuenta nómina → Tarjeta')
    expect(month.days[0].rows[0].label).toBe('Mercadona, hoy, −64,32 €')
  })

  it('says no net on a day with a single saving, which moves nothing', () => {
    const saving = tx('Hucha', '2026-10-08', 'saving', 50, { destinationAccountId: 'tarjeta' })
    const [month] = buildLedgerMonths([group(10, [saving], 0)], LEDGER)

    expect(month.days[0].net).toBe('')
  })

  it('cuts a long ledger by rows and keeps the nets of the whole', () => {
    const october = group(
      10,
      [
        tx('a', '2026-10-09', 'expense', 1),
        tx('b', '2026-10-08', 'expense', 2),
        tx('c', '2026-10-08', 'expense', 3),
      ],
      -6,
    )
    const september = group(9, [tx('d', '2026-09-01', 'expense', 4)], -4)
    const months = buildLedgerMonths([october, september], LEDGER)

    const [month, ...rest] = firstRows(months, 2)

    expect(rest).toEqual([])
    expect(month.net).toBe('−6,00 €')
    expect(month.days.map((day) => [day.net, day.rows.map((row) => row.id)])).toEqual([
      ['', ['a']],
      ['−5,00 €', ['b']],
    ])
    expect(firstRows(months, 4)).toEqual(months)
  })

  it('says how many movements are left behind «Ver más», and nothing when none', () => {
    expect(moreRowsLabel(130, 100)).toBe('Ver más · quedan 30 movimientos')
    expect(moreRowsLabel(101, 100)).toBe('Ver más · queda 1 movimiento')
    expect(moreRowsLabel(100, 100)).toBe('')
  })

  it('names the first folded month and how many movements the button unfolds', () => {
    expect(olderMonthsLabel([])).toBe('')
    expect(
      olderMonthsLabel([
        group(9, [tx('a', '2026-09-01', 'expense', 1)], -1),
        group(8, [tx('b', '2026-08-01', 'expense', 1), tx('c', '2026-08-02', 'expense', 1)], -2),
      ]),
    ).toBe('Ver septiembre y anteriores · 3 movimientos')
  })
})

describe('filter summary', () => {
  const rows = [
    tx('nomina', '2026-10-03', 'income', 3420),
    tx('alquiler', '2026-10-01', 'expense', 650, { categoryId: 'Casa' }),
    tx('vwce', '2026-10-06', 'investment', 300),
  ]

  it('is the net of every type when no type is chosen', () => {
    expect(filterSummary(rows, [])).toEqual({
      label: 'Neto del filtro',
      total: '+2.470,00 €',
      count: '3 movimientos',
    })
  })

  it('is the plain total of the chosen type', () => {
    expect(filterSummary(rows.slice(1, 2), ['expense'])).toEqual({
      label: 'Total filtrado',
      total: '650,00 €',
      count: '1 movimiento · gastos',
    })
  })

  it('takes the sales away from the purchases, and nothing away from other types', () => {
    const bought = tx('compra', '2026-10-06', 'investment', 1000)
    const sold = tx('venta', '2026-10-08', 'investment', -500)
    const total = (movements: Transaction[], type: string) => filterSummary(movements, [type]).total

    expect(total([bought, sold], 'investment')).toBe('500,00 €')
    expect(total([sold], 'investment')).toBe('−500,00 €')
    expect(
      total(
        [tx('gasto', '2026-10-06', 'expense', 100), tx('g2', '2026-10-07', 'expense', -30)],
        'expense',
      ),
    ).toBe('130,00 €')
  })
})

describe('category breakdown', () => {
  const rows = [
    tx('a', '2026-10-01', 'expense', 650, { categoryId: 'Casa' }),
    tx('b', '2026-10-02', 'expense', 150, { categoryId: 'Súper' }),
    tx('c', '2026-10-03', 'expense', 200, { categoryId: 'Súper' }),
    tx('d', '2026-10-03', 'income', 3420, { categoryId: 'Nómina' }),
  ]

  it('splits expenses by default, largest first, with each share', () => {
    expect(categoryBreakdown(rows, [], 'EUR', CATEGORIES)).toEqual({
      title: 'Gastos por categoría',
      rows: [
        {
          categoryId: 'Casa',
          name: 'Casa',
          count: '1 movimiento',
          amount: '650,00 €',
          share: '65,0 %',
          width: 65,
        },
        {
          categoryId: 'Súper',
          name: 'Súper',
          count: '2 movimientos',
          amount: '350,00 €',
          share: '35,0 %',
          width: 35,
        },
      ],
    })
  })

  it('narrows to the category picked in the split', () => {
    const matches = extraMatcher({ ...NO_EXTRA_FILTERS, categoryId: 'Súper' })
    expect(rows.filter(matches).map((row) => row.id)).toEqual(['b', 'c'])
  })

  it('splits the chosen type', () => {
    expect(categoryBreakdown(rows, ['income'], 'EUR', CATEGORIES)).toMatchObject({
      title: 'Ingresos por categoría',
      rows: [{ name: 'Nómina', share: '100,0 %' }],
    })
  })

  it('leaves a category that sold more than it bought out of the strip, with its net', () => {
    const trades = [
      tx('a', '2026-10-01', 'investment', 600, { categoryId: 'Casa' }),
      tx('b', '2026-10-02', 'investment', 200, { categoryId: 'Súper' }),
      tx('c', '2026-10-03', 'investment', 100, { categoryId: 'Nómina' }),
      tx('d', '2026-10-04', 'investment', -500, { categoryId: 'Nómina' }),
    ]

    expect(categoryBreakdown(trades, ['investment'], 'EUR', CATEGORIES).rows).toMatchObject([
      { name: 'Casa', amount: '600,00 €', share: '75,0 %', width: 75 },
      { name: 'Súper', amount: '200,00 €', share: '25,0 %', width: 25 },
      { name: 'Nómina', amount: '−400,00 €', count: '2 movimientos', share: '', width: null },
    ])
  })
})

describe('movement detail', () => {
  const context = { currency: 'EUR', categories: CATEGORIES, accountName, plannedFor: () => 400 }

  it('shows the budget its category used that month and the latest movements alike', () => {
    const movement = tx('m3', '2026-10-09', 'expense', 64.32, { description: 'Mercadona' })
    const all = [
      movement,
      tx('m2', '2026-10-02', 'expense', 89.15, { description: 'Mercadona' }),
      tx('m1', '2026-09-28', 'expense', 97.4, { description: 'Mercadona' }),
      tx('lidl', '2026-10-04', 'expense', 300, { description: 'Lidl' }),
      tx('other-year', '2025-10-04', 'expense', 999, { description: 'Lidl' }),
    ]

    const detail = movementDetail(movement, all, context)

    expect(detail).toMatchObject({
      title: 'Mercadona',
      kicker: 'Gasto',
      amount: '−64,32 €',
      budget: {
        title: 'Súper · octubre',
        spent: '453,47 €',
        planned: '400,00 €',
        width: 100,
        over: true,
      },
      sameTitle: 'Más de Mercadona',
      same: [
        { label: '2 de octubre de 2026', value: '−89,15 €' },
        { label: '28 de septiembre de 2026', value: '−97,40 €' },
      ],
    })
    expect(detail.fields.map((field) => field.label)).toEqual(['Fecha', 'Cuenta', 'Categoría'])
  })

  it.each([
    ['base', '−1.873,60 €', { label: 'Importe en USD', value: '−2.000,00 US$' }],
    ['operation', '−2.000,00 US$', { label: 'Importe en EUR', value: '−1.873,60 €' }],
  ] as const)(
    'a purchase in dollars saved in «%s» leads with one amount and lists the other (#694)',
    (shownIn, main, other) => {
      const purchase = tx('usd', '2026-10-09', 'investment', 1873.6, {
        side: 'buy',
        units: 10,
        unitPrice: 200,
        fee: 0,
        movementCurrency: 'EUR',
        exchange: { currency: 'USD', rate: 0.9368, shownIn },
      })

      const detail = movementDetail(purchase, [purchase], context)

      expect(detail.amount).toBe(main)
      expect(detail.fields).toEqual(
        expect.arrayContaining([
          { label: 'Precio', value: '200,00 US$' },
          { label: 'Cambio', value: '1 USD = 0,9368 EUR' },
          other,
        ]),
      )
      const [month] = buildLedgerMonths([group(10, [purchase], -1873.6)], LEDGER)
      expect(month.net).toBe('−1.873,60 €')
      expect(month.days[0]).toMatchObject({
        net: shownIn === 'operation' ? '−1.873,60 €' : '',
        rows: [{ amount: main }],
      })
    },
  )

  it('compares a December expense that counts in January with next year’s January', () => {
    const movement = tx('dec', '2026-12-28', 'expense', 40, { month: 1 })
    const all = [
      movement,
      tx('next', '2027-01-10', 'expense', 60),
      tx('wrong-year', '2026-01-10', 'expense', 900),
    ]
    const plannedFor = (_: Transaction, year: number) => (year === 2027 ? 200 : 50)

    expect(movementDetail(movement, all, { ...context, plannedFor }).budget).toMatchObject({
      title: 'Súper · enero',
      spent: '100,00 €',
      planned: '200,00 €',
    })
  })

  it('names both accounts of a saving and the month it counts in when it is not its date’s', () => {
    const saving = tx('s', '2026-09-28', 'saving', 100, {
      month: 10,
      destinationAccountId: 'tarjeta',
      description: '',
    })

    const detail = movementDetail(saving, [saving], context)

    expect(detail.title).toBe('Súper')
    expect(detail.budget).toBeNull()
    expect(detail.same).toEqual([])
    expect(detail.fields).toEqual([
      { label: 'Fecha', value: '28 de septiembre de 2026' },
      { label: 'Cuenta origen', value: 'Cuenta nómina' },
      { label: 'Cuenta destino', value: 'Tarjeta' },
      { label: 'Categoría', value: 'Súper' },
      { label: 'Cuenta en el mes', value: 'Octubre' },
    ])
  })
})

describe('selection', () => {
  const rows = [
    tx('cena', '2026-10-09', 'expense', 48.6),
    tx('nomina', '2026-10-08', 'income', 3420, { categoryId: 'Nómina' }),
  ]

  it('selects every row the ledger shows, in its order', () => {
    const months = buildLedgerMonths([group(10, rows, 3371.4)], LEDGER)
    expect(shownIds(months)).toEqual(['cena', 'nomina'])
  })

  it('counts the selection and signs its sum', () => {
    expect(selectionSummary(rows, 'EUR')).toEqual({
      count: '2 seleccionados',
      sum: '+3.371,40\u00a0€',
    })
    expect(selectionSummary(rows.slice(0, 1), 'EUR').count).toBe('1 seleccionado')
  })

  it('offers the categories of the new type, or of the type every row shares', () => {
    expect(bulkCategoryType(rows, '')).toBeNull()
    expect(bulkCategoryType(rows, 'investment')).toBe('investment')
    expect(bulkCategoryType(rows.slice(0, 1), '')).toBe('expense')
  })

  it('says what the movements lose with the new type, leaving out the imported ones', () => {
    const categories: Category[] = [
      { id: 'Súper', kind: 'expense', name: 'Súper', sortOrder: 0 },
      { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
    ]
    const provenance = { provider: 'bitvavo' } as Transaction['provenance']
    const selected = [
      ...rows,
      tx('nómina con categoría de gasto', '2026-10-08', 'income', 900, { categoryId: 'Súper' }),
      tx('compra', '2026-10-07', 'investment', 100, { categoryId: null }),
      tx('hucha', '2026-10-06', 'saving', 50, { categoryId: null }),
      tx('importada', '2026-10-05', 'investment', 10, { provenance }),
    ]
    const losses = (type: TransactionType | '', categoryId = '') =>
      bulkTypeLosses(selected, type, categoryId, categories)

    expect(losses('income')).toBe(
      'Se perderán 2 categorías, 1 operación de inversión y 1 cuenta de destino.',
    )
    expect(losses('income', 'Nómina')).toBe(
      'Se perderán 1 operación de inversión y 1 cuenta de destino.',
    )
    expect(losses('')).toBe('')
  })
})

describe('plan against execution', () => {
  const plan = {
    id: 'occ',
    occurrenceKey: 'rule:2026-10-09',
    ruleId: 'rule',
    occurrenceDate: '2026-10-09',
    type: 'investment',
    accountId: 'nomina',
    destinationAccountId: 'fondos',
    categoryId: null,
    description: 'BTC',
    amount: 100,
    instrumentId: 'btc',
    side: 'buy',
    units: 2,
    unitPrice: 50,
    fee: 0,
    status: 'confirmed',
    transactionId: 'buy',
    createdAt: '',
    updatedAt: '',
  } as const satisfies PendingMovement
  const compare = (planned: Partial<PendingMovement>, executed: Partial<Transaction> = {}) =>
    movementProvenanceView(
      tx('buy', '2026-10-09', 'investment', 100, {
        accountId: 'nomina',
        destinationAccountId: 'fondos',
        instrumentId: 'btc',
        symbol: 'BTC',
        side: 'buy',
        units: 2,
        unitPrice: 50,
        fee: 0,
        provenance: { provider: 'bitvavo', recurring: true },
        ...executed,
      }),
      {
        currency: 'EUR',
        occurrences: [{ ...plan, ...planned }],
        rules: [],
        instruments: [
          { id: 'btc', symbol: 'BTC' },
          { id: 'eth', symbol: 'ETH' },
        ],
        accountName: (id) => id,
      },
    )!
  const labels = (view: ReturnType<typeof compare>) => view.comparison.map((row) => row.label)

  it('does not deviate when all matches, nor for a plan without a fee that had none', () => {
    expect(compare({}).deviates).toBe(false)
    expect(compare({ fee: undefined }).deviates).toBe(false)
    expect(labels(compare({}))).toEqual(['Fecha', 'Importe', 'Títulos', 'Precio', 'Comisión'])
  })

  it.each([
    ['a fee', { fee: undefined }, { fee: 1 }],
    ['units', { units: undefined }, {}],
    ['a price', { unitPrice: undefined }, {}],
    [
      'another currency',
      { unitPrice: undefined, fee: undefined },
      { unitPrice: 0, exchange: { currency: 'USD', rate: 0.9, shownIn: 'base' } },
    ],
  ] as Array<[string, Partial<PendingMovement>, Partial<Transaction>]>)(
    'deviates with %s the plan did not have',
    (_, planned, executed) => {
      expect(compare(planned, executed).deviates).toBe(true)
    },
  )

  it('names the account and the operation only when they differ', () => {
    const view = compare({ accountId: 'tarjeta', side: 'sell', instrumentId: 'eth' })
    expect(view.deviates).toBe(true)
    expect(view.comparison.slice(0, 2)).toEqual([
      { label: 'Cuenta', planned: 'tarjeta → fondos', executed: 'nomina → fondos' },
      { label: 'Operación', planned: 'Venta ETH', executed: 'Compra BTC' },
    ])
  })
})

describe('subscriptions', () => {
  function subscription(overrides: Partial<Subscription>): Subscription {
    return {
      id: overrides.name ?? 'sub',
      name: 'Netflix',
      amount: 13.99,
      accountId: 'tarjeta',
      categoryId: 'Ocio',
      frequency: 'monthly',
      startDate: '2026-01-01',
      nextChargeDate: '2026-11-01',
      active: true,
      ...overrides,
    }
  }

  const list = [
    subscription({ name: 'Revista', amount: 4.5, active: false }),
    subscription({ name: 'Netflix' }),
    subscription({
      name: 'Seguro',
      amount: 120,
      frequency: 'yearly',
      nextChargeDate: '2027-03-01',
    }),
  ]

  it('lists the active ones by their next charge, then the paused ones', () => {
    const rows = subscriptionRows(
      list.with(1, subscription({ name: 'Netflix', nextChargeDate: '2027-04-01' })),
      accountName,
      '2026-10-09',
      'EUR',
      CATEGORIES,
    )
    expect(rows.map((row) => [row.name, row.monthly, row.next, row.when])).toEqual([
      ['Seguro', '10,00 €', '1 mar', 'en 5 meses'],
      ['Netflix', '13,99 €', '1 abr', 'en 6 meses'],
      ['Revista', '4,50 €', '—', ''],
    ])
    expect(rows[1].periodicCharge).toBe('')
    expect(rows[0]).toMatchObject({
      meta: 'Ocio · Tarjeta',
      frequency: 'Anual',
      amount: '120,00 €',
      periodicCharge: '120,00 € al año',
    })
  })

  it('follows a stored next charge that fell behind to the next one', () => {
    const [row] = subscriptionRows(
      [subscription({ frequency: 'yearly', nextChargeDate: '2025-03-01' })],
      accountName,
      '2026-10-09',
    )
    expect(row.next).toBe('1 mar')
  })

  it('sums the commitment and what each of the next 12 months charges', () => {
    const summary = subscriptionsSummary(list, '2026-10-09')
    expect(summary).toMatchObject({
      monthly: '23,99 €',
      annual: '287,88 €',
      line: '287,88 € al año · 2 activas',
      paused: 'Dejas de pagar 54,00 € al año',
    })
    expect(summary.months.map((month) => [month.label, month.amount, month.peak])).toEqual([
      ['oct', '0,00 €', false],
      ['nov', '13,99 €', false],
      ['dic', '13,99 €', false],
      ['ene', '13,99 €', false],
      ['feb', '13,99 €', false],
      ['mar', '133,99 €', true],
      ['abr', '13,99 €', false],
      ['may', '13,99 €', false],
      ['jun', '13,99 €', false],
      ['jul', '13,99 €', false],
      ['ago', '13,99 €', false],
      ['sep', '13,99 €', false],
    ])
    expect(summary.months[0].title).toBe('Resto de octubre de 2026: 0,00 €')
    expect(summary.months[5].title).toBe('Marzo de 2027: 133,99 €')
    expect(subscriptionsSummary(list, '2026-10-01').months[0].title).toBe('Octubre de 2026: 0,00 €')
  })

  it('leaves the 12 months out when every whole month costs the same', () => {
    expect(subscriptionsSummary([subscription({})], '2026-10-09').months).toEqual([])
  })

  it('keeps the 12 months when only what is left of this one costs more', () => {
    const list = [
      subscription({ nextChargeDate: '2026-10-20' }),
      subscription({
        name: 'Dominio',
        amount: 30,
        frequency: 'yearly',
        nextChargeDate: '2026-10-15',
      }),
    ]
    const { months } = subscriptionsSummary(list, '2026-10-09')
    expect(months.slice(0, 2).map((month) => month.amount)).toEqual(['43,99 €', '13,99 €'])
  })

  it('names in the detail the next two charges still to come, the second within a year', () => {
    const nextOf = (overrides: Partial<Subscription>) =>
      subscriptionFields(subscription(overrides), accountName, '2026-10-09').at(-1)?.value

    expect(nextOf({})).toBe('1 nov · después, 1 dic')
    expect(nextOf({ startDate: '2026-08-15', nextChargeDate: '2026-08-15' })).toBe(
      '15 oct · después, 15 nov',
    )
    expect(nextOf({ frequency: 'yearly' })).toBe('1 nov')
  })
})

describe('monthCells', () => {
  it('lets a month still to come be picked only when it has movements', () => {
    const trip = {
      id: 'viaje',
      date: '2027-02-10',
      month: 2,
      type: 'expense',
      accountId: 'banco',
      categoryId: null,
      description: 'Viaje',
      amount: 50,
    } satisfies Transaction
    const cells = monthCells(
      [{ month: 2, count: 1, net: -50, rows: [trip] }],
      2027,
      '2026-12-24',
      [],
    )

    expect(cells.filter((cell) => !cell.future).map((cell) => cell.month)).toEqual([2])
  })

  it('gives the net of purchases and sales when only investment shows', () => {
    const trades = [
      tx('compra', '2026-02-10', 'investment', 100),
      tx('venta', '2026-02-11', 'investment', -250),
    ]
    const cells = monthCells([{ month: 2, count: 2, net: 150, rows: trades }], 2026, '2026-12-24', [
      'investment',
    ])

    expect(cells[1].total).toBe('−150,00 €')
  })
})
