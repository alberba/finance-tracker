import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'

import { useStoredChoice } from '../../../composables/useStoredChoice'
import {
  BENCHMARKS,
  DEFAULT_BENCHMARK,
  findBenchmark,
  NO_BENCHMARK_STRETCH,
  pricesOver,
  type BenchmarkCloses,
} from '../../../domain/investment/benchmarks'
import { recallBenchmark, rememberBenchmark } from '../../../lib/client/market-memory'
import { runClientHttp } from '../../../lib/client/runtime'
import { fetchBenchmarkCloses } from '../../../services/market-api'
import { useSyncStore } from '../../../stores/sync'

/** The prices of an index in `base`, per year from `firstYear` to `year`. */
interface LoadedBenchmark {
  id: string
  base: string
  firstYear: number
  year: number
  years: BenchmarkCloses[]
}

const NO_CLOSES: BenchmarkCloses = { closes: [], daily: [] }

// The chart waits a moment for its index before drawing, so the line doesn't
// draw itself on one scale and jump to another when the index lands.
const WAIT_MS = 400

const sameYears = (left: readonly BenchmarkCloses[], right: readonly BenchmarkCloses[]) =>
  JSON.stringify(left) === JSON.stringify(right)

/**
 * The index the cover compares the portfolio with, remembered on this device, and its prices in
 * `base` from the month end `from` to `to` (empty if it fails: the chart then shows the portfolio
 * alone). The closes this device last saw draw at once and the provider's replace them if they
 * changed. While another index loads for the first time, the chart keeps the one it has, so it
 * changes once instead of losing a line and gaining it back.
 */
export function useBenchmark(
  stretch: Ref<{ from: number; to: number; inProgress: boolean }>,
  base: Ref<string>,
) {
  const syncStore = useSyncStore()
  const selected = useStoredChoice(
    'neon-investment-benchmark',
    BENCHMARKS.map(({ id }) => id),
    DEFAULT_BENCHMARK,
  )
  const loaded = shallowRef<LoadedBenchmark | null>(null)
  // A year's closes begin with the December before, so a stretch from it needs no earlier year.
  const firstYear = computed(() => Math.floor(stretch.value.from / 12))
  const year = computed(() => Math.floor((stretch.value.to - 1) / 12))
  const covers = (held: LoadedBenchmark | null) =>
    held !== null &&
    held.base === base.value &&
    held.year === year.value &&
    held.firstYear <= firstYear.value

  watch(
    [selected, firstYear, year, base],
    async ([id, first, last, currency]) => {
      if (loaded.value?.id === id && covers(loaded.value)) return
      const { userId } = syncStore
      const wanted = Array.from({ length: last - first + 1 }, (_, index) => first + index)
      const remembered = wanted.map(
        (each) => recallBenchmark(userId, `${id}:${each}`, currency) ?? NO_CLOSES,
      )
      const isCurrent = () => id === selected.value && last === year.value
      const show = (years: BenchmarkCloses[]) => {
        const next = { id, base: currency, firstYear: first, year: last, years }
        if (isCurrent() && covers(next)) loaded.value = next
      }
      const known = remembered.every(({ closes }) => closes.length > 0)
      if (known) show(remembered)
      const years = await Promise.all(
        wanted.map(async (each, index) => {
          try {
            const prices = await runClientHttp(fetchBenchmarkCloses(id, each, currency))
            rememberBenchmark(userId, `${id}:${each}`, currency, prices)
            return prices
          } catch {
            // No fresh closes: the remembered ones stay or, without them, the portfolio on its own.
            return remembered[index]
          }
        }),
      )
      if (!known || !sameYears(remembered, years)) show(years)
    },
    { immediate: true },
  )

  const waited = ref(false)
  const timer = setTimeout(() => (waited.value = true), WAIT_MS)
  onBeforeUnmount(() => clearTimeout(timer))

  return {
    selected,
    prices: computed(() => {
      const { from, to, inProgress } = stretch.value
      if (!loaded.value || !covers(loaded.value)) return NO_BENCHMARK_STRETCH
      return pricesOver(loaded.value.years, {
        firstYear: loaded.value.firstYear,
        skip: from - loaded.value.firstYear * 12,
        count: to - from + 1,
        holdLast: inProgress,
      })
    }),
    /** The name of the index drawn, which is the one before while another loads. */
    name: computed(() => (loaded.value && findBenchmark(loaded.value.id)?.name) ?? ''),
    loading: computed(() => loaded.value?.id !== selected.value || !covers(loaded.value)),
    ready: computed(() => waited.value || loaded.value !== null),
  }
}
