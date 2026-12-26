<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'

import { useRecurringStore } from '../../stores/recurring'
import NeonPendingPanel from './NeonPendingPanel.vue'
import { usePendingSheet } from './pending-sheet'

// «Por confirmar» in the top bar of the mobile frame (DESIGN.md, Layout: the
// mobile frame uses bottom sheets for it): the movements still waiting for a
// yes (recurring ones that came due) as a list in a sheet. The dashboard opens
// this same sheet from its figure; on desktop the Dashboard card's «Ver los N
// pendientes» opens the same panel as a side panel
// (src/neon/dashboard/DashboardPendingCard.vue).
const recurringStore = useRecurringStore()
const pending = computed(() => recurringStore.openPendingMovements)
const triggerLabel = computed(() => {
  const count = pending.value.length
  if (count === 0) return 'Por confirmar'
  return `Por confirmar, ${count} ${count === 1 ? 'pendiente' : 'pendientes'}`
})

const { open: listOpen } = usePendingSheet()
const triggerButton = useTemplateRef<HTMLButtonElement>('triggerButton')
</script>

<template>
  <button
    ref="triggerButton"
    type="button"
    class="text-soft outline-accent relative grid size-[48px] place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
    :aria-label="triggerLabel"
    aria-haspopup="dialog"
    :aria-expanded="listOpen"
    data-pending-trigger
    @click="listOpen = true"
  >
    <svg
      class="size-[22px]"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path
        d="M10 6h10M10 12h10M10 18h10M3.5 6l1.5 1.5L7.5 5M3.5 12l1.5 1.5L7.5 11M3.5 18l1.5 1.5L7.5 17"
      />
    </svg>
    <span
      v-if="pending.length"
      class="bg-accent text-on-accent font-display inset-e-bond inset-bs-bond px-bond absolute grid h-[18px] min-w-[18px] place-items-center rounded-full text-[12px] leading-none font-bold"
      aria-hidden="true"
    >
      {{ pending.length }}
    </span>
  </button>

  <NeonPendingPanel v-model:open="listOpen" :return-focus="triggerButton" />
</template>
