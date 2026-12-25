<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import type { Transaction } from '../../../scripts/types'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useStockEventsStore } from '../../../stores/stockevents'
import { useDeletionNotice } from '../../entry/shortfall-text'
import NeonButton from '../../ui/NeonButton.vue'
import { selectionSummary } from '../transactions/registry-view-model'

// The selection bar of an asset's or instrument's movements list: how many
// movements are picked and what they add up to, select them all, or
// delete the selection after confirming. Only delete applies to investment
// operations: changing one movement's account or type needs its operation.
const props = defineProps<{
  selected: readonly Transaction[]
  allSelected: boolean
}>()
const emit = defineEmits<{ selectAll: []; delete: []; done: [] }>()

const financialStateStore = useFinancialStateStore()
useStockEventsStore().prepareReminder()
const summary = computed(() =>
  selectionSummary(props.selected, financialStateStore.currency || 'EUR'),
)
const deletionNotice = useDeletionNotice()
const confirming = ref<{ sum: string; total: number; notice: string } | null>(null)
const deleteLabel = computed(() => {
  const total = confirming.value?.total ?? 0
  return `${total} ${total === 1 ? 'movimiento' : 'movimientos'}`
})

function askDelete(): void {
  confirming.value = {
    sum: summary.value.sum,
    total: props.selected.length,
    notice: deletionNotice(props.selected.map(({ id }) => id)),
  }
}

function confirmDelete(): void {
  confirming.value = null
  emit('delete')
}

watch(
  () => props.selected.length,
  () => {
    confirming.value = null
  },
)
</script>

<template>
  <div
    class="neon-investment-bulk motion-safe:animate-sheet-in bg-panel border-line rounded-card frame:inset-be-group gap-sibling px-card py-sibling sticky inset-be-30 z-10 grid border"
    role="region"
    aria-label="Acciones sobre la selección"
    data-investment-bulk-bar
  >
    <div class="gap-x-group gap-y-item flex flex-wrap items-center justify-between">
      <p class="gap-sibling flex items-baseline" aria-live="polite">
        <span
          :key="summary.count"
          class="motion-safe:animate-swap inline-block text-[15px] font-extrabold"
          data-bulk-count
          >{{ summary.count }}</span
        >
        <span class="font-display text-soft text-[15px] font-semibold tabular-nums">
          {{ summary.sum }}
        </span>
      </p>
      <div class="gap-bond flex flex-wrap items-center">
        <NeonButton :disabled="props.allSelected" @click="emit('selectAll')">
          Seleccionar todo
        </NeonButton>
        <button
          type="button"
          class="border-ctrl-line text-soft outline-accent grid size-11 shrink-0 place-items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.97]"
          aria-label="Terminar la selección"
          @click="emit('done')"
        >
          <svg
            class="size-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
    </div>
    <div
      v-if="confirming"
      class="gap-x-group gap-y-item flex flex-wrap items-center"
      role="alertdialog"
      aria-labelledby="neon-investment-bulk-confirm"
      data-bulk-confirm
    >
      <p id="neon-investment-bulk-confirm" class="text-[15px]">
        <strong class="font-extrabold">¿Eliminar {{ deleteLabel }}?</strong>{{ ' ' }}
        <span class="text-soft">
          {{ confirming.total === 1 ? 'Suma' : 'Suman' }} {{ confirming.sum }}.
          {{ confirming.notice }} No se puede deshacer.
        </span>
      </p>
      <div class="gap-bond ms-auto flex items-center">
        <NeonButton @click="confirming = null">Cancelar</NeonButton>
        <NeonButton danger @click="confirmDelete">Eliminar {{ deleteLabel }}</NeonButton>
      </div>
    </div>
    <div v-else class="gap-bond flex items-center justify-end">
      <NeonButton danger :disabled="!props.selected.length" @click="askDelete">Eliminar</NeonButton>
    </div>
  </div>
</template>

<style scoped>
.neon-investment-bulk {
  box-shadow: 0 16px 34px -14px oklch(0% 0 none / 0.55);
}
</style>
