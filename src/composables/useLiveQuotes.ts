import { onMounted, onUnmounted, watch } from 'vue'

import { useMarketStore } from '../stores/market'
import { useSyncStore } from '../stores/sync'
import { quoteSourceKey } from '../domain/investment/symbol-matching'

const REFRESH_INTERVAL_MS = 5 * 60_000

/**
 * Refreshes market quotes while the calling component is mounted: on mount,
 * every five minutes while visible, online and signed in, and whenever instruments change.
 * It also keeps the shared market clock running so fresh/stale follows real
 * time. "Refresh" means re-fetching the provider's latest data point, which
 * may itself be delayed — see Quote.dataType. `onRound` runs with each of those
 * rounds, for what else has to be asked again.
 */
export function useLiveQuotes(onRound?: () => void): void {
  const marketStore = useMarketStore()
  const syncStore = useSyncStore()
  let stopClock: (() => void) | undefined
  let refreshTimer: ReturnType<typeof setInterval> | undefined

  function refreshWhenVisible(): void {
    if (document.visibilityState === 'hidden' || !navigator.onLine) return
    if (syncStore.sessionExpired) return
    void marketStore.refreshQuotes()
    onRound?.()
  }

  onMounted(() => {
    refreshWhenVisible()
    stopClock = marketStore.startClock()
    refreshTimer = setInterval(refreshWhenVisible, REFRESH_INTERVAL_MS)
    document.addEventListener('visibilitychange', refreshWhenVisible)
  })

  onUnmounted(() => {
    stopClock?.()
    clearInterval(refreshTimer)
    document.removeEventListener('visibilitychange', refreshWhenVisible)
  })

  watch(
    () =>
      marketStore.instruments
        .map((instrument) => `${instrument.id}:${quoteSourceKey(instrument)}`)
        .join('|'),
    (signature, previousSignature) => {
      if (signature && signature !== previousSignature) void marketStore.refreshQuotes(true)
    },
  )

  // A price in a currency not seen until now (a new operation, another base
  // currency) does not wait for the next round of quotes.
  watch(
    () => marketStore.missingRates,
    () => void marketStore.refreshMissingRates(),
  )
}
