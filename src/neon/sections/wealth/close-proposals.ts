import { storeToRefs } from 'pinia'
import { computed, onMounted, reactive, ref, watch, type Ref } from 'vue'

import { useLiveQuotes } from '../../../composables/useLiveQuotes'
import { baseCurrencyOf } from '../../../domain/investment/exchange-rates'
import {
  monthEndPrices,
  todaysPrices,
  type InstrumentCloses,
} from '../../../domain/investment/month-end-prices'
import { buildCloseProposals, type CloseProposal } from '../../../domain/investment/positions'
import { quoteSourceKey } from '../../../domain/investment/symbol-matching'
import { runClientHttp } from '../../../lib/client/runtime'
import type { Month } from '../../../lib/month'
import type { Instrument } from '../../../scripts/types'
import { fetchInstrumentCloses } from '../../../services/market-api'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMarketStore } from '../../../stores/market'

export interface CloseEntry extends CloseProposal {
  /** A price of something it holds has not answered yet. */
  loading: boolean
}

/**
 * What each investment account of an open month can be closed with (#697): the
 * month in progress with today's quotes, a past one with that month's closes,
 * asked once per instrument and year while the screen is open. Nothing for a
 * closed month, nor for one still to come.
 */
export function useCloseProposals({ month, closed }: { month: Ref<Month>; closed: Ref<boolean> }): {
  entries: Ref<CloseEntry[]>
  /** The values to start the fields with, by account id. */
  proposals: Ref<ReadonlyMap<string, number>>
  loading: Ref<boolean>
} {
  const { state } = storeToRefs(useFinancialStateStore())
  const marketStore = useMarketStore()
  const { investmentToday, fxRates } = storeToRefs(marketStore)
  /** By `closesKey`; null while it is on its way, no closes when it failed. */
  const loaded = reactive(new Map<string, InstrumentCloses | null>())
  const quotesAnswered = ref(false)

  useLiveQuotes()
  onMounted(async () => {
    await marketStore.refreshQuotes()
    quotesAnswered.value = true
  })

  // How many months the one on screen is behind the calendar's.
  const monthsAgo = computed(
    () =>
      (investmentToday.value.year - state.value.year) * 12 +
      investmentToday.value.month -
      month.value,
  )

  // The calendar's month is in it: when it changes, the close of the one that was
  // in progress is another price.
  const closesKey = (instrument: Instrument) =>
    [
      quoteSourceKey(instrument),
      state.value.year,
      baseCurrencyOf(state.value),
      investmentToday.value.year,
      investmentToday.value.month,
    ].join(':')

  const unitPrices = computed(() => {
    if (monthsAgo.value === 0) {
      return todaysPrices(state.value, { now: new Date(), fxRates: fxRates.value })
    }
    const closes = Object.fromEntries(
      state.value.instruments.flatMap((instrument) => {
        const series = loaded.get(closesKey(instrument))
        return series ? [[instrument.id, series]] : []
      }),
    )
    return monthEndPrices(closes, month.value, baseCurrencyOf(state.value))
  })

  const accounts = computed(() =>
    closed.value || monthsAgo.value < 0
      ? []
      : buildCloseProposals(state.value, month.value, {
          unitPrices: unitPrices.value,
          fxRates: fxRates.value,
        }),
  )

  /** The instruments with a price source that the month's accounts hold. */
  const sourced = computed(() => {
    const held = new Set(accounts.value.flatMap(({ instrumentIds }) => instrumentIds))
    return new Map(
      state.value.instruments
        .filter((instrument) => instrument.provider && held.has(instrument.id))
        .map((instrument) => [instrument.id, instrument]),
    )
  })

  watch(
    () => (monthsAgo.value > 0 ? [...sourced.value.values()].map(closesKey).join('|') : ''),
    () => {
      if (monthsAgo.value <= 0) return
      for (const instrument of sourced.value.values()) void load(instrument)
    },
    { immediate: true },
  )

  async function load(instrument: Instrument): Promise<void> {
    const key = closesKey(instrument)
    if (loaded.has(key)) return
    loaded.set(key, null)
    const { year } = state.value
    const base = baseCurrencyOf(state.value)
    // Without its closes the account is left to be written down.
    const series = await runClientHttp(fetchInstrumentCloses(instrument, year, base)).catch(
      (): InstrumentCloses => ({ closes: [], currency: base }),
    )
    loaded.set(key, series)
  }

  function isWaiting(instrumentId: string): boolean {
    const instrument = sourced.value.get(instrumentId)
    if (!instrument || unitPrices.value[instrumentId] !== undefined) return false
    return monthsAgo.value === 0 ? !quotesAnswered.value : !loaded.get(closesKey(instrument))
  }

  const entries = computed<CloseEntry[]>(() =>
    accounts.value.map((account) => ({
      ...account,
      loading: account.instrumentIds.some(isWaiting),
    })),
  )

  return {
    entries,
    proposals: computed(
      () =>
        new Map(
          entries.value.flatMap(({ accountId, value, loading }) =>
            value === null || loading ? [] : [[accountId, value] as const],
          ),
        ),
    ),
    loading: computed(() => entries.value.some((entry) => entry.loading)),
  }
}
