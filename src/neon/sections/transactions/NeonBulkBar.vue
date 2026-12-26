<script setup lang="ts">
import { computed, nextTick, reactive, ref, useTemplateRef, watch } from 'vue'

import { isProviderGoverned } from '../../../domain/transactions/provenance'
import { recoverFocus } from '../../../lib/client/focus'
import type { TransactionType } from '../../../scripts/types'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMovementsStore } from '../../../stores/movements'
import { useStockEventsStore } from '../../../stores/stockevents'
import { useDeletionNotice } from '../../entry/shortfall-text'
import NeonButton from '../../ui/NeonButton.vue'
import {
  BULK_TYPES,
  bulkCategoryType,
  bulkTypeLosses,
  selectionSummary,
} from './registry-view-model'

// Bulk actions of the registry while selecting rows: the count and signed sum
// of the selection, change its type, account or category, select every row
// shown or delete it after confirming (it cannot be undone, as in the old
// design). Its close button ends the selection (pressing a row's icon starts
// it). Sticks to the bottom of the ledger column while the ledger scrolls
// under it.
const props = defineProps<{ allShownSelected: boolean }>()
const emit = defineEmits<{ selectAll: []; remove: []; done: [] }>()

const movementsStore = useMovementsStore()
const financialStateStore = useFinancialStateStore()
useStockEventsStore().prepareReminder()

const bulk = reactive({ type: '' as TransactionType | '', accountId: '', categoryId: '' })
const selected = computed(() => movementsStore.selectedTransactions)
const summary = computed(() =>
  selectionSummary(selected.value, financialStateStore.currency || 'EUR'),
)
// Bulk actions leave the imported ones alone.
const editable = computed(() => selected.value.filter((tx) => !isProviderGoverned(tx)))
const categoryType = computed(() => bulkCategoryType(selected.value, bulk.type))
const categories = computed(() =>
  categoryType.value ? movementsStore.orderedCategories(categoryType.value) : [],
)
const losses = computed(() =>
  bulkTypeLosses(selected.value, bulk.type, bulk.categoryId, financialStateStore.state.categories),
)
const hasChange = computed(() => Boolean(bulk.type || bulk.accountId || bulk.categoryId))

watch(categories, (options) => {
  if (!options.some((category) => category.id === bulk.categoryId)) bulk.categoryId = ''
})

// The confirmation keeps the figures it asked with.
const deletionNotice = useDeletionNotice()
const confirming = ref<{ total: number; kept: number; notice: string } | null>(null)
const deleteLabel = computed(() => {
  const total = confirming.value?.total ?? 0
  return `${total} ${total === 1 ? 'movimiento' : 'movimientos'}`
})

// The question takes the place of the controls, and back: the focus follows,
// to «Cancelar» and to «Eliminar».
const bar = useTemplateRef<HTMLElement>('bar')
function follow(selector: string): void {
  void nextTick(() => recoverFocus(bar.value?.querySelector<HTMLElement>(selector)))
}

function askDelete(): void {
  const total = editable.value.length
  confirming.value = {
    total,
    kept: selected.value.length - total,
    notice: deletionNotice(editable.value.map(({ id }) => id)),
  }
  follow('[data-bulk-confirm] button')
}

function cancelDelete(): void {
  confirming.value = null
  follow('[data-bulk-delete]')
}

function confirmDelete(): void {
  emit('remove')
  confirming.value = null
}

watch(
  () => selected.value.length,
  () => {
    confirming.value = null
  },
)

// What was chosen leaves with the press, and comes back to try again if it could not be saved.
async function apply(): Promise<void> {
  const chosen = { ...bulk }
  Object.assign(bulk, { type: '', accountId: '', categoryId: '' })
  const applied = await movementsStore.applyBulkChanges(chosen)
  if (!applied && !hasChange.value) Object.assign(bulk, chosen)
}

const selectClass =
  'bg-panel border-ctrl-line text-text outline-accent rounded-pill min-h-11 max-w-full min-w-0 @max-[16rem]:min-h-[44px] @max-[16rem]:flex-auto @max-[16rem]:px-[10px] border ps-group pe-region text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50'
