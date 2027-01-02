<script setup lang="ts">
import { useScreenDiagnostic } from '../../reports/use-report-diagnostic'
import { diagnosePositions } from './position-diagnostic'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'

import { useEntrySheet } from '../../../composables/useEntrySheet'
import { useStoredChoice } from '../../../composables/useStoredChoice'
import {
  BENCHMARKS,
  cumulativeReturn,
  DEFAULT_BENCHMARK,
  findBenchmark,
  sameMoneyInIndex,
} from '../../../domain/investment/benchmarks'
import { twrSeries, twrStart } from '../../../domain/investment/contributions'
import { formatAsOf, formatSignedMoney } from '../../../lib/format'
import { recallCloses, rememberCloses } from '../../../lib/client/market-memory'
import { runClientHttp } from '../../../lib/client/runtime'
import { fetchBenchmarkCloses } from '../../../services/market-api'
import { useLiveQuotes } from '../../../composables/useLiveQuotes'
import { useMediaQuery } from '../../../composables/useMediaQuery'
import { useToday } from '../../../composables/useToday'
import { summarizeQuoteStatus } from '../../../domain/investment/quote-status'
import {
  buildInvestmentDashboardViewModel,
  type ReturnMode,
} from '../../../domain/investment/view-model'
import { todayISO } from '../../../scripts/utils'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useInvestmentStore } from '../../../stores/investment'
import { useMarketStore } from '../../../stores/market'
import { useSyncStore } from '../../../stores/sync'
import { useUiStore } from '../../../stores/ui'
import NeonBarTitle from '../../ui/NeonBarTitle.vue'
import NeonButton from '../../ui/NeonButton.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import { FRAME_QUERY } from '../../ui/sheet-drag'
import { assetDetail } from './asset-view-model'
import { instrumentDetail } from './instrument-view-model'
import { startPage, useAssetRoute } from './asset-route'
import { coverList } from './cover-groups'
import { useInvestmentGroupingStore } from './grouping-store'
import NeonInvestmentAsset from './NeonInvestmentAsset.vue'
import NeonInvestmentAssetMobile from './NeonInvestmentAssetMobile.vue'
import NeonInvestmentAttention from './NeonInvestmentAttention.vue'
import NeonInvestmentCards from './NeonInvestmentCards.vue'
import NeonInvestmentInstrument from './NeonInvestmentInstrument.vue'
import NeonInvestmentChart from './NeonInvestmentChart.vue'
import NeonInvestmentMobile from './NeonInvestmentMobile.vue'
import NeonInvestmentAccounts from './NeonInvestmentAccounts.vue'
import NeonInvestmentRecurring from './NeonInvestmentRecurring.vue'
import NeonInvestmentScore from './NeonInvestmentScore.vue'
import { splitNotice } from './split-notice'
import { useAccountEvolution, useInstrumentCloses } from './use-account-evolution'
import {
  CHART_HEIGHT,
  CHART_WIDTH,
  compactChart,
  coverCards,
  dropRows,
  feeRows,
  leadFigure,
  maxDrawdown,
  periodFigures,
  periodOptions,
  portfolioChart,
  quoteNotice,
  returnText,
  scoreCaption,
  signedPct,
  sortKeyFor,
  toneOf,
  type SortDirection,
  type SortKey,
} from './view-model'

