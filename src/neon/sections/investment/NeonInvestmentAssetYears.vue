<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'

import { accountNameOf } from '../../../lib/accounts'
import type { Transaction } from '../../../scripts/types'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMovementsStore } from '../../../stores/movements'
import NeonUndoToast from '../../ui/NeonUndoToast.vue'
import NeonMovementDetail from '../transactions/NeonMovementDetail.vue'
import { movementDetail } from '../transactions/registry-view-model'
import { OPERATION_ICONS } from './asset-icons'
import NeonInvestmentMovementsBar from './NeonInvestmentMovementsBar.vue'
import type { AssetMovementRow, AssetYear } from './movements'

// The operations of an asset or an instrument by year, newest first: each
// year with what was bought and sold in it, and a row per movement. The newest
// year is open; an older one is folded under its heading until asked for. The day
// leads (in a run of monthly buys it is what tells one row from the next);
// then its units at their price (the icon tells a buy; a sale, the exception,
// also says so), the fee only when one was
// charged, and the total. Wide, a row is one line; narrow (the mobile
// movements screen), the operation goes under the day and the fee under the
// total. A row opens the movement's detail to edit or delete it; pressing its
// icon selects it for a bulk delete (#684).
const props = defineProps<{ years: readonly AssetYear[] }>()

const financialStateStore = useFinancialStateStore()
const movementsStore = useMovementsStore()

// --- Older years, folded ----------------------------------------------------

const openedYears = ref<string[]>([])
const shownYears = computed(() =>
  props.years.map((year, index) => ({
    ...year,
    older: index > 0,
    open: index === 0 || openedYears.value.includes(year.year),
    count: `${year.rows.length} ${year.rows.length === 1 ? 'operación' : 'operaciones'}`,
  })),
)

function toggleYear({ year }: AssetYear): void {
  openedYears.value = openedYears.value.includes(year)
    ? openedYears.value.filter((opened) => opened !== year)
    : [...openedYears.value, year]
}

function rowLabel(row: AssetMovementRow): string {
  return [row.operation, row.detail, row.day, row.total].filter(Boolean).join(', ')
}

// --- Detail, edit and delete of one movement --------------------------------

const detailMovement = shallowRef<Transaction | null>(null)
const detailOpen = ref(false)
const openId = computed(() => (detailOpen.value ? (detailMovement.value?.id ?? null) : null))
const detail = computed(() => {
  const movement = detailMovement.value
  if (!movement) return null
  return movementDetail(movement, financialStateStore.transactions, {
    currency: financialStateStore.currency || 'EUR',
    categories: financialStateStore.state.categories,
    accountName: (id) =>
      accountNameOf(financialStateStore.accounts, id) || movementsStore.getAccountName(id),
    plannedFor: () => 0,
  })
})

function openDetail(id: string): void {
  const movement = financialStateStore.transactions.find((tx) => tx.id === id)
  if (!movement) return
  detailMovement.value = { ...movement }
  detailOpen.value = true
}

const undoOpen = ref(false)
const undoMessage = ref('')
let deleted: Transaction | null = null

function remove(movement: Transaction): void {
  if (!movementsStore.deleteTransaction(movement.id, { notify: false })) return
  detailOpen.value = false
  deleted = { ...movement }
  undoMessage.value = `Movimiento eliminado: ${movement.description || 'Movimiento'}`
  undoOpen.value = true
}

function undo(): void {
  if (!deleted) return
  movementsStore.restoreTransaction(deleted)
  deleted = null
}

watch(undoOpen, (value) => {
  if (!value) deleted = null
})

// --- Selection and bulk delete ---------------------------------------------

const selectedIds = ref<string[]>([])
const selecting = computed(() => selectedIds.value.length > 0)
const allIds = computed(() => props.years.flatMap((year) => year.rows.map((row) => row.id)))
const allSelected = computed(
  () => allIds.value.length > 0 && allIds.value.every((id) => selectedIds.value.includes(id)),
)
const selectedTransactions = computed(() => {
  const ids = new Set(selectedIds.value)
  return financialStateStore.transactions.filter((tx) => ids.has(tx.id))
})

// A delete never takes a row out of sight: a year that folds, by hand or because
// a newer one arrives, lets go of its rows.
watch(shownYears, (shown) => {
  const inSight = new Set(
    shown.filter((year) => year.open).flatMap((year) => year.rows.map((row) => row.id)),
  )
  selectedIds.value = selectedIds.value.filter((id) => inSight.has(id))
})

function isSelected(id: string): boolean {
  return selectedIds.value.includes(id)
}

function toggle(id: string): void {
  selectedIds.value = isSelected(id)
    ? selectedIds.value.filter((item) => item !== id)
    : [...selectedIds.value, id]
}

function selectRow(id: string): void {
  detailOpen.value = false
  selectedIds.value = [id]
}

function stopSelecting(): void {
  selectedIds.value = []
}

function selectAll(): void {
  openedYears.value = props.years.map((year) => year.year)
  selectedIds.value = [...allIds.value]
}

function press(id: string): void {
  if (selecting.value) toggle(id)
  else openDetail(id)
}

function removeSelected(): void {
  movementsStore.deleteTransactions(selectedIds.value)
  selectedIds.value = selectedIds.value.filter((id) =>
    financialStateStore.transactions.some((tx) => tx.id === id),
  )
}

// After an edit the panel shows the saved data; a deleted row leaves the
// selection with it.
watch(
  () => financialStateStore.transactions,
  (transactions) => {
    const current = detailMovement.value
    if (current && detailOpen.value) {
      const saved = transactions.find((tx) => tx.id === current.id)
      if (saved) detailMovement.value = { ...saved }
    }
    selectedIds.value = selectedIds.value.filter((id) => transactions.some((tx) => tx.id === id))
  },
)
</script>

