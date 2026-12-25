import { describe, expect, it } from 'vitest'

import { cumulativeReturn, sameMoneyInIndex } from '../../src/domain/investment/benchmarks'

describe('sameMoneyInIndex', () => {
  it('hace crecer el índice por su variación y suma las aportaciones del mes', () => {
    const series = sameMoneyInIndex([1000, 1200, 1500], [1000, 1100, 1100], [100, 110, 99])
    // mes 1: 1000 * 1.1 + 100; mes 2: 1200 * 0.9 + 0
    expect(series[0]).toBe(1000)
    expect(series[1]).toBeCloseTo(1200)
    expect(series[2]).toBeCloseTo(1080)
  })
})

describe('cumulativeReturn', () => {
  it('expresa la rentabilidad acumulada desde el primer cierre en porcentaje', () => {
    const result = cumulativeReturn([200, 220, 180])
    expect(result[0]).toBe(0)
    expect(result[1]).toBeCloseTo(10)
    expect(result[2]).toBeCloseTo(-10)
  })
})