// Inversión (artboard «Inversión · 2560 px», #437): the
// cover. How the portfolio did in the period, simple or TWR; its evolution
// against what went in; each position, which opens its detail; the worst fall
// and the fees, when there are any. The header says how fresh the quotes are, and warns when some
// are late. Return mode and month are the investment store's.
//
// A position opens its detail, a history entry of its own at
// `/inversion?activo=<id>`: the arrow and the browser's back button both return
// to the cover. From an account's positions, each instrument opens its own
// detail at `/inversion?instrumento=<id>` (#561, NeonInvestmentInstrument, the
// same on both frames): back returns to the account. On the desktop frame that is NeonInvestmentAsset (artboard
// «Inversión · detalle de activo (VWCE) · 2560 px», #439); on the mobile frame,
// NeonInvestmentAssetMobile (the same artboard, «móvil · Pixel 10», #440), from
// the same view model, with its movements as a second entry.
//
// The mobile frame gets its own composition (NeonInvestmentMobile, artboard
// «Inversión · móvil · Pixel 10», #438) from the same view model: there
// «Nueva operación» is the frame's «Apuntar» button and the positions live in
// a draggable sheet. Which one shows follows the frame's own media query, as
// in the dashboard.
const props = withDefaults(defineProps<{ isActive?: boolean }>(), { isActive: false })

const financialStateStore = useFinancialStateStore()
const investmentStore = useInvestmentStore()
const marketStore = useMarketStore()
const syncStore = useSyncStore()
const ui = useUiStore().ui
const { dashboardViewModel: vm } = storeToRefs(investmentStore)
const { openEntrySheet, openInvestmentEntry } = useEntrySheet()
useLiveQuotes()

const state = computed(() => financialStateStore.state)
const method = computed(() => ui.investmentReturnMode as ReturnMode)
const month = computed(() => ui.investmentMonth)

// The worst fall is measured on the TWR index and priced on the portfolio's
// own value, whichever return the strip shows.
const twr = computed(() => twrSeries(state.value, month.value, marketStore.investmentToday))
const simpleVm = computed(() =>
  method.value === 'simple'
    ? vm.value
    : buildInvestmentDashboardViewModel(
        state.value,
        month.value,
        'simple',
        marketStore.investmentToday,
      ),
)
const drawdown = computed(() => maxDrawdown(twr.value))
// Today's return under each method, for the mobile cover's method menu.
const returns = computed(() => {
  const { displayReturn: simple, investedCapital } = simpleVm.value
  const timed = twr.value.at(-1) ?? 0
  return {
    simple: { text: returnText(simple, investedCapital), tone: toneOf(simple) },
    twr: { text: signedPct(timed), tone: toneOf(timed) },
  }
})

const today = useToday()
const periods = computed(() => periodOptions(state.value.year, today.value))
const when = computed(() => formatAsOf(vm.value.asOf, todayISO(today.value)))
const figures = computed(() => {
  const [result, value, invested] = periodFigures(vm.value, method.value, {
    when: when.value,
    twr: twr.value.at(-1) ?? 0,
  })
  return { result, value, invested }
})
// The index the chart compares the portfolio with, remembered on this device,
// and its month closes for the year (empty if it fails: the chart then shows
// the portfolio alone). The closes this device last saw draw at once and the
// provider's replace them if they changed. While another index loads for the
// first time, the chart keeps the one it has, so it changes once instead of
// losing a line and gaining it back.
const benchmarkId = useStoredChoice(
  'neon-investment-benchmark',
  BENCHMARKS.map((benchmark) => benchmark.id),
  DEFAULT_BENCHMARK,
)
const sameCloses = (left: number[], right: number[]) =>
  left.length === right.length && left.every((close, index) => close === right[index])
