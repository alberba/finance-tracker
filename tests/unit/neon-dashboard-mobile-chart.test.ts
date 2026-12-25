import { describe, expect, it } from 'vitest'

import { sharedScale } from '../../src/neon/dashboard/mobile-chart'

describe('sharedScale', () => {
  it('comparte la escala entre series', () => {
    const { lines } = sharedScale([{ values: [0, 100] }, { values: [50, 50] }], 2)
    expect(lines[1].points.map((point) => point.top)).toEqual([50, 50])
  })
})
