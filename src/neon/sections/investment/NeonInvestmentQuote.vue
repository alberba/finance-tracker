<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'

import { useLiveQuotes } from '../../../composables/useLiveQuotes'
import { useToday } from '../../../composables/useToday'
import {
  PRICE_RANGE_LABELS,
  priceRangesFor,
  type PriceHistory,
  type PriceRange,
} from '../../../domain/investment/price-history'
import { QUOTE_STATUS } from '../../../domain/investment/quote-status'
import { formatQuotePrice, formatShortDate, formatStamp } from '../../../lib/format'
import { runClientHttp } from '../../../lib/client/runtime'
import { fetchPriceHistory } from '../../../services/market-api'
import { quoteSourceKey } from '../../../domain/investment/symbol-matching'
import { useMarketStore } from '../../../stores/market'
import type { Instrument } from '../../../scripts/types'
import { todayISO } from '../../../scripts/utils'
import NeonLineChart from '../../ui/NeonLineChart.vue'
import { quoteLineChart, quoteRangeChange } from './quote-chart'

// The quote of the asset's symbol, the main chart of its detail (#524): the
// price, its change over the period, its time (its state too, only when it is
// late or missing), and the chart from one day (every five minutes, about 15
// minutes late) to five years. A fund has one price a day, so it starts at a
// week. `touch` is the mobile frame: a bigger price and a chart explored by
// holding a finger on it.
const props = withDefaults(
  defineProps<{
    instrument: Instrument
    touch?: boolean
    /** «Cripto», «ETF»…, before the time of the price where no heading says it. */
    typeLabel?: string
  }>(),
  { touch: false, typeLabel: undefined },
)

const marketStore = useMarketStore()
const today = useToday()
useLiveQuotes()

const instrument = computed(() => props.instrument)
const valuation = computed(() =>
  marketStore.valuation.instruments.find((row) => row.instrument.id === instrument.value.id),
)
const quote = computed(() =>
  valuation.value?.status === 'unavailable' ? null : (valuation.value?.quote ?? null),
)
const status = computed(() => QUOTE_STATUS[valuation.value?.status ?? 'unavailable'])

const ranges = computed(() => priceRangesFor(instrument.value.type))
const range = shallowRef<PriceRange>('1d')
const history = shallowRef<PriceHistory | null>(null)
const loading = shallowRef(false)
// The first read holds the chart's height so nothing jumps when it lands; after
// it, a period without a chart takes only the room of its message.
const settled = shallowRef(false)
const failed = shallowRef(false)
let request = 0
// The periods already read while the detail is open: going back to one shows it
// at once and refreshes it behind.
const read = new Map<string, PriceHistory>()

watch(
  () => [instrument.value, range.value] as const,
  async ([current, picked]) => {
    if (!priceRangesFor(current.type).includes(picked)) {
      range.value = priceRangesFor(current.type)[0]
      return
    }
    const id = ++request
    const key = `${quoteSourceKey(current)}:${picked}`
    const known = read.get(key)
    if (known) history.value = known
    loading.value = !known
    failed.value = false
    try {
      const loaded = await runClientHttp(fetchPriceHistory(current, picked))
      if (loaded) read.set(key, loaded)
      if (id === request && JSON.stringify(loaded) !== JSON.stringify(known)) history.value = loaded
    } catch {
      if (id === request) failed.value = true
    } finally {
      if (id === request) {
        loading.value = false
        settled.value = true
      }
    }
  },
  { immediate: true },
)

