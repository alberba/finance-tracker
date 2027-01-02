<script setup lang="ts">
import { computed } from 'vue'

import NeonDetailHeader from '../../ui/NeonDetailHeader.vue'
import { OPERATION_ICONS } from './asset-icons'
import { instrumentHref } from './asset-route'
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

// The detail of an asset in Inversión (#439), desktop. The header is
// the detail header («‹ VWCE», DESIGN.md): the arrow and the symbol, nothing
// else. Under it two columns of cards: on the main one the quote or the
// account's evolution (the chart reads with the mouse or the arrow keys) and
// the operations by year, with buying and selling; beside it, held in view
// while the list scrolls, the position: what it is worth, its result and its
// figures. The positions are listed only when they say more than that card: an
// account that is all one instrument links to it from its quote.
const props = defineProps<{ detail: AssetDetail; split?: SplitNotice | null }>()

const emit = defineEmits<{
  back: []
  openInstrument: [instrumentId: string]
  buy: [event: MouseEvent]
  sell: [event: MouseEvent]
}>()

// An account that holds one instrument charts its quote; with several or none,
// its own evolution. Each instrument's
// own quote is its own detail's business.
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

const value = computed(() => props.detail.figures.find((figure) => figure.key === 'value'))
const result = computed(() => props.detail.figures.find((figure) => figure.key === 'result'))
const rest = computed(() =>
  props.detail.figures.filter((figure) => figure.key !== 'value' && figure.key !== 'result'),
)

const SIDES = [
  { value: 'buy', label: 'Comprar' },
  { value: 'sell', label: 'Vender' },
] as const

const CARD = 'bg-panel border-line rounded-card grid min-w-0 content-start gap-group border p-card'

function onBack(event: MouseEvent): void {
  event.preventDefault()
  emit('back')
}
</script>

