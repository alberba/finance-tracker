import { describe, expect, it } from 'vitest'
import { getInvestmentBuckets } from '../../src/domain/investment/buckets'
import { formatMoney } from '../../src/lib/format'
import {
  formatDecimalInput,
  parseDecimal,
  parseMoneyInput,
  parseUnitPrice,
  round2,
} from '../../src/lib/number'

describe('shared helpers', () => {
  it('agrupa fondos y cripto usando el calculador recibido', () => {
    const values: Record<string, number> = { funds: 120, bitcoin: 80, other: 40 }
    const buckets = getInvestmentBuckets(
      [
        { id: 'funds', name: 'Fondos indexados' },
        { id: 'bitcoin', name: 'BTC' },
        { id: 'other', name: 'Oro' },
      ],
      4,
      (assetId, month) => values[assetId] + month,
    )

    expect(buckets).toEqual({ fundsValue: 124, cryptoValue: 84 })
  })

  it('aplica una única política de redondeo a dos decimales', () => {
    expect(round2(12.345)).toBe(12.35)
    expect(round2(undefined)).toBe(0)
  })
})

describe('parseDecimal', () => {
  it('reads a decimal comma, with or without thousands dots', () => {
    expect(parseDecimal('64,32')).toBe(64.32)
    expect(parseDecimal('1.250,5')).toBe(1250.5)
  })

  it('reads a decimal point too', () => {
    expect(parseDecimal('123.45')).toBe(123.45)
  })

  it('reads the commas before a decimal point as thousands', () => {
    expect(parseDecimal('1,250.50')).toBe(1250.5)
  })

  it('takes the currency in a unit price, not in a quantity or a rate', () => {
    expect(parseUnitPrice('1.250,50\u00a0€')).toBe(1250.5)
    expect(parseUnitPrice('US$ 1.250,50')).toBe(1250.5)
    expect(parseDecimal('10 €')).toBeNaN()
  })

  it('is NaN for empty or non-numeric text', () => {
    expect(parseDecimal('')).toBeNaN()
    expect(parseDecimal('doce')).toBeNaN()
  })
})

describe('parseMoneyInput', () => {
  it.each([
    ['1.250', 1250],
    ['1.250.000', 1_250_000],
    ['1.250,50', 1250.5],
    ['1250,5', 1250.5],
    ['-1.250', -1250],
    ['1 250 €', 1250],
    ['8,611.86', 8611.86],
    ['12.5', 12.5],
    ['1250.40', 1250.4],
    ['0.500', 0.5],
    ['1,250', 1.25],
    ['US$ 1.250,50', 1250.5],
    ['$1,250.50', 1250.5],
    ['CHF 1.250', 1250],
    ['−US$ 5', -5],
    ['-$1,250.50', -1250.5],
    ['+US$ 1.250', 1250],
    ['-CHF 1.250', -1250],
  ])('reads «%s» as money', (text, value) => {
    expect(parseMoneyInput(text)).toBe(value)
  })

  it.each(['', '  ', 'doce', '1.250.50', '8,61.86', '1,2,3', '12ABC'])(
    'is NaN for «%s»',
    (text) => {
      expect(parseMoneyInput(text)).toBeNaN()
    },
  )

  it('leaves the dot of a unit price, a quantity or a rate as a decimal', () => {
    expect(parseDecimal('1.250')).toBe(1.25)
  })

  it.each([0, 0.5, 1.23, 64.32, 1250, 1250.5, 1_234_567.89, -1250.5])(
    'reads back %d as an amount field shows it',
    (amount) => {
      expect(parseMoneyInput(formatDecimalInput(amount))).toBe(amount)
      expect(parseMoneyInput(formatMoney(amount, 'EUR'))).toBe(amount)
      // A balance field prefilled in another base currency is saved as it reads.
      expect(parseMoneyInput(formatMoney(amount, 'USD'))).toBe(amount)
      expect(parseMoneyInput(formatMoney(amount, 'CHF'))).toBe(amount)
    },
  )
})