const loadedBenchmark = shallowRef<{ id: string; year: number; closes: number[] } | null>(null)
watch(
  [benchmarkId, () => state.value.year],
  async ([id, year]) => {
    const { userId } = syncStore
    const key = `${id}:${year}`
    const remembered = recallCloses(userId, key)
    if (remembered) loadedBenchmark.value = { id, year, closes: remembered }
    let closes = remembered ?? []
    try {
      closes = await runClientHttp(fetchBenchmarkCloses(id, year))
      rememberCloses(userId, key, closes)
    } catch {
      // No fresh index: the remembered one stays or, without it, the portfolio on its own.
    }
    if (id !== benchmarkId.value || year !== state.value.year) return
    if (remembered && sameCloses(remembered, closes)) return
    loadedBenchmark.value = { id, year, closes }
  },
  { immediate: true },
)
const benchmarkCloses = computed(() =>
  loadedBenchmark.value?.year === state.value.year ? loadedBenchmark.value.closes : [],
)
const benchmarkLoading = computed(
  () =>
    loadedBenchmark.value?.id !== benchmarkId.value ||
    loadedBenchmark.value?.year !== state.value.year,
)
// The chart waits a moment for its index before drawing, so the line doesn't
// draw itself on one scale and jump to another when the index lands.
const BENCHMARK_WAIT_MS = 400
const waited = ref(false)
const waitTimer = setTimeout(() => (waited.value = true), BENCHMARK_WAIT_MS)
const chartReady = computed(() => waited.value || loadedBenchmark.value !== null)
// In euros, what the same money would be worth in the index; in TWR, the
// index's own cumulative return since the portfolio had money in. Both on the chart's points.
const benchmarkSeries = computed(() => {
  const closes = benchmarkCloses.value
  if (method.value === 'simple') {
    const [value, invested] = vm.value.valueSeries
    return sameMoneyInIndex(value.values, invested.values, closes)
  }
  const start = twrStart(state.value, marketStore.investmentToday)
  return cumulativeReturn(closes, start).slice(0, twr.value.length)
})
const benchmark = computed(() => {
  const found = loadedBenchmark.value && findBenchmark(loadedBenchmark.value.id)
  return found && benchmarkSeries.value.length > 1
    ? { name: found.name, values: benchmarkSeries.value }
    : null
})
const difference = computed(() => {
  const theirs = benchmarkSeries.value
  const mine = method.value === 'simple' ? vm.value.valueSeries[0].values : twr.value
  if (theirs.length < 2 || theirs.length !== mine.length) return null
  const gap = mine[mine.length - 1] - theirs[theirs.length - 1]
  return {
    text:
      method.value === 'simple'
        ? formatSignedMoney(gap, vm.value.currency)
        : signedPct(gap).replace(/\s%$/, '\u00a0pt'),
    // As it reads: «0,0 pt» neither wins nor loses.
    tone: toneOf(method.value === 'simple' ? gap : Math.round(gap * 10) / 10),
  }
})
// Over the chart: the return, with what it is on (simple) or what the
// portfolio is worth (TWR, whose chart has no euros).
const score = computed(() => {
  const { result, value } = figures.value
  return {
    value: result.value,
    caption:
      method.value === 'simple'
        ? scoreCaption(vm.value.gain, vm.value.investedCapital, vm.value.currency)
        : `TWR · vale ${value.value}`,
    tone: result.tone,
  }
})
const chart = computed(() =>
  portfolioChart(vm.value, method.value, twr.value, drawdown.value, benchmark.value, when.value),
)
const compact = computed(() => compactChart(vm.value, method.value, twr.value, when.value))
const leadAt = (index: number | null) =>
  leadFigure(vm.value, method.value, twr.value, state.value.year, index)
const desktopFrame = useMediaQuery(FRAME_QUERY)
// Neither cover has a month picker: both always read up to today.
watch(
  periods,
  (options) => {
    const latest = options.at(-1)?.value
    if (latest !== undefined && month.value !== latest) investmentStore.setMonth(latest)
  },
  { immediate: true },
)
const notice = computed(() => quoteNotice(summarizeQuoteStatus(marketStore.valuation.instruments)))
const empty = computed(() => vm.value.accounts.length === 0)

// The cover comes in once each time it shows: blocks rise, rows follow. Past
// that, the rows stop animating, so a row that moves (a new sort, a quote that
// changes the weights) moves without coming in again.
const ENTRANCE_MS = 1400
const entering = ref(false)
let entranceTimer: ReturnType<typeof setTimeout> | undefined
watch(
  () => props.isActive,
  (active) => {
    clearTimeout(entranceTimer)
    entering.value = active
    if (active) entranceTimer = setTimeout(() => (entering.value = false), ENTRANCE_MS)
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  clearTimeout(entranceTimer)
  clearTimeout(waitTimer)
})

