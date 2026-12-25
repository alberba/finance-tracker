import { describe, expect, it } from 'vitest'

import { buildLineChart, CHART_HEIGHT } from '../../src/neon/ui/line-chart'

describe('buildLineChart', () => {
  it('tells the gridlines of a price below a cent apart', () => {
    expect(buildLineChart([0.00001, 0.00002]).ticks.map((tick) => tick.value)).toEqual([
      0.00001, 0.000015, 0.00002,
    ])
  })

  it('keeps the dashed reference inside the box when it runs above or below the series', () => {
    const { reference } = buildLineChart([100, 110], [50, 300])
    const heights = [...reference!.matchAll(/[ML][\d.-]+ ([\d.-]+)/g)].map((match) =>
      Number(match[1]),
    )
    expect(heights).toHaveLength(2)
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...heights)).toBeLessThanOrEqual(CHART_HEIGHT)
  })
})
