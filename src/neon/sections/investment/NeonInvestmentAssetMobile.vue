<script setup lang="ts">
import { computed } from 'vue'

import NeonBarDetail from '../../ui/NeonBarDetail.vue'
import { OPERATION_ICONS } from './asset-icons'
import { assetHref, instrumentHref } from './asset-route'
import { type AssetDetail } from './asset-view-model'
import NeonInvestmentAssetPositions from './NeonInvestmentAssetPositions.vue'
import NeonInvestmentAccountChart from './NeonInvestmentAccountChart.vue'
import NeonInvestmentAssetYears from './NeonInvestmentAssetYears.vue'
import NeonInvestmentConversion from './NeonInvestmentConversion.vue'
import NeonInvestmentQuote from './NeonInvestmentQuote.vue'
import NeonInvestmentSplitNotice from './NeonInvestmentSplitNotice.vue'
import type { SplitNotice } from './split-notice'
import { TONE_TEXT } from './view-model'
import { useMarketStore } from '../../../stores/market'

// The detail of an asset in the mobile frame (artboard «Inversión · detalle de
// activo (VWCE) · móvil · Pixel 10», #440), from the same view model as the
// desktop one (NeonInvestmentAsset). The top bar keeps only «‹ VWCE». Two
// screens, each an entry of the history (asset-route):
//
// - The summary: the chart (read with the finger, the mouse or the arrows),
//   «Tu posición», the positions when there are several, and a button that
//   opens the movements.
// - The movements: the units in big figures with «Comprar» and «Vender» under
//   them, and the operations by year in a sheet that runs down to the bottom
//   bar. There the arrow goes back to the summary.
const props = defineProps<{
  detail: AssetDetail
  movements: boolean
  split?: SplitNotice | null
}>()

const emit = defineEmits<{
  back: []
  openInstrument: [instrumentId: string]
  openMovements: []
  closeMovements: []
  buy: [event: MouseEvent]
  sell: [event: MouseEvent]
}>()

// An account that holds one instrument charts its quote; with several or none,
// its own evolution.
const marketStore = useMarketStore()
const instrument = computed(() => {
  const [only, ...others] = props.detail.positions
  return only && !others.length
    ? marketStore.instruments.find((item) => item.id === only.instrumentId)
    : undefined
})

// The provider's code, only when it isn't the symbol itself.
const providerCode = computed(() => {
  const { symbol, quoteSymbol } = instrument.value ?? {}
  return quoteSymbol && quoteSymbol !== symbol ? quoteSymbol : null
})

function onBack(event: MouseEvent): void {
  event.preventDefault()
  if (props.movements) emit('closeMovements')
  else emit('back')
}

// The page's own side padding: the chart and the sheet go over it, edge to edge.
const BLEED = '-mx-gutter'
const ACTIONS = [
  { side: 'buy', label: 'Comprar' },
  { side: 'sell', label: 'Vender' },
] as const

const PRESS =
  'motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]'
</script>