const groupingStore = useInvestmentGroupingStore()
const grouping = computed(() => groupingStore.grouping)
const sortKey = ref<SortKey>('weight')
const sortDirection = ref<SortDirection>('desc')
const list = computed(() =>
  coverList(
    grouping.value,
    { vm: vm.value },
    { key: sortKey.value, direction: sortDirection.value },
  ),
)

// A row opens the account, or the instrument for the other two groupings.
function openRow(id: string): void {
  if (grouping.value === 'account') route.open(id)
  else route.openInstrument(id)
}

const cards = computed(() =>
  coverCards(
    dropRows(drawdown.value, simpleVm.value.valueSeries[0].values, vm.value.currency),
    feeRows(state.value, month.value, vm.value.investedCapital),
    state.value.year,
  ),
)

const route = useAssetRoute()

const { evolution, closes: accountCloses } = useAccountEvolution({
  state,
  month,
  accountId: route.selected,
  positions: computed(() => vm.value.positions),
  today: computed(() => marketStore.investmentToday),
})
const asset = computed(() =>
  route.selected.value
    ? assetDetail(state.value, vm.value, route.selected.value, {
        evolution: evolution.value,
        when: when.value,
      })
    : null,
)

const instrument = computed(() =>
  route.instrument.value ? instrumentDetail(state.value, vm.value, route.instrument.value) : null,
)

// A split of what the open detail holds, until its owner has reviewed it.
const instrumentCloses = useInstrumentCloses(state, route.instrument)
const split = computed(() => {
  const instrumentId = route.instrument.value
  return splitNotice(
    state.value,
    vm.value.positions.filter((position) =>
      instrumentId
        ? position.instrumentId === instrumentId
        : position.accountId === route.selected.value,
    ),
    instrumentId ? instrumentCloses.value : accountCloses.value,
    marketStore.investmentToday.date,
  )
})

useScreenDiagnostic('investment', () => ({
  subview: route.selected.value
    ? route.movements.value
      ? 'asset-movements'
      : 'asset'
    : 'positions',
  year: state.value.year,
  month: month.value,
  options: [method.value, sortKey.value, sortDirection.value],
  checks: diagnosePositions(
    state.value,
    month.value,
    vm.value.accounts.map((row) => row.id),
    route.selected.value,
  ),
}))

// Opening or leaving the detail, or its movements, starts a new page.
// One source each: a single getter returning them all would also fire on every new price.
watch(
  [
    () => asset.value?.id ?? null,
    () => instrument.value?.id ?? null,
    () => route.movements.value && !desktopFrame.value,
  ],
  async () => {
    await nextTick()
    if (props.isActive) startPage('investment-title')
  },
)
// Leaving the section takes its detail with it; the URL has already moved on.
watch(
  () => props.isActive,
  (active) => {
    if (!active) route.reset()
  },
)

function sortBy(key: SortKey, direction: SortDirection): void {
  sortKey.value = key
  sortDirection.value = direction
}
</script>