</script>

<template>
  <div
    ref="bar"
    class="neon-bulk motion-safe:animate-sheet-in bg-panel border-line rounded-card frame:inset-be-group gap-sibling px-card py-sibling sticky inset-be-30 z-10 grid grid-cols-[minmax(0,1fr)] border @max-[16rem]:inset-be-[88px] @max-[16rem]:gap-[8px] @max-[16rem]:p-[12px]"
    role="region"
    aria-label="Acciones sobre la selección"
    data-bulk-bar
  >
    <div class="gap-x-group gap-y-item flex flex-wrap items-center justify-between">
      <p class="gap-x-sibling flex flex-wrap items-baseline" aria-live="polite">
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
        <NeonButton
          class="@max-[16rem]:min-h-[44px] @max-[16rem]:px-[10px]"
          :disabled="props.allShownSelected"
          @click="emit('selectAll')"
        >
          Seleccionar todo
        </NeonButton>
        <button
          type="button"
          class="border-ctrl-line text-soft outline-accent grid size-[44px] shrink-0 place-items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.97]"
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
      aria-labelledby="neon-bulk-confirm"
      data-bulk-confirm
    >
      <p id="neon-bulk-confirm" class="text-[15px]">
        <strong class="font-extrabold">¿Eliminar {{ deleteLabel }}?</strong>{{ ' ' }}
        <span class="text-soft">
          {{ confirming.notice }} No se puede deshacer.
          <template v-if="confirming.kept">
            {{ confirming.kept }}
            {{ confirming.kept === 1 ? 'importado se conserva' : 'importados se conservan' }}.
          </template>
        </span>
      </p>
      <div class="gap-bond ms-auto flex flex-wrap items-center justify-end">
        <NeonButton @click="cancelDelete">Cancelar</NeonButton>
        <NeonButton danger @click="confirmDelete">Eliminar {{ deleteLabel }}</NeonButton>
      </div>
    </div>
    <div v-else class="gap-item flex flex-wrap items-center">
      <select v-model="bulk.type" aria-label="Cambiar tipo" :class="selectClass">
        <option value="">Tipo</option>
        <option v-for="option in BULK_TYPES" :key="option.value" :value="option.value">
          {{ option.label }}
        </option>
      </select>
      <select v-model="bulk.accountId" aria-label="Mover a cuenta" :class="selectClass">
        <option value="">Cuenta</option>
        <option
          v-for="account in financialStateStore.cashAccounts"
          :key="account.id"
          :value="account.id"
        >
          {{ account.name }}
        </option>
      </select>
      <select
        v-model="bulk.categoryId"
        aria-label="Cambiar categoría"
        :disabled="!categoryType"
        :class="selectClass"
      >
        <option value="">Categoría</option>
        <option v-for="category in categories" :key="category.id" :value="category.id">
          {{ category.name }}
        </option>
      </select>
      <div class="gap-bond ms-auto flex flex-wrap items-center justify-end">
        <NeonButton
          danger
          class="@max-[16rem]:min-h-[44px] @max-[16rem]:px-[10px]"
          :disabled="!editable.length"
          data-bulk-delete
          @click="askDelete"
        >
          Eliminar
        </NeonButton>
        <NeonButton
          variant="primary"
          class="@max-[16rem]:min-h-[44px] @max-[16rem]:px-[16px]"
          :disabled="!editable.length || !hasChange"
          @click="apply"
        >
          Aplicar
        </NeonButton>
      </div>
      <p v-if="losses" class="text-soft w-full text-[14px]" role="status">{{ losses }}</p>
      <p v-if="selected.length && !editable.length" class="text-soft w-full text-[14px]">
        Los importados no se editan en lote.
      </p>
    </div>
  </div>
</template>

<style scoped>
.neon-bulk {
  box-shadow: 0 16px 34px -14px oklch(0% 0 none / 0.55);
}

/* On the desktop frame with one column, the bar would reach the report
   launcher fixed at the bottom right: it stops short of it. */
@media (width >= 61.3125rem) {
  @container registry (width < 1040px) {
    .neon-bulk {
      margin-inline-end: 56px;
    }
  }
}
</style>