<template>
  <div class="@container/moves grid min-w-0 grid-cols-1">
    <p v-if="!years.length" class="text-muted text-note m-0">Aún no hay operaciones apuntadas.</p>
    <div v-for="year in shownYears" :key="year.year" class="grid grid-cols-1" data-asset-year>
      <h3 v-if="year.older" class="m-0">
        <button
          type="button"
          class="border-line text-muted text-meta outline-accent gap-x-sibling py-item flex min-h-12 w-full items-center border-bs text-start font-bold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2"
          :aria-expanded="year.open"
          @click="toggleYear(year)"
        >
          <span class="flex-none">
            <span class="font-extrabold">{{ year.year }}</span> · {{ year.count }}
          </span>
          <span class="min-w-0 flex-1 text-end text-pretty">{{ year.sum }}</span>
          <svg
            class="size-4 flex-none motion-safe:transition-transform motion-safe:duration-200"
            :class="year.open && 'rotate-180'"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </h3>
      <div v-else class="gap-x-group pbe-item flex items-baseline justify-between">
        <h3 class="text-muted text-meta m-0 flex-none font-extrabold">{{ year.year }}</h3>
        <span class="text-muted text-meta min-w-0 text-end font-bold text-pretty tabular-nums">
          {{ year.sum }}
        </span>
      </div>
      <ul v-if="year.open" class="m-0 list-none p-0">
        <li
          v-for="row in year.rows"
          :key="row.id"
          class="border-line relative grid grid-cols-1 border-bs"
        >
          <button
            type="button"
            class="text-text outline-accent -mx-sibling gap-x-sibling gap-y-bond px-sibling py-item grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center text-start [grid-template-areas:'i_d_t'_'i_m_f'] focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-[background-color,box-shadow] motion-safe:duration-200 motion-safe:ease-out @xl/moves:grid-cols-[auto_4.5rem_minmax(0,1fr)_auto_auto] @xl/moves:[grid-template-areas:'i_d_m_f_t']"
            :class="
              openId === row.id || isSelected(row.id)
                ? 'bg-panel2 shadow-[inset_3px_0_0_var(--color-accent)]'
                : 'hover:bg-panel2/60'
            "
            :role="selecting ? 'checkbox' : undefined"
            :aria-checked="selecting ? isSelected(row.id) : undefined"
            :aria-haspopup="selecting ? undefined : 'dialog'"
            :aria-label="selecting ? rowLabel(row) : undefined"
            :data-asset-movement="row.id"
            @click="press(row.id)"
          >
            <span
              class="grid size-8 place-items-center rounded-full [grid-area:i]"
              :class="
                selecting
                  ? isSelected(row.id)
                    ? 'bg-accent text-on-accent'
                    : 'bg-panel2 text-soft'
                  : row.side === 'sell'
                    ? 'bg-panel2 text-soft'
                    : 'bg-panel2 text-text'
              "
              aria-hidden="true"
            >
              <svg
                v-if="!selecting"
                class="size-[18px]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path :d="OPERATION_ICONS[row.side ?? 'other']" />
              </svg>
              <svg
                v-else-if="isSelected(row.id)"
                class="size-[18px]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
              <span v-else class="border-ctrl-line size-4 rounded-full border-2"></span>
            </span>
            <span class="text-row font-bold tabular-nums [grid-area:d]">
              {{ row.day }}
            </span>
            <span
              class="text-meta text-muted min-w-0 truncate font-bold tabular-nums [grid-area:m]"
            >
              <span v-if="row.side === 'buy'" class="sr-only">{{ row.operation }} · </span>
              <template v-else>
                <span :class="row.side === 'sell' ? 'text-soft font-extrabold' : undefined">{{
                  row.operation
                }}</span>
                <template v-if="row.detail"> · </template>
              </template>
              {{ row.detail }}
              <span
                v-for="badge in row.provenance"
                :key="badge"
                class="bg-panel2 text-soft rounded-pill ms-item px-item inline-flex items-center py-0 text-[11px] font-extrabold"
                data-investment-provenance
                >{{ badge }}</span
              >
            </span>
            <span
              v-if="row.feeCharged"
              class="text-muted text-meta text-end font-bold whitespace-nowrap tabular-nums [grid-area:f]"
            >
              {{ row.fee }}
            </span>
            <span
              class="font-display text-figure-row text-end font-semibold whitespace-nowrap tabular-nums [grid-area:t]"
            >
              {{ row.total }}
            </span>
          </button>
          <button
            v-if="!selecting"
            type="button"
            class="group/pick outline-accent inset-s-item absolute inset-bs-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:active:scale-[0.94]"
            :aria-label="`Seleccionar ${rowLabel(row)}`"
            data-asset-pick
            @click="selectRow(row.id)"
          >
            <span
              class="bg-panel border-ctrl-line text-soft grid size-8 place-items-center rounded-full border-2 opacity-0 group-focus-visible/pick:opacity-100 motion-safe:transition-opacity motion-safe:duration-140 pointer-fine:group-hover/pick:opacity-100"
              aria-hidden="true"
            >
              <svg
                class="size-[18px]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            </span>
          </button>
        </li>
      </ul>
    </div>
    <NeonInvestmentMovementsBar
      v-if="selecting"
      class="mbs-group"
      :selected="selectedTransactions"
      :all-selected="allSelected"
      @select-all="selectAll"
      @delete="removeSelected"
      @done="stopSelecting"
    />
    <NeonMovementDetail
      v-model:open="detailOpen"
      :movement="detailMovement"
      :detail="detail"
      @delete="remove"
    />
    <NeonUndoToast v-model:open="undoOpen" :message="undoMessage" @undo="undo" />
  </div>
</template>
