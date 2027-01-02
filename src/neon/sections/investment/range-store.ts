import { defineStore } from 'pinia'
import { shallowRef } from 'vue'

import type { ChartRange } from '../../ui/chart-range'

/** The period of the cover of Inversión: it survives leaving the section, as the home's does. */
export const useInvestmentRangeStore = defineStore('neon-investment-range', () => ({
  range: shallowRef<ChartRange>('1a'),
}))
