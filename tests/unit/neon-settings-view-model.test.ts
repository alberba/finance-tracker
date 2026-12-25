import { describe, expect, it } from 'vitest'

import {
  accountsTable,
  alertsLabel,
  openingBalanceText,
  assetMeta,
  assetsTable,
  investmentRulesTable,
  mobileIndex,
  parseAmount,
  parseCurrency,
  parseYear,
  partCounts,
  ruleHistoryView,
  rulesTable,
} from '../../src/neon/sections/settings/view-model'
import type { RecurringRule } from '../../src/scripts/types'

function rule(overrides: Partial<RecurringRule>): RecurringRule {
  return {
    id: 'r1',
    type: 'expense',
    accountId: 'nomina',
    categoryId: 'Ocio',
    description: 'Spotify',
    amount: 10,
    frequency: 'monthly',
    interval: 1,
    startDate: '2026-01-10',
    endDate: null,
    active: true,
    lastExecutionDate: null,
    nextOccurrenceDate: '2026-10-10',
    ...overrides,
  } as RecurringRule
}

describe('campos escritos a mano', () => {
  it('lee importes con coma o punto y rechaza lo que no es un número', () => {
    expect(parseAmount('1.250')).toBe(1250)
    expect(parseAmount('1.250,5')).toBe(1250.5)
    expect(parseAmount('64,32')).toBe(64.32)
    expect(parseAmount('')).toBeNull()
    expect(parseAmount('abc')).toBeNull()
  })

  it('lee el saldo de una fila nueva: vacío es cero y un texto que no es número se rechaza', () => {
    expect(openingBalanceText('')).toBe('0')
    expect(openingBalanceText('1.250')).toBe('1250')
    expect(openingBalanceText('1.250,5')).toBe('1250.5')
    expect(openingBalanceText('mucho')).toBeNull()
  })

  it('acepta solo años de 2000 a 2100', () => {
    expect(parseYear('2026')).toBe(2026)
    expect(parseYear(' 2100 ')).toBe(2100)
    expect(parseYear('1999')).toBeNull()
    expect(parseYear('20.5')).toBeNull()
  })

  it('normaliza la moneda a tres letras en mayúsculas', () => {
    expect(parseCurrency(' usd ')).toBe('USD')
    expect(parseCurrency('EU')).toBeNull()
    expect(parseCurrency('E1R')).toBeNull()
  })
})

describe('tabla de cuentas', () => {
  const accounts = [
    { id: 'a', name: 'Nómina', openingBalance: 1850, twrLiquidity: true, cashWatchlistId: 'wl' },
    { id: 'b', name: 'Fondo', openingBalance: 15000, twrLiquidity: true, cashWatchlistId: '' },
    { id: 'c', name: 'Casa', openingBalance: 100.5, twrLiquidity: false, cashWatchlistId: '' },
  ]

  it('suma el saldo inicial', () => {
    const table = accountsTable(accounts, () => 'Efectivo EUR')
    expect(table.total).toBeCloseTo(16950.5)
  })

  it('dice qué lista de efectivo tiene cada cuenta en liquidez, y nada de las demás', () => {
    const rows = accountsTable(accounts, (id) => (id === 'wl' ? 'Efectivo EUR' : '')).rows
    expect(rows.map((row) => row.liquidity)).toEqual([
      'En liquidez · Efectivo EUR',
      'En liquidez',
      '',
    ])
  })
})

describe('tabla de activos', () => {
  const base = { id: 'x', name: 'VWCE', openingBalance: 1000, symbols: ['VWCE'] }

  it('describe la cotización del primer instrumento', () => {
    const [row] = assetsTable([
      {
        ...base,
        sync: { label: 'En la lista', tone: 'gain' },
        instruments: [
          {
            id: 'i',
            symbol: 'VWCE',
            type: 'etf',
            provider: 'yahoo',
            linked: 4,
            pending: 0,
          },
        ],
      },
    ]).rows
    expect(row).toMatchObject({
      detail: 'ETF · En la lista',
      symbol: 'VWCE',
      provider: 'Yahoo Finance',
      warning: '',
    })
  })

  it('avisa de los movimientos por vincular y de los símbolos que no sincronizan', () => {
    const table = assetsTable([
      {
        ...base,
        id: 'a',
        sync: { label: 'En la lista', tone: 'gain' },
        instruments: [
          { id: 'nuevo', symbol: 'VWCE', type: 'etf', provider: '', linked: 2, pending: 5 },
          { id: 'suyo', symbol: 'VWCE.DE', type: 'etf', provider: '', linked: 5, pending: 2 },
        ],
      },
      {
        ...base,
        id: 'b',
        sync: { label: 'Falta la lista', tone: 'warn' },
        instruments: [],
      },
      { ...base, id: 'c', sync: { label: 'Sin símbolo', tone: null }, instruments: [] },
    ])
    expect(table.rows.map((row) => row.warning)).toEqual([
      'Revisar 2 movimientos',
      'Falta la lista',
      '',
    ])
    // El instrumento con más movimientos propios se queda los del otro.
    expect(table.rows[0].link).toEqual({ instrumentId: 'suyo', count: 2 })
    expect(table.alerts).toBe(2)
    expect(table.total).toBe(3000)
  })

  it('escribe el aviso del encabezado en singular y plural', () => {
    expect(alertsLabel(0)).toBe('')
    expect(alertsLabel(1)).toBe('1 aviso en Activos')
    expect(alertsLabel(3)).toBe('3 avisos en Activos')
  })
})

