<script setup lang="ts">
import NeonCard from '../../ui/NeonCard.vue'
import type { MixSegment, MixTone } from './view-model'

// «Dónde está»: what each asset weighs, one line per asset with its bar.
defineProps<{ segments: MixSegment[]; label: string }>()

const TONE_CLASS: Record<MixTone, string> = {
  lilac: 'bg-lilac',
  lilac2: 'bg-lilac2',
  lilac3: 'bg-lilac3',
  peach: 'bg-peach',
}
</script>

<template>
  <NeonCard data-report-block="wealth-mix" title="Dónde está" title-id="wealth-mix-title">
    <ul v-if="segments.length" role="list" :aria-label="label" class="grid min-w-0">
      <li
        v-for="segment in segments"
        :key="segment.name"
        class="border-line gap-x-sibling grid min-h-13 min-w-0 grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_3rem] items-center not-first:border-t"
      >
        <span class="truncate text-[16px] font-bold">{{ segment.name }}</span>
        <span class="bg-line rounded-pill h-1.5" aria-hidden="true">
          <span
            class="rounded-pill block h-full"
            :class="TONE_CLASS[segment.tone]"
            :style="{ inlineSize: `${segment.weight * 100}%` }"
          ></span>
        </span>
        <span
          class="font-display text-soft text-end text-[14px] font-semibold whitespace-nowrap tabular-nums"
          >{{ segment.pct }}</span
        >
      </li>
    </ul>
    <p v-else class="text-muted text-note">Todavía no tienes activos con saldo.</p>
  </NeonCard>
</template>
