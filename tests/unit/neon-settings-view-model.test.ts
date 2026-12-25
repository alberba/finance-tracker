import { describe, expect, it } from 'vitest'

import {
  accountsTable,
  openingBalanceText,
  parseAmount,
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
})

describe('tabla de reglas recurrentes', () => {
  const accounts = [
    { id: 'nomina', kind: 'cash' as const, name: 'Cuenta nómina', openingBalance: 0 },
  ]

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
    )
    // 3.000 − 100 − 120 / 12.
    expect(table.net).toBeCloseTo(2890)
    expect(table.netText.startsWith('≈ +')).toBe(true)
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
})
