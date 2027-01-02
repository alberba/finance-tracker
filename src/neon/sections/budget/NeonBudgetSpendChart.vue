<script setup lang="ts">
import { computed } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import NeonCents from './NeonCents.vue'
import { chartLabel, deltaText, polyline, type SpendChart } from './month-view-model'

// «Gastado en octubre»: the month's expenses added up day by day, against the
// month before (grey) when the year has one, with today marked on both lines.
// `bare` is the mobile composition: no card, a shorter chart and a smaller figure.
const props = defineProps<{
  chart: SpendChart
  /** «octubre», or «diciembre 2024» in another year. */
  month: string
  day: number
  bare?: boolean
}>()

const { formatMoney, currency } = useMoneyFormatter()

const monthTitle = computed(
  () => `${props.chart.monthName.charAt(0).toUpperCase()}${props.chart.monthName.slice(1)}`,
)
const previousTitle = computed(() => {
  const name = props.chart.previous?.name ?? ''
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`
})
</script>

<template>
  <section
    data-report-block="budget-spent"
    aria-labelledby="budget-spent-title"
    :class="
      bare
        ? 'gap-group grid min-w-0'
        : 'bg-panel border-line gap-group p-card grid min-w-0 rounded-[22px] border'
    "
  >
    <div class="gap-x-card gap-y-sibling flex flex-wrap items-end justify-between">
      <div class="gap-bond grid min-w-0">
        <h2 id="budget-spent-title" class="text-[18px] font-extrabold">Gastado en {{ month }}</h2>
        <span
          :class="
            bare
              ? 'text-[34px] @max-[16rem]:text-[min(34px,12.5cqi)]'
              : 'text-[clamp(34px,3.4cqi,44px)]'
          "
          class="font-display leading-none font-semibold tracking-[-0.04em]"
        >
          <NeonCents :text="formatMoney(chart.total)" />
        </span>
        <span
          v-if="chart.delta !== null && chart.previous"
          class="text-[14px] font-extrabold"
          :class="chart.delta > 0.005 ? 'text-loss' : 'text-gain'"
        >
          {{ deltaText(chart.delta, chart.previous.name, day, currency) }}
        </span>
      </div>
      <ul class="gap-x-card gap-y-item flex flex-wrap" aria-hidden="true">
        <li class="text-soft gap-item inline-flex items-center text-[13px] font-bold">
          <span class="bg-accent h-[3px] w-4 rounded-[2px]"></span>{{ monthTitle }}
        </li>
        <li
          v-if="chart.previous"
          class="text-soft gap-item inline-flex items-center text-[13px] font-bold"
        >
          <span class="bg-neutral-bar h-[3px] w-4 rounded-[2px]"></span>{{ previousTitle }}
        </li>
      </ul>
    </div>
    <div class="gap-item grid">
      <div
        role="img"
        :aria-label="chartLabel(chart, day, currency)"
        :class="bare ? 'h-[150px]' : 'h-[200px]'"
        class="border-grid relative border-b"
      >
        <span
          class="border-line absolute inset-y-0 border-s border-dashed"
          :style="{ insetInlineStart: `${chart.todayLeft}%` }"
          aria-hidden="true"
        ></span>
        <svg
          viewBox="0 0 300 100"
          preserveAspectRatio="none"
          aria-hidden="true"
          class="absolute inset-0 size-full overflow-visible"
        >
          <polyline
            v-if="chart.previous"
            class="stroke-neutral-bar"
            :points="polyline(chart.previous.points)"
            fill="none"
            stroke-width="2"
            stroke-linejoin="round"
            stroke-linecap="round"
            vector-effect="non-scaling-stroke"
          />
          <polyline
            class="stroke-accent"
            :points="polyline(chart.points)"
            fill="none"
            stroke-width="2.5"
            stroke-linejoin="round"
            stroke-linecap="round"
            vector-effect="non-scaling-stroke"
          />
        </svg>
        <span
          v-if="chart.previousBottom !== null"
          class="border-neutral-bar bg-panel absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2"
          :style="{
            insetInlineStart: `${chart.todayLeft}%`,
            insetBlockEnd: `${chart.previousBottom}%`,
          }"
          aria-hidden="true"
        ></span>
        <span
          v-if="day > 0"
          class="bg-accent ring-panel absolute size-3 -translate-x-1/2 translate-y-1/2 rounded-full ring-4"
          :style="{
            insetInlineStart: `${chart.todayLeft}%`,
            insetBlockEnd: `${chart.todayBottom}%`,
          }"
          aria-hidden="true"
        ></span>
      </div>
      <div class="relative h-[18px]" aria-hidden="true">
        <span
          v-for="tick in chart.ticks"
          :key="tick.day"
          class="absolute text-[12px] font-bold"
          :class="[
            tick.today ? 'text-text' : 'text-muted',
            tick.day === 1 ? '' : '-translate-x-1/2',
          ]"
          :style="{ insetInlineStart: `${tick.left}%` }"
        >
          {{ tick.day }}
        </span>
      </div>
    </div>
  </section>
</template>
