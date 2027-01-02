<script setup lang="ts">
import type { ReportSign } from './view-model'

// The state of a report in one mark (DESIGN.md, Tus reportes): a dot when there is
// something new, a ring while it is open, a tick when it was solved, a cross when it was
// turned down. The words are its tooltip and what a screen reader says.
defineProps<{ sign: ReportSign; label: string }>()

const DOT: Partial<Record<ReportSign, string>> = {
  new: 'bg-accent',
  open: 'border-muted border-2',
  closed: 'bg-muted',
}
</script>

<template>
  <span class="grid size-6 shrink-0 place-items-center" :title="label">
    <span v-if="DOT[sign]" class="size-2.5 rounded-full" :class="DOT[sign]"></span>
    <svg
      v-else
      class="size-5"
      :class="sign === 'done' ? 'text-gain' : 'text-muted'"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path :d="sign === 'done' ? 'M5 12.5l4.5 4.5L19 7.5' : 'M7 7l10 10M17 7L7 17'" />
    </svg>
    <span class="sr-only">{{ label }}</span>
  </span>
</template>
