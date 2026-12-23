<script setup lang="ts">
import { computed, shallowRef } from 'vue'

import NeonLineChart from '../../ui/NeonLineChart.vue'
import type { AccountChart } from './asset-view-model'

// The evolution of an account that doesn't hold a single instrument (#570):
// what it is worth month by month against what went in (dashed). The key under
// the title doubles as the reading: it takes the figures of the point being
// explored. On the desktop the figures of today are in the position beside it,
// so at rest the key carries none; `touch` (mobile) opens with the value in big.
const props = withDefaults(defineProps<{ chart: AccountChart; touch?: boolean }>(), {
  touch: false,
})

const active = shallowRef<number | null>(null)
const reading = computed(() => {
  const index = active.value
  return index === null
    ? null
    : { ...props.chart.readings[index], invested: props.chart.invested[index] }
})
</script>

<template>
  <div class="gap-sibling grid min-w-0" data-account-chart>
    <p
      v-if="touch"
      class="font-display m-0 text-[38px] leading-[1.1] font-semibold tracking-[-0.02em] tabular-nums"
      data-account-chart-value
    >
      {{ (reading ?? chart.readings.at(-1))?.value }}
    </p>
    <p
      class="text-muted text-note gap-x-card gap-y-bond m-0 flex min-h-[1.6em] flex-wrap items-center font-bold tabular-nums"
      aria-hidden="true"
      data-account-chart-key
    >
      <span class="gap-item inline-flex items-center">
        <span class="border-accent-bright w-4 border-t-2"></span>
        Valor
        <span v-if="reading && !touch" class="text-text">{{ reading.value }}</span>
      </span>
      <span class="gap-item inline-flex items-center">
        <span class="border-faint w-4 border-t border-dashed"></span>
        Has puesto
        <span v-if="reading" class="text-text">{{ reading.invested }}</span>
      </span>
    </p>
    <NeonLineChart
      v-model:active="active"
      :chart="chart"
      :compact="touch"
      :hold-to-explore="touch"
      :class="touch ? 'min-h-56' : 'min-h-72'"
    />
  </div>
</template>
