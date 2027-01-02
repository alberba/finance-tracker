<script setup lang="ts">
import type { InstrumentRow } from './cover-groups'
import NeonProgressBar from '../../ui/NeonProgressBar.vue'
import { TONE_TEXT } from './view-model'

// The five cells of an instrument's row on the cover (by instrument or by
// type): name with its type (unless its heading already says it), weight as a bar, value, result, and in
// how many accounts it is held. The row that holds them is the grid and the click target; the
// name is the button keyboards and screen readers use.
withDefaults(defineProps<{ row: InstrumentRow; showType?: boolean }>(), { showType: false })
const emit = defineEmits<{ open: [] }>()
</script>

<template>
  <button
    type="button"
    class="text-text outline-accent gap-bond flex min-w-0 flex-col items-start text-start focus-visible:outline-2 focus-visible:outline-offset-4"
    :aria-label="row.openLabel"
    @click.stop="emit('open')"
  >
    <span class="text-row line-clamp-2 font-bold wrap-anywhere">{{ row.name }}</span>
    <span v-if="showType" class="text-muted text-note font-bold">{{ row.typeLabel }}</span>
  </button>
  <span class="gap-item flex min-w-0 items-center">
    <NeonProgressBar class="min-w-0 flex-1" :value="row.weightPct" />
    <span class="text-muted text-note min-w-[3.25rem] text-end font-bold tabular-nums">
      {{ row.weight }}<span class="sr-only"> del total</span>
    </span>
  </span>

  <span class="gap-bond flex min-w-0 flex-col items-end text-end wrap-anywhere">
    <span class="font-display text-figure-row font-semibold tabular-nums">{{ row.value }}</span>
    <span
      v-if="row.estimated"
      class="text-muted text-note font-bold"
      title="Sin cotización o sin tipo de cambio: el valor es una estimación"
    >
      sin precio
    </span>
  </span>
  <span class="gap-bond flex min-w-0 flex-col items-end text-end wrap-anywhere">
    <span
      class="font-display text-figure-row font-semibold tabular-nums"
      :class="TONE_TEXT[row.tone]"
    >
      {{ row.gain }}
    </span>
    <span class="text-note font-extrabold tabular-nums" :class="TONE_TEXT[row.tone]">
      {{ row.ret }}
    </span>
  </span>
  <span class="text-soft text-note min-w-0 text-end font-bold wrap-anywhere tabular-nums">
    {{ row.holdings }}
  </span>
</template>
