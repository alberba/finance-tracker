import { describe, expect, it } from 'vitest'

import { formatAxisMoney, formatMoney, formatPercent, MINUS } from '../../src/lib/format'

const NBSP = ' '

describe('formatMoney', () => {
  it('agrupa siempre los miles, también con cuatro cifras', () => {
    expect(formatMoney(1234.5, 'EUR')).toBe(`1.234,50${NBSP}€`)
  })

  it('marca las pérdidas con el menos tipográfico', () => {
    expect(formatMoney(-1234.5, 'EUR')).toBe(`${MINUS}1.234,50${NBSP}€`)
  })
})

describe('formatAxisMoney', () => {
  it('añade decimales solo si dos marcas distintas saldrían iguales', () => {
    expect(formatAxisMoney([6500, 7000, 7500], 'EUR')).toEqual([
      `6,5${NBSP}mil${NBSP}€`,
      `7${NBSP}mil${NBSP}€`,
      `7,5${NBSP}mil${NBSP}€`,
    ])
    expect(formatAxisMoney([6500, 6520, 6540], 'EUR')).toEqual([
      `6,5${NBSP}mil${NBSP}€`,
      `6,52${NBSP}mil${NBSP}€`,
      `6,54${NBSP}mil${NBSP}€`,
    ])
  })
})

describe('formatPercent', () => {
  it('usa coma decimal y espacio fino antes del símbolo', () => {
    expect(formatPercent(3.5)).toBe(`3,50${NBSP}%`)
    expect(formatPercent(43.456, { digits: 1 })).toBe(`43,5${NBSP}%`)
    expect(formatPercent(1234.5)).toBe(`1.234,50${NBSP}%`)
  })
})
