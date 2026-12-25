import { describe, expect, it } from 'vitest'
import { asMonth, monthFromDate } from '../../src/lib/month'

describe('Month', () => {
  it('accepts 1 to 12 and rejects everything else', () => {
    expect(asMonth(1)).toBe(1)
    expect(asMonth(12)).toBe(12)
    for (const bad of [0, 13, -1, 1.5, Number.NaN, '3', null, undefined]) {
      expect(asMonth(bad)).toBeNull()
    }
  })

  it('reads the month of a Date as 1-12', () => {
    expect(monthFromDate(new Date(2026, 0, 15))).toBe(1)
    expect(monthFromDate(new Date(2026, 11, 31))).toBe(12)
  })
})
