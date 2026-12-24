import { describe, expect, it } from 'vitest'

import { transactionsToCsv } from '../../src/domain/data/view-model'
import type { Transaction } from '../../src/scripts/types'
import { makeState } from '../helpers/state'

const state = makeState({
  accounts: [
    { kind: 'cash', id: 'a1', name: 'Banco', openingBalance: 0 },
    { kind: 'cash', id: 'a2', name: 'Hucha', openingBalance: 0 },
    { kind: 'investment', id: 'a3', name: 'Fondos', openingBalance: 0 },
  ],
  categories: [{ id: 'c1', kind: 'expense', name: 'Bares', sortOrder: 0 }],
})

const movement: Transaction = {
  id: 'cafe',
  date: '2026-09-03',
  month: 9,
  type: 'expense',
  accountId: 'a1',
  categoryId: 'c1',
  description: 'Café',
  amount: 1.8,
}

/** The cells of each row by their column's header. */
function read(csv: string): Record<string, string>[] {
  const [header, ...rows] = csv
    .replace('\uFEFF', '')
    .split('\n')
    .map((line) => line.slice(1, -1).split('";"'))
  return rows.map((row) => Object.fromEntries(header.map((name, index) => [name, row[index]])))
}

describe('transactionsToCsv', () => {
  it('opens in columns in a Spanish spreadsheet, with the accents and quotes it was given', () => {
    const csv = transactionsToCsv([{ ...movement, description: 'Café "con leche"' }], state)

    expect(csv).toBe(
      '\uFEFF"Fecha";"Mes";"Tipo";"Cuenta";"Cuenta de destino";"Categoría";"Descripción";"Importe";"Hora";"Símbolo";"Operación";"Precio";"Títulos";"Comisión";"Moneda";"Declarado";"Moneda del precio";"Tipo de cambio"\n' +
        '"2026-09-03";"9";"Gasto";"Banco";"";"Bares";"Café ""con leche""";"1,8";"";"";"";"";"";"";"";"No";"";""',
    )
  })

  it('names both accounts of a transfer', () => {
    const [row] = read(
      transactionsToCsv([{ ...movement, type: 'saving', destinationAccountId: 'a2' }], state),
    )

    expect(row).toMatchObject({ Tipo: 'Ahorro', Cuenta: 'Banco', 'Cuenta de destino': 'Hucha' })
  })

  it('says which currency the price is in and the rate that gave the amount (#694)', () => {
    const [row] = read(
      transactionsToCsv(
        [
          {
            ...movement,
            type: 'investment',
            accountId: 'a3',
            amount: 1873.6,
            side: 'buy',
            units: 0.00000001,
            unitPrice: 200,
            fee: 0,
            movementCurrency: 'EUR',
            exchange: { currency: 'USD', rate: 0.9368, shownIn: 'base' },
          },
        ],
        state,
      ),
    )

    expect(row).toMatchObject({
      Importe: '1873,6',
      Operación: 'Compra',
      Precio: '200',
      Títulos: '0,00000001',
      Comisión: '0',
      Moneda: 'EUR',
      'Moneda del precio': 'USD',
      'Tipo de cambio': '0,9368',
    })
  })

  it('does not let a text run as a formula, and leaves negative amounts as numbers', () => {
    const rows = read(
      transactionsToCsv(
        ['=1+1', '+34 600', '-20 % Zara', '@SUM(A1)', '\t=1+1'].map((description) => ({
          ...movement,
          description,
          amount: -12.5,
        })),
        state,
      ),
    )

    expect(rows.map((row) => row['Descripción'])).toEqual([
      "'=1+1",
      "'+34 600",
      "'-20 % Zara",
      "'@SUM(A1)",
      "'\t=1+1",
    ])
    expect(rows.map((row) => row.Importe)).toEqual(Array(5).fill('-12,5'))
  })
})
