<script setup lang="ts">
import { computed } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import NeonFigure from '../../ui/NeonFigure.vue'
import type { MonthTotals } from './view-model'

// The balance of the cover drawn as one bar: cash and investment side by side
// make the assets, the debt is taken off its end (hatched) and a mark stands
// where the net worth lands. The legend under it reads as the sum and ends in
// «= Patrimonio».
const props = defineProps<{ totals: MonthTotals }>()
const { formatMoney } = useMoneyFormatter()

const bar = computed(() => {
  const cash = Math.max(props.totals.cash, 0)
  const investment = Math.max(props.totals.investment, 0)
  const assets = cash + investment
  if (assets <= 0) return null
  const debt = Math.min(Math.max(props.totals.liability, 0) / assets, 1)
  return { cash, investment, debt: debt * 100, mark: (1 - debt) * 100 }
})

const label = computed(
  () =>
    `Activos ${formatMoney(props.totals.cash + props.totals.investment)}; ` +
    `los pasivos restan ${formatMoney(props.totals.liability)}.`,
)
</script>

<template>
  <section
    data-report-block="wealth-balance"
    aria-label="Balance del mes"
    class="border-line gap-group py-card grid border-y"
    data-wealth-equation
  >
    <div v-if="bar" role="img" :aria-label="label" class="gap-bond relative flex h-3.5">
      <span
        v-if="bar.cash"
        class="bg-neutral-bar rounded-pill"
        :style="{ flex: `${bar.cash} 1 0` }"
      ></span>
      <span
        v-if="bar.investment"
        class="bg-soft rounded-pill"
        :style="{ flex: `${bar.investment} 1 0` }"
      ></span>
      <span
        v-if="bar.debt"
        class="border-loss rounded-pill -inset-y-bond absolute inset-e-0 border-[1.5px] border-dashed bg-[repeating-linear-gradient(135deg,color-mix(in_oklch,var(--color-loss)_35%,transparent)_0_3px,transparent_3px_7px)]"
        :style="{ inlineSize: `${bar.debt}%` }"
      ></span>
      <span
        class="border-text -inset-y-item absolute border-s-2"
        :style="{ insetInlineStart: `${bar.mark}%` }"
      ></span>
    </div>

    <div class="gap-x-region gap-y-sibling flex flex-wrap items-end justify-between">
      <p class="text-muted gap-x-region gap-y-item flex flex-wrap items-baseline">
        <span class="whitespace-nowrap">
          <span
            class="bg-neutral-bar me-item inline-block size-2.5 rounded-[3px]"
            aria-hidden="true"
          ></span
          >Efectivo
          <b class="font-display text-text font-semibold tabular-nums">{{
            formatMoney(totals.cash)
          }}</b>
        </span>
        <span class="whitespace-nowrap">
          <span
            class="bg-soft me-item inline-block size-2.5 rounded-[3px]"
            aria-hidden="true"
          ></span
          ><span class="sr-only">más </span>Inversión
          <b class="font-display text-text font-semibold tabular-nums">{{
            formatMoney(totals.investment)
          }}</b>
        </span>
        <span class="whitespace-nowrap">
          <span
            class="border-loss me-item inline-block size-2.5 rounded-[3px] border-[1.5px] border-dashed"
            aria-hidden="true"
          ></span
          ><span class="sr-only">menos </span>Pasivos
          <b class="font-display text-text font-semibold tabular-nums">{{
            formatMoney(totals.liability)
          }}</b>
        </span>
      </p>
      <p class="text-text gap-sibling flex items-baseline">
        <span class="font-display text-muted" aria-hidden="true">=</span>
        <span class="text-block-title font-extrabold">Patrimonio</span>
        <NeonFigure
          :value="formatMoney(totals.net)"
          class="text-[clamp(34px,3.4cqi,44px)] leading-none font-bold tracking-[-0.04em]"
          data-wealth-net
        />
      </p>
    </div>
  </section>
</template>
