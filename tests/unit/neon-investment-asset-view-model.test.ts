import { describe, expect, it } from 'vitest'

import { groupByYear } from '../../src/neon/sections/investment/movements'

import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import type { Month } from '../../src/lib/month'
import { assetDetail } from '../../src/neon/sections/investment/asset-view-model'
import { makeState } from '../helpers/state'
import type { State, Transaction } from '../../src/scripts/types'

function operation(
  id: string,
  category: string,
  date: string,
  side: 'buy' | 'sell',
  units: number,
  unitPrice: number,
  { fee = 0, declared = true }: { fee?: number; declared?: boolean } = {},
): Transaction {
  const gross = units * unitPrice
  return {
    id,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type: 'investment',
    accountId: 'broker',
    destinationAccountId: category.toLowerCase(),
    categoryId: category,
    description: `${side === 'buy' ? 'Compra' : 'Venta'} ${units} VWCE`,
    amount: side === 'buy' ? gross + fee : gross - fee,
    side,
    units,
    unitPrice,
    symbol: 'VWCE',
    instrumentId: 'i-vwce',
    fee,
    declared,
  }
}

/**
 * Fondos (VWCE): 10 titles at 100 € in January (1,50 € fee) and 10 at 120 € in
 * February, 5 sold at 130 € in March. The March close values the 15 left at
 * 1.980 €, 132 € each. Oro has no operation with units.
 */
function portfolio(overrides: Record<string, unknown> = {}): State {
  return makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'broker', name: 'Broker', openingBalance: 0 },
      { kind: 'investment', id: 'fondos', name: 'Fondos', openingBalance: 0 },
      { kind: 'investment', id: 'oro', name: 'Oro', openingBalance: 0 },
    ],
    categories: [
      { id: 'Fondos', kind: 'investment', name: 'Fondos', sortOrder: 0 },
      { id: 'Oro', kind: 'investment', name: 'Oro', sortOrder: 1 },
    ],
    transactions: [
      operation('t1', 'Fondos', '2026-01-10', 'buy', 10, 100, { fee: 1.5, declared: false }),
      operation('t2', 'Fondos', '2026-02-15', 'buy', 10, 120),
      operation('t3', 'Fondos', '2026-03-05', 'sell', 5, 130, { fee: 1 }),
      {
        id: 't4',
        date: '2026-02-20',
        month: 2,
        type: 'investment',
        accountId: 'broker',
        categoryId: 'Oro',
        destinationAccountId: 'oro',
        description: 'Aportación oro',
        amount: 200,
      },
    ],
    wealthSnapshots: [
      { id: 'snap-2026-03', year: 2026, month: 3, balances: { fondos: 1980, oro: 180 } },
    ],
    contributions: [],
    instruments: [
      {
        id: 'i-vwce',
        type: 'etf',
        symbol: 'VWCE',
        market: 'XETRA',
        currency: 'EUR',
        provider: 'yahoo',
        active: true,
      },
    ],
    quotes: {},
    ...overrides,
  })
}

const detailOf = (id: string, state = portfolio()) =>
  assetDetail(state, buildInvestmentDashboardViewModel(state, 3, 'simple'), id)