const hovered = shallowRef<number | null>(null)
const chart = computed(() => (history.value ? quoteLineChart(history.value) : null))
const change = computed(() =>
  history.value ? quoteRangeChange(history.value, hovered.value ?? undefined) : null,
)
const shownPrice = computed(() => {
  const read = hovered.value === null ? null : chart.value?.readings[hovered.value]
  if (read) return read.value
  return quote.value ? formatQuotePrice(quote.value.price, quote.value.currency) : null
})
// The change follows the chart: over the session for 1D, over the period
// otherwise, and up to the point being read while the chart is explored.
const shownChange = computed(
  () => change.value && { ...change.value, text: `${change.value.text} ${periodWord.value}` },
)
const isTodaysSession = computed(() => {
  const last = history.value?.points.at(-1)
  return last !== undefined && todayISO(new Date(last.t)) === todayISO(today.value)
})
const periodWord = computed(
  () =>
    ({
      '1d': isTodaysSession.value ? 'hoy' : 'en la última sesión',
      '5d': 'en la semana',
      '1mo': 'en el mes',
      '6mo': 'en 6 meses',
      '1y': 'en 12 meses',
      '5y': 'en 5 años',
    })[range.value],
)
const reading = computed(() =>
  hovered.value === null ? null : (chart.value?.readings[hovered.value]?.name ?? null),
)

const TONE_TEXT = { gain: 'text-gain', loss: 'text-loss', neutral: 'text-soft' } as const
const TONE_PILL = {
  gain: 'text-gain bg-gain/8',
  warn: 'text-accent-text bg-accent/12',
  loss: 'text-loss bg-loss/12',
} as const
</script>

<template>
  <div class="gap-sibling grid min-w-0" data-asset-quote>
    <div class="gap-x-group gap-y-item flex flex-wrap items-start justify-between">
      <div class="gap-bond grid min-w-0" aria-live="polite">
        <p class="gap-x-sibling gap-y-bond m-0 flex flex-wrap items-baseline tabular-nums">
          <span
            class="font-display leading-[1.05] font-semibold"
            :class="
              touch
                ? 'basis-full text-[38px] tracking-[-0.02em]'
                : 'text-[clamp(1.5rem,3cqi,2.25rem)] tracking-[-0.03em]'
            "
            data-asset-quote-price
          >
            {{ shownPrice ?? '—' }}
          </span>
          <span v-if="shownChange" class="text-note font-bold" :class="TONE_TEXT[shownChange.tone]">
            {{ shownChange.text }}
          </span>
        </p>
        <p class="text-muted text-note m-0 font-bold tabular-nums">
          <template v-if="typeLabel">{{ typeLabel }} · </template>
          <template v-if="reading">{{ reading }}</template>
          <template v-else-if="quote?.dataType === 'eod'">
            Valor liquidativo del {{ formatShortDate(quote.timestamp.slice(0, 10)) }}
          </template>
          <template v-else-if="quote">Precio de {{ formatStamp(quote.timestamp) }}</template>
          <template v-else>Sin precio por ahora</template>
        </p>
      </div>
      <span
        v-if="status !== QUOTE_STATUS.fresh"
        class="rounded-pill px-sibling py-bond text-[12px] font-extrabold"
        :class="TONE_PILL[status.tone]"
        data-asset-quote-status
      >
        {{ status.label }}
      </span>
    </div>

    <div
      class="bg-panel2 rounded-pill gap-bond p-bond flex"
      :class="touch ? 'w-full' : 'w-fit'"
      role="group"
      aria-label="Periodo de la gráfica"
    >
      <button
        v-for="option in ranges"
        :key="option"
        type="button"
        :aria-pressed="range === option"
        class="rounded-pill outline-accent px-group min-h-9 flex-1 text-sm font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.97] pointer-coarse:min-h-11"
        :class="
          range === option ? 'bg-sel-bg text-sel-text' : 'text-soft pointer-fine:hover:text-text'
        "
        @click="range = option"
      >
        {{ PRICE_RANGE_LABELS[option] }}
      </button>
    </div>

    <NeonLineChart
      v-if="chart?.line"
      v-model:active="hovered"
      :chart="chart"
      :compact="touch"
      :hold-to-explore="touch"
      tone="accent"
      :class="[touch ? 'min-h-56' : 'min-h-72', loading && 'opacity-50']"
    />
    <p
      v-else
      class="text-muted text-note m-0 content-center text-center font-semibold"
      :class="settled ? 'min-h-24' : touch ? 'min-h-56' : 'min-h-72'"
    >
      {{
        loading
          ? 'Cargando la gráfica…'
          : failed
            ? 'No se pudo cargar la gráfica.'
            : 'Sin datos para este periodo.'
      }}
    </p>
  </div>
</template>