<template>
  <NeonBarDetail
    :label="detail.name"
    :back-href="movements ? assetHref(detail.id) : '/inversion'"
    :back-label="movements ? detail.name : 'Inversión'"
    title-id="investment-title"
    @back="onBack"
  />

  <!-- Both screens are as tall as what is left between the bars, as on the
       cover: the page's top padding is taken back and its bottom one all but,
       so the frame's grid doesn't stretch the top bar. The movements' sheet
       runs down to the bottom bar. -->
  <div
    v-if="!movements"
    class="-mt-gutter -mb-card gap-card pbs-group grid min-h-[calc(100dvh-144px-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] min-w-0 content-start pbe-24"
    data-investment-asset
    data-asset-summary
  >
    <section
      data-report-block="investment-chart"
      class="gap-sibling grid min-w-0"
      :aria-label="instrument ? 'Cotización' : 'Evolución de la cuenta'"
    >
      <template v-if="instrument">
        <p class="gap-x-item -mbe-sibling m-0 flex flex-wrap items-baseline">
          <a
            :href="instrumentHref(instrument.id)"
            class="text-text text-note outline-accent rounded-pill inline-flex min-h-11 items-center justify-self-start font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
            @click.exact.prevent="emit('openInstrument', instrument.id)"
            >{{ instrument.symbol }}</a
          >
          <span v-if="providerCode" class="text-muted text-note font-bold">{{ providerCode }}</span>
        </p>
        <NeonInvestmentQuote :instrument="instrument" touch />
      </template>
      <NeonInvestmentAccountChart v-else :chart="detail.chart" touch />
    </section>

    <section
      data-report-block="investment-positions"
      class="gap-sibling grid min-w-0"
      aria-labelledby="asset-position-title"
    >
      <h2 id="asset-position-title" class="text-block-title m-0 font-extrabold">Tu posición</h2>
      <NeonInvestmentSplitNotice v-if="split" :notice="split" />
      <ul class="m-0 list-none p-0" data-asset-position>
        <li
          v-for="row in detail.position"
          :key="row.label"
          class="border-line gap-x-item gap-y-bond py-sibling flex flex-wrap items-baseline justify-between border-t"
        >
          <span class="text-soft text-row font-bold">{{ row.label }}</span>
          <span
            class="font-display text-figure-row ms-auto font-semibold whitespace-nowrap tabular-nums"
            :class="TONE_TEXT[row.tone]"
          >
            {{ row.value }}
            <span v-if="row.note" class="text-note font-sans font-extrabold">{{ row.note }}</span>
          </span>
        </li>
      </ul>
      <p v-if="detail.only?.estimated" class="text-muted text-meta m-0 font-bold">Valor estimado</p>
      <NeonInvestmentConversion
        v-if="detail.only?.conversion"
        :conversion="detail.only.conversion"
      />
    </section>

    <NeonInvestmentAssetPositions
      v-if="!detail.only && (detail.positions.length || detail.uninstrumented)"
      :positions="detail.positions"
      :uninstrumented="detail.uninstrumented"
      :note="detail.unpricedNote"
      stacked
      @open="emit('openInstrument', $event)"
    />

    <button
      type="button"
      class="bg-panel2 text-text outline-accent rounded-pill text-note gap-sibling px-card flex min-h-11 items-center justify-center font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
      :class="PRESS"
      :aria-label="`Ver tus movimientos: ${detail.count}`"
      data-asset-open-movements
      @click="emit('openMovements')"
    >
      Movimientos
      <svg
        class="size-5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M9 6l6 6-6 6" />
      </svg>
    </button>
  </div>

  <div
    v-else
    class="-mt-gutter -mb-card flex min-h-[calc(100dvh-144px-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] min-w-0 flex-col"
    data-investment-asset
    data-asset-movements-screen
  >
    <div class="gap-item px-group flex flex-col items-center py-12 text-center">
      <span
        class="font-display text-[38px] leading-[1.05] font-bold tracking-[-0.035em] tabular-nums"
        data-asset-units
      >
        {{ detail.units?.count ?? detail.figures[0].value }}
      </span>
      <span class="text-muted text-label tracking-label font-extrabold uppercase">
        {{ detail.units?.word ?? detail.figures[0].label }}
      </span>
      <div class="mbs-card gap-card flex justify-center">
        <button
          v-for="action in ACTIONS"
          :key="action.side"
          type="button"
          class="group outline-accent rounded-tile gap-item grid justify-items-center focus-visible:outline-2 focus-visible:outline-offset-4"
          :class="PRESS"
          @click="action.side === 'buy' ? emit('buy', $event) : emit('sell', $event)"
        >
          <span
            class="grid size-16 place-items-center rounded-full"
            :class="action.side === 'buy' ? 'bg-accent text-on-accent' : 'bg-panel2 text-text'"
          >
            <svg
              class="size-6"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path :d="OPERATION_ICONS[action.side]" />
            </svg>
          </span>
          <span class="text-soft text-[13px] font-extrabold">{{ action.label }}</span>
        </button>
      </div>
    </div>

    <section
      data-report-block="investment-movements"
      class="bg-panel rounded-t-sheet shadow-sheet gap-item px-group pbs-card grid flex-1 content-start pbe-24"
      :class="BLEED"
      aria-labelledby="asset-movements-title"
    >
      <div class="gap-x-group flex flex-wrap items-center justify-between">
        <h2
          id="asset-movements-title"
          class="text-block-title gap-sibling m-0 flex items-baseline font-extrabold"
        >
          Movimientos
          <span class="text-muted text-note font-bold" data-asset-count>{{ detail.count }}</span>
        </h2>
      </div>
      <NeonInvestmentAssetYears :years="detail.years" />
    </section>
  </div>
</template>