describe('tabla de reglas recurrentes', () => {
  const accounts = [
    { id: 'nomina', kind: 'cash' as const, name: 'Cuenta nómina', openingBalance: 0 },
  ]

  it('deja fuera las compras recurrentes de inversión', () => {
    const table = rulesTable(
      [rule({}), rule({ id: 'inv', type: 'investment' })],
      accounts,
      [],
      'EUR',
    )
    expect(table.rows.map((row) => row.id)).toEqual(['r1'])
  })

  it('suma el neto mensual de las activas, sin los ahorros ni las pausadas', () => {
    const table = rulesTable(
      [
        rule({ id: 'a', type: 'income', amount: 3000 }),
        rule({ id: 'b', amount: 100 }),
        rule({ id: 'c', type: 'saving', amount: 500 }),
        rule({ id: 'd', amount: 40, active: false }),
        rule({ id: 'e', amount: 120, frequency: 'yearly' }),
      ],
      accounts,
      [],
      'EUR',
    )
    // 3.000 − 100 − 120 / 12.
    expect(table.net).toBeCloseTo(2890)
    expect(table.netText.startsWith('≈ +')).toBe(true)
  })

  it('firma los importes y explica una regla sin próxima fecha', () => {
    const rows = rulesTable(
      [
        rule({ id: 'a', type: 'income', amount: 50 }),
        rule({ id: 'b', amount: 20, active: false }),
        rule({ id: 'c', type: 'saving', amount: 80, nextOccurrenceDate: null }),
      ],
      accounts,
      [{ id: 'Ocio', kind: 'expense', name: 'Ocio', sortOrder: 0 }],
      'EUR',
    ).rows
    expect(rows[0].amount).toMatch(/^\+50,00/)
    expect(rows[1].amount).toMatch(/^−20,00/)
    expect(rows[1].next).toBe('En pausa')
    expect(rows[2].amount).toMatch(/^80,00/)
    expect(rows[2].next).toBe('Sin vencimientos')
    expect(rows[0].detail).toBe('Ocio · Cuenta nómina')
  })
})

