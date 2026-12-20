import { describe, expect, it } from 'vitest'

import {
  fromMinorUnits,
  fromUnitPriceDecimal,
  minorUnitExponent,
  roundUnitPrice,
  toMinorUnits,
  toUnitPriceDecimal,
} from '../../src/lib/money'

describe('minorUnitExponent', () => {
  it('returns 2 for common currencies', () => {
    expect(minorUnitExponent('EUR')).toBe(2)
  })

  it('returns 0 for JPY (no minor unit)', () => {
    expect(minorUnitExponent('JPY')).toBe(0)
  })

  it('returns 8 for BTC-style high-precision assets', () => {
    expect(minorUnitExponent('BTC')).toBe(8)
  })

  it('is case-insensitive and trims whitespace', () => {
    expect(minorUnitExponent(' eur ')).toBe(2)
  })

  it('defaults unknown currencies to 2', () => {
    expect(minorUnitExponent('XYZ')).toBe(2)
  })
})

describe('toMinorUnits / fromMinorUnits', () => {
  it('converts EUR amounts to cents', () => {
    expect(toMinorUnits(12.34, 'EUR')).toBe(1234)
    expect(fromMinorUnits(1234, 'EUR')).toBe(12.34)
  })

  it('converts JPY amounts with no minor unit', () => {
    expect(toMinorUnits(500, 'JPY')).toBe(500)
    expect(fromMinorUnits(500, 'JPY')).toBe(500)
  })

  it('converts BTC-style high-precision amounts (8 decimals)', () => {
    expect(toMinorUnits(0.00000001, 'BTC')).toBe(1)
    expect(fromMinorUnits(1, 'BTC')).toBe(0.00000001)
    expect(toMinorUnits(1.23456789, 'BTC')).toBe(123456789)
  })

  it('rounds half-up at the boundary between minor units', () => {
    expect(toMinorUnits(12.345, 'EUR')).toBe(1235)
    expect(toMinorUnits(12.344, 'EUR')).toBe(1234)
  })

  it('avoids classic float rounding errors (0.1 + 0.2 style cases)', () => {
    expect(toMinorUnits(1.005, 'EUR')).toBe(101)
    expect(toMinorUnits(19.99, 'EUR')).toBe(1999)
  })

  it('handles negative amounts symmetrically', () => {
    expect(toMinorUnits(-12.34, 'EUR')).toBe(-1234)
    expect(fromMinorUnits(-1234, 'EUR')).toBe(-12.34)
  })

  it('handles string amounts', () => {
    expect(toMinorUnits('12.34', 'EUR')).toBe(1234)
  })

  it('round-trips minor units through every precision', () => {
    for (const currency of ['EUR', 'JPY', 'BTC']) {
      for (const minor of [0, 1, 42, 1999, 987654321]) {
        expect(
          toMinorUnits(fromMinorUnits(minor, currency), currency),
          `${minor} ${currency}`,
        ).toBe(minor)
      }
    }
  })
})

describe('toUnitPriceDecimal / fromUnitPriceDecimal', () => {
  it('keeps sub-cent prices exact with up to twelve decimals', () => {
    expect(toUnitPriceDecimal(0.00001234)).toBe('0.00001234')
    expect(toUnitPriceDecimal(0.000000000001)).toBe('0.000000000001')
    expect(toUnitPriceDecimal(120.5)).toBe('120.5')
    expect(toUnitPriceDecimal('0.01789334395')).toBe('0.01789334395')
    expect(toUnitPriceDecimal(0)).toBe('0')
  })

  it('round-trips stored prices through the domain number without losing decimals', () => {
    for (const price of [0.00001234, 120.5, 0.000000000001]) {
      expect(fromUnitPriceDecimal(toUnitPriceDecimal(price))).toBe(price)
    }
    expect(roundUnitPrice('123.456789012345')).toBe(123.456789012345)
  })

  it('normalizes exponent notation, trailing zeros and half-up rounding at twelve decimals', () => {
    expect(toUnitPriceDecimal(1e-7)).toBe('0.0000001')
    expect(toUnitPriceDecimal('1.2300')).toBe('1.23')
    expect(toUnitPriceDecimal('0.0000000000005')).toBe('0.000000000001')
  })

  it('rejects non-finite prices instead of storing an invalid decimal', () => {
    expect(() => toUnitPriceDecimal(Number.NaN)).toThrow()
    expect(() => toUnitPriceDecimal(Number.POSITIVE_INFINITY)).toThrow()
  })
})
