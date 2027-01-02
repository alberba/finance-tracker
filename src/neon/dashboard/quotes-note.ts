import { computed, type ComputedRef } from 'vue'

import { useLiveQuotes } from '../../composables/useLiveQuotes'
import { useToday } from '../../composables/useToday'
import { summarizeQuoteStatus } from '../../domain/investment/quote-status'
import { formatStamp, formatTime } from '../../lib/format'
import { todayISO } from '../../scripts/utils'
import { useMarketStore } from '../../stores/market'

export interface QuotesNote {
  /** «cotización de las 17:35», with its day when it is not today's. */
  short: string
  late: boolean
}

/**
 * When the portfolio's quotes were taken, refreshed while the caller is
 * mounted. Quotes are never shown as real time: the note says when they were
 * taken, or that they are late. Null with no quote yet.
 */
export function useQuotesNote(): ComputedRef<QuotesNote | null> {
  const marketStore = useMarketStore()
  const today = useToday()
  useLiveQuotes()
  return computed(() => {
    const summary = summarizeQuoteStatus(marketStore.valuation.instruments)
    if (!summary) return null
    if (summary.status !== 'fresh') {
      return {
        short: 'cotizaciones retrasadas',
        late: true,
      }
    }
    const isToday = todayISO(new Date(summary.latest)) === todayISO(today.value)
    return {
      short: isToday
        ? `cotización de las ${formatTime(summary.latest)}`
        : `cotización del ${formatStamp(summary.latest)}`,
      late: false,
    }
  })
}