<template>
  <section
    v-show="isActive"
    id="investment"
    class="gap-card @container grid min-w-0 content-start"
    aria-labelledby="investment-title"
  >
    <NeonBarTitle v-if="isActive && !desktopFrame && !asset && !instrument" title="Inversión" />
    <NeonInvestmentInstrument
      v-if="instrument"
      :detail="instrument"
      :split="split"
      :touch="!desktopFrame"
      @back="route.closeInstrument"
    />
    <NeonInvestmentAssetMobile
      v-else-if="!desktopFrame && asset"
      :detail="asset"
      :split="split"
      :movements="route.movements.value"
      @back="route.close"
      @open-instrument="route.openInstrument"
      @open-movements="route.openMovements"
      @close-movements="route.closeMovements"
      @buy="openInvestmentEntry({ side: 'buy', ...asset.entry }, $event)"
      @sell="openInvestmentEntry({ side: 'sell', ...asset.entry }, $event)"
    />

    <NeonInvestmentMobile
      v-else-if="!desktopFrame"
      :empty="empty"
      :notice="notice"
      :value-label="figures.value.label"
      :lead-at="leadAt"
      :chart="compact"
      :method="method"
      :returns="returns"
      :list="list"
      :cards="cards.cards"
      :quiet="cards.quiet"
      :entering="entering"
      @open="openRow"
      @group="groupingStore.setGrouping"
      @method="investmentStore.setReturnMode"
    />

    <NeonInvestmentAsset
      v-else-if="asset"
      :detail="asset"
      :split="split"
      @back="route.close"
      @open-instrument="route.openInstrument"
      @buy="openInvestmentEntry({ side: 'buy', ...asset.entry }, $event)"
      @sell="openInvestmentEntry({ side: 'sell', ...asset.entry }, $event)"
    />

    <template v-else>
      <header
        class="motion-safe:animate-rise mbe-sibling gap-x-card gap-y-sibling flex flex-wrap items-center justify-between"
      >
        <div class="gap-item grid min-w-0">
          <h1
            id="investment-title"
            tabindex="-1"
            class="font-display text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
          >
            Inversión
          </h1>
          <p
            v-if="notice"
            class="text-note gap-item m-0 inline-flex items-center font-bold"
            :class="notice.late ? 'text-soft' : 'text-muted'"
            :role="notice.late ? 'status' : undefined"
            :title="notice.title"
            data-investment-quotes
          >
            <span
              class="size-2 flex-none rounded-full"
              :class="notice.late ? 'bg-peach' : 'bg-gain'"
              aria-hidden="true"
            ></span>
            {{ notice.text }}
          </p>
          <NeonInvestmentAttention />
        </div>
        <div class="gap-sibling flex flex-wrap items-center">
          <NeonInvestmentRecurring />
          <NeonButton variant="primary" data-investment-apuntar @click="openEntrySheet">
            <svg
              class="size-[18px]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.6"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
            Nueva operación
          </NeonButton>
        </div>
      </header>

      <NeonEmptyState
        v-if="empty"
        class="motion-safe:animate-rise motion-safe:[animation-delay:50ms]"
      >
        Aún no tienes inversiones. Apunta una compra para empezar a seguir tu cartera.
      </NeonEmptyState>

      <template v-else>
        <div class="gap-card grid min-w-0">
          <NeonInvestmentScore
            class="motion-safe:animate-rise motion-safe:[animation-delay:50ms]"
            :result="score"
            :difference="difference"
            :options="BENCHMARKS"
            :selected="benchmarkId"
            :loading="benchmarkLoading"
            :available="benchmark !== null"
            :method="method"
            @select="benchmarkId = $event"
            @method="investmentStore.setReturnMode"
          />
          <NeonInvestmentChart
            v-if="chartReady"
            class="motion-safe:animate-rise motion-safe:[animation-delay:150ms]"
            :chart="chart"
          />
          <div
            v-else
            :style="{ aspectRatio: `${CHART_WIDTH} / ${CHART_HEIGHT}` }"
            aria-hidden="true"
          ></div>
        </div>

        <NeonInvestmentAccounts
          :list="list"
          :sort-key="sortKeyFor(grouping, sortKey)"
          :sort-direction="sortDirection"
          :entering="entering"
          @open="openRow"
          @sort="sortBy"
          @group="groupingStore.setGrouping"
        />

        <NeonInvestmentCards
          class="motion-safe:animate-rise motion-safe:[animation-delay:250ms]"
          :cards="cards.cards"
          :quiet="cards.quiet"
        />
      </template>
    </template>
  </section>
</template>
