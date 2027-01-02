<script setup lang="ts">
import { nextTick, onMounted, ref, useTemplateRef } from 'vue'

import { useReportDialogTrigger } from '../../composables/useReportDialogTrigger'
import { useSectionNavigation } from '../../composables/useSectionNavigation'
import { useReportsStore } from '../../stores/reports'
import { useReportDiagnostic } from '../reports/use-report-diagnostic'
import NeonReportPicker from './NeonReportPicker.vue'

// «Reportar» of the desktop frame, at the bottom right. On the mobile frame the
// «Más» sheet starts it instead. The news of a report are not here: they are on
// the user menu, next to «Tus reportes».
const picking = ref(false)
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const reportsStore = useReportsStore()
const { capture } = useReportDiagnostic()
const { navigateToReports } = useSectionNavigation()

useReportDialogTrigger(() => {
  picking.value = true
})

// The store starts here, once per app: no polling, no intervals.
onMounted(() => {
  void reportsStore.refresh()
})

async function close(): Promise<void> {
  picking.value = false
  await nextTick()
  const button = trigger.value?.getClientRects().length
    ? trigger.value
    : document.querySelector<HTMLElement>('[data-mobile-more-trigger]')
  button?.focus()
}

async function view(issueNumber: number): Promise<void> {
  await close()
  navigateToReports(issueNumber)
}
</script>

<template>
  <button
    v-show="!picking"
    id="global-report-trigger"
    ref="trigger"
    type="button"
    class="bg-panel border-ctrl-line text-text shadow-float outline-accent rounded-pill gap-item px-group inset-e-card inset-be-card frame:inline-flex fixed z-45 hidden min-h-11 items-center border text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
    @click="picking = true"
  >
    <svg
      class="size-5 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path
        d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4M12 9v6M9 12h6"
      />
    </svg>
    Reportar
  </button>

  <NeonReportPicker v-if="picking" :capture="capture" @close="close" @view="view" />
</template>
