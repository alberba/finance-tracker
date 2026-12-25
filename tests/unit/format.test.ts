import { describe, expect, it } from 'vitest'

import {
  formatAveragePrice,
  formatAxisMoney,
  formatDecimal,
  formatHeldUnits,
  formatMoney,
  formatNumber,
  formatPercent,
  formatTime,
  MINUS,
} from '../../src/lib/format'

const NBSP = ' '

describe('formatMoney', () => {
  it('agrupa siempre los miles, también con cuatro cifras', () => {
    expect(formatMoney(1234.5)).toBe(`1.234,50${NBSP}€`)
  })

  it('marca las pérdidas con el menos tipográfico', () => {
    expect(formatMoney(-1234.5)).toBe(`${MINUS}1.234,50${NBSP}€`)
  })
})

describe('formatAxisMoney', () => {
  it('añade decimales solo si dos marcas distintas saldrían iguales', () => {
    expect(formatAxisMoney([6500, 7000, 7500])).toEqual([
      `6,5${NBSP}mil${NBSP}€`,
      `7${NBSP}mil${NBSP}€`,
      `7,5${NBSP}mil${NBSP}€`,
    ])
    expect(formatAxisMoney([6500, 6520, 6540])).toEqual([
      `6,5${NBSP}mil${NBSP}€`,
      `6,52${NBSP}mil${NBSP}€`,
      `6,54${NBSP}mil${NBSP}€`,
    ])
  })
})

describe('formatNumber', () => {
  it('da los decimales pedidos y agrupa siempre los miles', () => {
    expect(formatNumber(1234)).toBe('1.234')
    expect(formatNumber(102.5, 4)).toBe('102,5000')
  })
})

describe('formatDecimal', () => {
  it('quita los ceros sobrantes y conserva hasta ocho decimales de un número', () => {
    expect(formatDecimal(1250)).toBe('1.250')
    expect(formatDecimal(0.123456789)).toBe('0,12345679')
  })

  it('conserva todos los dígitos de una cadena decimal', () => {
    expect(formatDecimal('0.01789334395')).toBe('0,01789334395')
    expect(formatDecimal('12345678901.123456789')).toBe('12.345.678.901,123456789')
    expect(formatDecimal('0.10000000')).toBe('0,1')
  })

  it('rellena hasta los decimales mínimos', () => {
    expect(formatDecimal('100', { minDigits: 2 })).toBe('100,00')
    expect(formatDecimal('0.00123', { minDigits: 2 })).toBe('0,00123')
  })
})

describe('formatAveragePrice', () => {
  it.each([
    [56789.123456789, '56.789'],
    [110, '110,00'],
    [70.783959920035, '70,784'],
    [123.456789012345, '123,46'],
    [0.0123456, '0,01235'],
    [0.00001234, '0,00001234'],
  ])('redondea %s con menos decimales cuanto mayor es el precio', (value, text) => {
    expect(formatAveragePrice(value)).toBe(`${text}${NBSP}€`)
  })
})

describe('formatHeldUnits', () => {
  it.each([
    [12345678.12345678, '12.345.678'],
    [189.786543, '189,79'],
    [15.123456, '15,1235'],
    [0.12345678, '0,12345678'],
  ])('muestra %s títulos con menos decimales cuantos más se tienen', (units, text) => {
    expect(formatHeldUnits(units)).toBe(text)
  })
})

describe('formatPercent', () => {
  it('usa coma decimal y espacio fino antes del símbolo', () => {
    expect(formatPercent(3.5)).toBe(`3,50${NBSP}%`)
    expect(formatPercent(43.456, { digits: 1 })).toBe(`43,5${NBSP}%`)
    expect(formatPercent(1234.5)).toBe(`1.234,50${NBSP}%`)
  })
})

describe('fechas', () => {
  it('formatTime da solo la hora de un instante', () => {
    expect(formatTime('2026-09-26T07:05:00Z', 'Europe/Madrid')).toBe('09:05')
  })
})