describe('contadores del índice', () => {
  it('cuenta cada apartado y deja sin cifra los que no son una lista', () => {
    const counts = partCounts({
      accounts: [{ kind: 'cash', id: 'a', name: 'A', openingBalance: 0 }],
      categories: [
        { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
        { id: 'Súper', kind: 'expense', name: 'Súper', sortOrder: 0 },
        { id: 'Casa', kind: 'expense', name: 'Casa', sortOrder: 1 },
        { id: 'Viaje', kind: 'saving', name: 'Viaje', sortOrder: 0 },
        { id: 'VWCE', kind: 'investment', name: 'VWCE', sortOrder: 0 },
      ],
      recurringRules: [rule({}), rule({ id: 'i', type: 'investment' })],
    })
    expect(counts).toMatchObject({
      cuentas: 1,
      activos: 0,
      categorias: 5,
      recurrentes: 1,
      preferencias: null,
      seguridad: null,
    })
  })
})

describe('contadores del índice con cuentas archivadas', () => {
  it('no cuenta los activos archivados', () => {
    const counts = partCounts({
      accounts: [
        { kind: 'investment', id: 'tr', name: 'Trade Republic', openingBalance: 0 },
        { kind: 'investment', id: 'etf', name: 'ETF', openingBalance: 0, archived: true },
      ],
      categories: [],
      recurringRules: [],
    })
    expect(counts.activos).toBe(1)
  })
})

describe('índice móvil', () => {
  const counts = {
    cuentas: 5,
    activos: 1,
    pasivos: 1,
    categorias: 14,
    recurrentes: 0,
    preferencias: null,
    seguridad: null,
    conexiones: 2,
  }
  const base = { counts, alerts: 0, year: 2026, currency: 'EUR', security: true, account: true }

  it('agrupa los datos maestros y la app y cuenta, con lo que hay en cada apartado', () => {
    const groups = mobileIndex(base)
    expect(groups.map((group) => group.title)).toEqual(['Datos maestros', 'App y cuenta'])
    expect(groups[0].items.map((item) => [item.id, item.meta])).toEqual([
      ['cuentas', '5'],
      ['activos', '1'],
      ['pasivos', '1'],
      ['categorias', '14'],
      ['recurrentes', '0'],
    ])
    expect(groups[1].items.map((item) => [item.id, item.meta])).toEqual([
      ['preferencias', 'EUR · 2026'],
      ['seguridad', ''],
      ['conexiones', '2'],
      ['cuenta', ''],
    ])
  })

  it('suma el aviso a la cifra de Activos', () => {
    const [masters] = mobileIndex({ ...base, alerts: 2, counts: { ...counts, activos: 5 } })
    expect(masters.items.find((item) => item.id === 'activos')?.meta).toBe('5 · 2 avisos')
  })

  it('deja fuera la seguridad y la cuenta donde no existen', () => {
    const [, app] = mobileIndex({ ...base, security: false, account: false })
    expect(app.items.map((item) => item.id)).toEqual(['preferencias', 'conexiones'])
  })
})

describe('filas móviles', () => {
  it('describe un activo por su símbolo y su origen, o por su aviso', () => {
    const row = {
      id: 'v',
      name: 'VWCE',
      openingBalance: 0,
      detail: 'ETF',
      instrumentId: 'i-vwce',
      symbol: 'VWCE',
      quoted: 'VWCE',
      ticker: 'VWCE.DE',
      provider: 'Yahoo Finance',
      warning: '',
      link: null,
    }
    expect(assetMeta(row)).toBe('VWCE · Yahoo Finance')
    expect(assetMeta({ ...row, warning: 'Revisar 2 movimientos' })).toBe(
      'VWCE · Revisar 2 movimientos',
    )
    expect(assetMeta({ ...row, symbol: '', provider: '' })).toBe('Sin cotización')
  })
})

describe('historial de ocurrencias (#664)', () => {
  const accounts = [
    { id: 'nomina', kind: 'cash' as const, name: 'Cuenta nómina', openingBalance: 0 },
    { id: 'inv', kind: 'investment' as const, name: 'Inversión', openingBalance: 0 },
  ]
  const categories = [
    { id: 'Ocio', kind: 'expense' as const, name: 'Ocio', sortOrder: 0 },
    { id: 'Cripto', kind: 'investment' as const, name: 'Cripto', sortOrder: 0 },
  ]

  it('muestra la ocurrencia cumplida como cumplida y enlazada, con su movimiento y la próxima fecha', () => {
    const history = ruleHistoryView(
      rule({
        id: 'r1',
        description: 'Compra BTC',
        type: 'investment',
        amount: 100,
        categoryId: 'Cripto',
        nextOccurrenceDate: '2026-04-10',
      }),
      [
        {
          id: 'occ-1',
          occurrenceKey: 'r1:2026-03-10',
          ruleId: 'r1',
          occurrenceDate: '2026-03-10',
          type: 'investment',
          accountId: 'nomina',
          categoryId: 'Cripto',
          description: 'Compra BTC',
          amount: 100,
          status: 'confirmed',
          transactionId: 'tx-1',
          createdAt: '',
          updatedAt: '',
        },
      ],
      [
        {
          id: 'tx-1',
          date: '2026-03-12',
          month: 3,
          type: 'investment',
          accountId: 'nomina',
          categoryId: 'Cripto',
          description: 'Compra BTC ejecutada',
          amount: -101,
        },
      ],
      accounts,
      categories,
    )
    expect(history.nextLabel).toContain('10 abr')
    expect(history.occurrences).toHaveLength(1)
    expect(history.occurrences[0]).toMatchObject({
      status: 'confirmed',
      statusLabel: 'Cumplida y enlazada',
      fulfilled: true,
      linked: true,
      transactionId: 'tx-1',
    })
    expect(history.occurrences[0].movementLabel).toContain('Compra BTC ejecutada')
  })

  it('an occurrence with no linked movement is not presented as pending', () => {
    const history = ruleHistoryView(
      rule({ id: 'r1', description: 'Luz' }),
      [
        {
          id: 'occ-2',
          occurrenceKey: 'r1:2026-03-10',
          ruleId: 'r1',
          occurrenceDate: '2026-03-10',
          type: 'expense',
          accountId: 'nomina',
          categoryId: 'Ocio',
          description: 'Luz',
          amount: 40,
          status: 'skipped',
          transactionId: null,
          createdAt: '',
          updatedAt: '',
        },
      ],
      [],
      accounts,
      categories,
    )
    expect(history.occurrences[0]).toMatchObject({ statusLabel: 'Omitida', fulfilled: false })
    expect(history.occurrences[0].statusLabel).not.toBe('Pendiente')
  })

  it('lists existing investment rules without adding a creation note', () => {
    const rows = investmentRulesTable(
      [
        rule({ id: 'r1', description: 'Compra BTC', type: 'investment', amount: 50 }),
        rule({ id: 'r2', description: 'Alquiler' }),
      ],
      accounts,
      categories,
      'EUR',
    )
    expect(rows.map((row) => row.id)).toEqual(['r1'])
    expect(rows[0]).toMatchObject({ name: 'Compra BTC', next: '10 oct 2026' })
  })
})
