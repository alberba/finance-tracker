<script setup lang="ts">
import { computed } from 'vue'

import { useAccountRequirement } from '../../composables/useAccountRequirement'
import { useEntrySheet } from '../../composables/useEntrySheet'
import { useUiStore } from '../../stores/ui'
import { useEntryShortcut } from './use-entry-shortcut'

const uiStore = useUiStore()
const { needsAccount } = useAccountRequirement()
const { open, openEntrySheet } = useEntrySheet()
const available = computed(
  () =>
    !needsAccount.value &&
    !open.value &&
    !uiStore.setupOpen &&
    !uiStore.tourOpen &&
    uiStore.page === 'section' &&
    (uiStore.ui.activeSection === 'dashboard' || uiStore.ui.activeSection === 'transactions'),
)
const modifier = useEntryShortcut(() => available.value, openFromShortcut)

function openFromShortcut(): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>(
    ':is([data-dashboard-apuntar], [data-transactions-apuntar], [data-fab-apuntar]):enabled',
  )
  const trigger = Array.from(buttons).find((button) => button.getClientRects().length > 0)
  openEntrySheet(trigger)
}
</script>

<template>
  <div
    aria-live="polite"
    aria-atomic="true"
    class="frame:inset-be-20 pointer-events-none fixed inset-e-4 inset-be-[calc(96px+env(safe-area-inset-bottom))] z-40"
  >
    <div
      v-if="available && modifier"
      data-entry-shortcut
      class="bg-panel text-text border-line rounded-field shadow-float flex items-center gap-2 border px-3 py-2 text-sm font-bold"
    >
      Nuevo movimiento
      <kbd
        class="bg-panel2 text-soft rounded-lg px-2 py-1 font-sans text-xs"
        :aria-label="modifier === '⌘' ? 'Comando más Intro' : 'Control más Intro'"
      >
        {{ modifier }} + Intro
      </kbd>
    </div>
  </div>
</template>