<template>
  <div class="gap-card grid min-w-0 content-start" data-investment-asset>
    <NeonDetailHeader
      class="motion-safe:animate-rise"
      :label="detail.name"
      back-href="/inversion"
      back-label="Inversión"
      title-id="investment-title"
      @back="onBack"
    />

    <div
      class="gap-card grid min-w-0 grid-cols-1 items-start @7xl:grid-cols-[minmax(0,1.85fr)_minmax(320px,1fr)]"
    >
      <div class="gap-card grid min-w-0">
        <section
          v-if="!detail.only && (detail.positions.length || detail.uninstrumented)"
          :class="CARD"
          class="motion-safe:animate-rise motion-safe:[animation-delay:50ms]"
        >
          <NeonInvestmentAssetPositions
            :positions="detail.positions"
            :uninstrumented="detail.uninstrumented"
            :note="detail.unpricedNote"
            @open="emit('openInstrument', $event)"
          />
        </section>

        <section
          data-report-block="investment-chart"
          :class="CARD"
          class="motion-safe:animate-rise motion-safe:[animation-delay:75ms]"
          aria-labelledby="asset-chart-title"
        >
          <header class="gap-sibling flex items-baseline justify-between">
            <h2 id="asset-chart-title" class="text-block-title m-0 font-extrabold">
              <template v-if="instrument">
                Cotización
                <a
                  :href="instrumentHref(instrument.id)"
                  class="text-text text-note outline-accent ms-item rounded-pill font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
                  @click.exact.prevent="emit('openInstrument', instrument.id)"
                  >{{ instrument.symbol }}</a
                >
                <span v-if="providerCode" class="text-muted text-note font-bold">{{
                  providerCode
                }}</span>
              </template>
              <template v-else>Evolución de la cuenta</template>
            </h2>
          </header>

          <NeonInvestmentQuote v-if="instrument" :instrument="instrument" />
          <NeonInvestmentAccountChart v-else :chart="detail.chart" />
        </section>

        <section
          data-report-block="investment-movements"
          :class="CARD"
          class="motion-safe:animate-rise motion-safe:[animation-delay:100ms]"
          aria-labelledby="asset-movements-title"
        >
          <header class="gap-x-card gap-y-sibling flex flex-wrap items-center justify-between">
            <h2
              id="asset-movements-title"
              class="text-block-title gap-sibling m-0 flex items-baseline font-extrabold"
            >
              Movimientos
              <span class="text-muted text-note font-bold" data-asset-count>
                {{ detail.count }}
              </span>
            </h2>
            <div class="gap-item flex items-center">
              <button
                v-for="side in SIDES"
                :key="side.value"
                type="button"
                class="rounded-pill gap-item ps-group pe-group inline-flex min-h-11 items-center text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:active:scale-[0.97]"
                :class="
                  side.value === 'buy'
                    ? 'bg-accent text-on-accent outline-text'
                    : 'bg-panel2 text-text outline-accent'
                "
                @click="side.value === 'buy' ? emit('buy', $event) : emit('sell', $event)"
              >
                <svg
                  class="size-[18px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path :d="OPERATION_ICONS[side.value]" />
                </svg>
                {{ side.label }}
              </button>
            </div>
          </header>

          <NeonInvestmentAssetYears :years="detail.years" />
        </section>
      </div>

      <section
        data-report-block="investment-positions"
        :class="CARD"
        class="motion-safe:animate-rise @7xl:top-card motion-safe:[animation-delay:150ms] @7xl:sticky"
        aria-labelledby="asset-position-title"
        data-asset-figures
      >
        <h2 id="asset-position-title" class="text-block-title m-0 font-extrabold">Tu posición</h2>

        <div v-if="value" class="gap-bond grid" data-asset-figure="value">
          <span class="text-muted text-meta font-bold">{{ value.label }}</span>
          <span
            class="font-display text-[clamp(1.75rem,3.4cqi,2.75rem)] leading-[1.05] font-semibold tracking-[-0.035em] whitespace-nowrap tabular-nums"
          >
            {{ value.value }}
          </span>
          <span
            v-if="result"
            class="font-display gap-x-item flex flex-wrap items-baseline text-[15px] font-semibold tabular-nums"
            :class="TONE_TEXT[result.tone]"
            data-asset-figure="result"
          >
            {{ result.value }}
            <span v-if="result.note">{{ result.note }}</span>
          </span>
          <span v-if="detail.only?.estimated" class="text-muted text-meta font-bold">
            Valor estimado
          </span>
          <NeonInvestmentConversion
            v-if="detail.only?.conversion"
            :conversion="detail.only.conversion"
          />
        </div>

        <NeonInvestmentSplitNotice v-if="split" :notice="split" />

        <dl class="m-0 grid" data-asset-facts>
          <div
            v-for="figure in rest"
            :key="figure.key"
            class="border-line gap-sibling py-sibling flex items-baseline justify-between border-t"
            :data-asset-figure="figure.key"
          >
            <dt class="text-soft text-row font-bold">{{ figure.label }}</dt>
            <dd
              class="font-display text-figure-row m-0 font-semibold whitespace-nowrap tabular-nums"
            >
              {{ figure.value }}
            </dd>
          </div>
          <div
            v-for="fact in detail.facts"
            :key="fact.label"
            class="border-line gap-x-sibling gap-y-bond py-sibling flex flex-wrap items-baseline justify-between border-t"
          >
            <dt class="text-soft text-row font-bold">{{ fact.label }}</dt>
            <dd class="gap-bond m-0 grid min-w-0 justify-items-end">
              <span
                class="font-display text-figure-row font-semibold whitespace-nowrap tabular-nums"
              >
                {{ fact.value }}
              </span>
              <span
                v-if="fact.note"
                class="text-note font-extrabold tabular-nums"
                :class="TONE_TEXT[fact.tone]"
              >
                {{ fact.note }}
              </span>
            </dd>
          </div>
        </dl>
      </section>
    </div>
  </div>
</template>
