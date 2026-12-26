import { storeToRefs } from 'pinia'
import { Effect } from 'effect'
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

/** The longest the close waits for a price: after it, the account is left to be checked. */
const MAX_WAIT_MS = 15_000

export interface CloseEntry extends CloseProposal {
  /** A price of something it holds has not answered yet. */
  loading: boolean
}

/**
 * What each investment account of an open month can be closed with (#697): the
 * month in progress with today's quotes, a past one with that month's closes. The
 * closes, which also tell the instrument's splits, are asked once per instrument
 * and year while the screen is open, and again with each round of quotes while
 * they leave something in doubt. Nothing for a closed month, nor for one still to
 * come.
 */
export function useCloseProposals({
  year,
  month,
  closed,
}: {
  year: Ref<number>
  month: Ref<Month>
  closed: Ref<boolean>
}): {
  entries: Ref<CloseEntry[]>
  /** The values to start the fields with, by account id. */
  proposals: Ref<ReadonlyMap<string, number>>
  loading: Ref<boolean>
} {
  const financialStateStore = useFinancialStateStore()
  // The month is read with its own year, which may not be the active one.
  const state = computed(() => ({ ...financialStateStore.state, year: year.value }))
  const marketStore = useMarketStore()
  const { investmentToday, fxRates, now } = storeToRefs(marketStore)
  /** By `closesKey`; null while it is on its way, no closes when it failed. */
  const loaded = reactive(new Map<string, InstrumentCloses | null>())
  const asking = new Set<string>()
  const quotesAnswered = ref(false)

  useLiveQuotes(retryDoubtful)
  onMounted(async () => {
    const timeout = new Promise((resolve) => setTimeout(resolve, MAX_WAIT_MS))
    await Promise.race([marketStore.refreshQuotes(), timeout])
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

  const closes = computed<Record<string, InstrumentCloses>>(() =>
    Object.fromEntries(
      state.value.instruments.flatMap((instrument) => {
        const series = loaded.get(closesKey(instrument))
        return series ? [[instrument.id, series]] : []
      }),
    ),
  )
  const unitPrices = computed(() =>
    monthsAgo.value === 0
      ? todaysPrices(state.value, { now: now.value, fxRates: fxRates.value })
      : monthEndPrices(closes.value, month.value, baseCurrencyOf(state.value)),
  )
  const splits = computed(() =>
    Object.fromEntries(
      Object.entries(closes.value).map(([id, series]) => [id, series.splits ?? null]),
    ),
  )

  const accounts = computed(() =>
    closed.value || monthsAgo.value < 0
      ? []
      : buildCloseProposals(state.value, month.value, {
          unitPrices: unitPrices.value,
          splits: splits.value,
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

  // Today's quote is enough for a crypto: it never splits.
  const needsCloses = (instrument: Instrument) =>
    monthsAgo.value > 0 || instrument.type !== 'crypto'
  const toLoad = computed(() => [...sourced.value.values()].filter(needsCloses))
  watch(
    () => toLoad.value.map(closesKey).join('|'),
    () => {
      for (const instrument of toLoad.value) {
        if (!loaded.has(closesKey(instrument))) void load(instrument)
      }
    },
    { immediate: true },
  )

  async function load(instrument: Instrument): Promise<void> {
    const key = closesKey(instrument)
    if (asking.has(key)) return
    asking.add(key)
    // What is known stays while it is asked again, so the close does not wait twice.
    const previous = loaded.get(key)
    if (!previous) loaded.set(key, null)
    const { year } = state.value
    const base = baseCurrencyOf(state.value)
    const series = await runClientHttp(
      fetchInstrumentCloses(instrument, year, base).pipe(Effect.timeout(MAX_WAIT_MS)),
    ).catch(() => null)
    // Without an answer the account is left to be checked or written down.
    loaded.set(key, series ?? previous ?? { closes: [], currency: base, splits: null })
    asking.delete(key)
  }

  function retryDoubtful(): void {
    for (const instrument of toLoad.value) {
      const series = loaded.get(closesKey(instrument))
      const price = unitPrices.value[instrument.id]
      const doubtful = !series?.splits || (monthsAgo.value > 0 && price?.doubtful !== false)
      if (series && doubtful) void load(instrument)
    }
  }

  function isWaiting(instrumentId: string): boolean {
    const instrument = sourced.value.get(instrumentId)
    if (!instrument) return false
    const quoted = unitPrices.value[instrumentId]?.doubtful === false || quotesAnswered.value
    if (monthsAgo.value === 0 && !quoted) return true
    return needsCloses(instrument) && !loaded.get(closesKey(instrument))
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