describe('assetDetail', () => {
  it('con la moneda base en dólares, ninguna cifra del detalle sale en euros', () => {
    const [etf] = portfolio().instruments
    const detail = detailOf(
      'fondos',
      portfolio({ currency: 'USD', instruments: [{ ...etf, currency: 'USD' }] }),
    )

    expect(detail?.figures[0].value).toBe('1.980,00\u00a0US$')
    expect(detail?.positions[0].averagePrice).toBe('110,00\u00a0US$')
    expect(detail?.years[0].rows[0]).toMatchObject({
      detail: '5 × 130,00\u00a0US$',
      total: '+649,00\u00a0US$',
    })
    expect(JSON.stringify(detail)).not.toContain('€')
  })

  it('solo dice «hoy» del valor si el mes analizado es el que está en curso', () => {
    const state = portfolio()
    const vm = buildInvestmentDashboardViewModel(state, 3, 'simple')
    const label = (latest: boolean) =>
      assetDetail(state, vm, 'fondos', { latest })?.figures[0].label

    expect(label(true)).toBe('Vale hoy')
    expect(label(false)).toBe('Valor a 31 mar 2026')
  })

  it('lista las posiciones de la cuenta con sus cifras y avisa de las que no tienen cotización', () => {
    const detail = detailOf('fondos')

    expect(detail?.positions).toEqual([
      {
        instrumentId: 'i-vwce',
        symbol: 'VWCE',
        units: '15',
        averagePrice: '110,00\u00a0€',
        value: '1.980,00\u00a0€',
        invested: '2.850,50\u00a0€',
        gain: '−870,50\u00a0€',
        ret: '−30,5\u00a0%',
        tone: 'loss',
        weight: '100,0\u00a0%',
        weightPct: 100,
        estimated: true,
        conversion: null,
        evolution: null,
      },
    ])
    expect(detail?.unpricedNote).toMatch(/^Sin cotización/)
  })

  it('muestra «sin instrumento» cuando la cuenta tiene capital que ninguna posición explica', () => {
    expect(detailOf('oro')?.uninstrumented).toEqual({
      value: '180,00\u00a0€',
      invested: '200,00\u00a0€',
      gain: '−20,00\u00a0€',
      ret: '−10,0\u00a0%',
      tone: 'loss',
    })
    expect(detailOf('fondos')?.uninstrumented).toBeNull()
  })

  it.each([
    ['base', '1.874,54 €'],
    ['operation', '2.001,00 US$'],
  ] as const)(
    'una compra en dólares guardada en «%s» solo cambia el importe principal de su fila (#694)',
    (shownIn, total) => {
      const purchase: Transaction = {
        ...operation('t5', 'Fondos', '2026-03-10', 'buy', 10, 200, { fee: 1 }),
        amount: 1874.54,
        movementCurrency: 'EUR',
        exchange: { currency: 'USD', rate: 0.9368, shownIn },
      }
      const detail = detailOf('fondos', portfolio({ transactions: [purchase] }))

      expect(detail?.years[0].rows[0]).toMatchObject({
        total,
        detail: '10 × 200,00 US$',
        fee: 'Comisión 1,00 US$',
      })
      expect(detail?.years[0].sum).toBe('Comprado 1.874,54 €')
      expect(detail?.facts).toContainEqual(
        expect.objectContaining({ label: 'Comisiones pagadas', value: '0,94 €' }),
      )
      expect(detail?.facts).toContainEqual(
        expect.objectContaining({ label: 'Precio medio de compra', value: '187,36 €' }),
      )
    },
  )

  it('resume en cifras el precio medio, la primera compra y las comisiones', () => {
    // El precio de hoy no se repite: lo lee la gráfica.
    const facts = detailOf('fondos')?.facts
    expect(facts?.map((fact) => [fact.label, fact.value])).toEqual([
      ['Títulos', '15'],
      ['Precio medio de compra', '110,00 €'],
      ['Primera compra', '10 ene 2026'],
      ['Comisiones pagadas', '2,50 €'],
    ])
  })

  it('redondea el precio medio en todos sus sitios y conserva los decimales de cada operación', () => {
    const state = portfolio({
      transactions: [operation('t1', 'Fondos', '2026-01-10', 'buy', 10, 123.456789012345)],
    })
    const detail = detailOf('fondos', state)

    expect(detail?.positions[0].averagePrice).toBe('123,46\u00a0€')
    expect(detail?.facts.map((fact) => [fact.label, fact.value])).toContainEqual([
      'Precio medio de compra',
      '123,46\u00a0€',
    ])
    expect(detail?.position.at(-1)?.value).toBe('123,46\u00a0€')
    expect(detail?.years[0].rows[0].detail).toBe('10 × 123,456789012345\u00a0€')
  })
})

describe('assetDetail · evolución de la cuenta', () => {
  it('con varios instrumentos sigue el valor de la cuenta desde el primer dinero, no los precios de cada uno', () => {
    const { transactions } = portfolio()
    const state = portfolio({
      transactions: [
        ...transactions.filter((tx) => tx.side === 'buy'),
        {
          ...operation('t5', 'Fondos', '2026-03-02', 'buy', 2, 50),
          symbol: 'IWDA',
          instrumentId: 'i-iwda',
        },
      ],
    })

    const chart = detailOf('fondos', state)?.chart

    // The year opens at zero: the line starts in January, with the first purchase.
    expect(chart?.readings.map((point) => [point.name, point.value])).toEqual([
      ['ene 2026', '1.001,50\u00a0€'],
      ['feb 2026', '2.201,50\u00a0€'],
      ['mar 2026', '1.980,00\u00a0€'],
    ])
    expect(chart?.invested).toEqual(['1.001,50\u00a0€', '2.201,50\u00a0€', '2.301,50\u00a0€'])
  })
})

describe('groupByYear · apertura', () => {
  const movement = (id: string, side: 'buy' | 'opening', patch: Partial<Transaction> = {}) => ({
    id,
    date: '2025-01-01',
    month: 1 as const,
    type: 'investment' as const,
    accountId: 'bank',
    destinationAccountId: 'fondos',
    categoryId: null,
    description: id,
    amount: 0,
    side,
    units: 111,
    unitPrice: 82.4,
    ...patch,
  })

  it('una apertura se llama así, enseña lo que costó y no cuenta como comprado en el año', () => {
    const [year] = groupByYear(
      [
        movement('compra', 'buy', { amount: 300, units: 3, unitPrice: 100 }),
        movement('apertura', 'opening'),
      ],
      'EUR',
    )
    // 111 × 82,40 € = 9.146,40 €, which didn't leave any account that year.
    expect(year.rows[1]).toMatchObject({
      side: 'opening',
      operation: 'Apertura',
      detail: '111 × 82,40\u00a0€',
      total: '9.146,40\u00a0€',
    })
    expect(year.sum).toBe('Comprado 300,00\u00a0€')
  })

  it('una apertura en otra divisa enseña su coste en la moneda en que se lee', () => {
    const cost = (shownIn: 'base' | 'operation') =>
      groupByYear(
        [
          movement('apertura', 'opening', {
            units: 10,
            unitPrice: 200,
            exchange: { currency: 'USD', rate: 0.9, shownIn },
          }),
        ],
        'EUR',
      )[0].rows[0].total
    // 10 × 200 US$ = 2.000 US$, 1.800 € at 0,9.
    expect(cost('base')).toBe('1.800,00\u00a0€')
    expect(cost('operation')).toBe('2.000,00\u00a0US$')
  })
})
