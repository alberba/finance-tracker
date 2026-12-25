import { describe, expect, it } from 'vitest'

import { buildDemoSeed } from '../../src/data/demo-seed'
import { buildAccountPositions } from '../../src/domain/investment/positions'

describe('demo seed', () => {
  const now = new Date('2026-07-17T10:00:00.000Z')
  const seed = buildDemoSeed(now)

  // The opening is 111 × 82,40 € = 9.146,40 € and 19 purchases of 300 € follow it: 14.846,40 €.
  it('what went into each position is its units at their average price', () => {
    const positions = buildAccountPositions(seed, 7, { quotes: true })
    expect(positions.find(({ symbol }) => symbol === 'SWDA')?.invested).toBe(14846.4)
    for (const { units, averagePrice, invested } of positions) {
      expect(units * averagePrice!).toBeCloseTo(invested, 1)
    }
  })
})
