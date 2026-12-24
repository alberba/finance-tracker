<script setup lang="ts">
import { computed, ref } from 'vue'

import { useEntrySheet } from '../../composables/useEntrySheet'
import { useMoneyFormatter } from '../../composables/useMoneyFormatter'
import { signedAmount } from '../../domain/transactions/registry'
import { categoryNameOf } from '../../lib/categories'
import { formatDayMonth, formatDueLabel } from '../../lib/format'
import type { PendingMovement, TransactionType } from '../../scripts/types'
import { todayISO } from '../../scripts/utils'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useRecurringStore } from '../../stores/recurring'
import { categoryIcon } from '../ui/category-icons'
import NeonButton from '../ui/NeonButton.vue'
import NeonCategoryIcon from '../ui/NeonCategoryIcon.vue'
import NeonDetailPanel from '../ui/NeonDetailPanel.vue'
import NeonEmptyState from '../ui/NeonEmptyState.vue'

// «Por confirmar»: the movements still waiting for a yes (recurring ones that
// came due) as a list in a detail panel — a bottom sheet in the mobile top bar
// and a side panel from the Dashboard card's «Ver los N pendientes» on desktop.
// Each row confirms as it is, and «Confirmar los N» takes them all. Picking a
// row opens its detail, where it is also skipped, or edited in the entry sheet
// and confirmed there in one step.
const props = defineProps<{ returnFocus?: HTMLElement | null }>()
const open = defineModel<boolean>('open', { required: true })

const recurringStore = useRecurringStore()
const financialStateStore = useFinancialStateStore()
const { formatMovementAmount, formatSignedMoney } = useMoneyFormatter()
const { openPendingEdit } = useEntrySheet()

/** Income reads in gain; the rest in plain text. */
const AMOUNT_TEXT: Record<TransactionType, string> = {
  expense: 'text-text',
  income: 'text-gain',
  investment: 'text-text',
  saving: 'text-text',
}

const pending = computed(() => recurringStore.openPendingMovements)
const confirmAllLabel = computed(() => {
  const count = pending.value.length
  const total = pending.value.reduce((sum, item) => sum + signedAmount(item), 0)
  return `${count === 1 ? 'Confirmar 1' : `Confirmar los ${count}`} · ${formatSignedMoney(total)}`
})
// The picked movement is kept as a copy so the panel still reads it while it
// slides out after confirming or skipping removed it from the list.
const detail = ref<PendingMovement | null>(null)
const detailOpen = ref(false)

function dueLabel(item: PendingMovement): string {
  return `${formatDueLabel(item.occurrenceDate, todayISO())} · ${formatDayMonth(item.occurrenceDate)}`
}

function accountName(item: PendingMovement): string {
  const account = financialStateStore.accounts.find((candidate) => candidate.id === item.accountId)
  return account?.name ?? item.accountId
}

function openDetail(item: PendingMovement): void {
  detail.value = { ...item }
  open.value = false
  detailOpen.value = true
}

/** Confirms every open pending movement, oldest first, as «Confirmar» one by one would. */
function confirmAll(): void {
  for (const id of pending.value.map((item) => item.id)) recurringStore.confirmPending(id)
}

function confirm(): void {
  if (!detail.value) return
  recurringStore.confirmPending(detail.value.id)
  detailOpen.value = false
}

function edit(): void {
  if (!detail.value) return
  // The detail slides out while the sheet comes in; the focus goes back to what
  // opened the panel once the sheet closes, as the pressed button leaves with
  // the panel.
  openPendingEdit(detail.value, props.returnFocus ?? null)
  detailOpen.value = false
}

function skip(): void {
  if (!detail.value) return
  recurringStore.skipPending(detail.value.id)
  detailOpen.value = false
}
</script>

<template>
  <NeonDetailPanel v-model:open="open" title="Por confirmar">
    <p v-if="pending.length" class="text-muted text-meta">No cuentan hasta que los confirmes.</p>
    <ul v-if="pending.length" class="grid">
      <li
        v-for="item in pending"
        :key="item.id"
        class="border-line py-item grid min-h-16 grid-cols-[minmax(0,1fr)_auto] items-center border-t"
        :data-pending-item="item.id"
      >
        <button
          type="button"
          class="outline-accent rounded-field gap-x-sibling grid min-h-12 grid-cols-[40px_minmax(0,1fr)_auto] items-center text-start focus-visible:outline-2 focus-visible:outline-offset-2"
          :aria-label="`Revisar ${item.description}, ${formatMovementAmount(item)}, ${dueLabel(item)}`"
          @click="openDetail(item)"
        >
          <NeonCategoryIcon
            :path="
              categoryIcon(
                item.type,
                categoryNameOf(financialStateStore.state.categories, item.categoryId),
              )
            "
          />
          <span class="grid min-w-0">
            <span class="text-text text-row line-clamp-2 font-bold">{{ item.description }}</span>
            <span class="text-muted text-meta truncate">{{
              formatDueLabel(item.occurrenceDate, todayISO())
            }}</span>
          </span>
          <span class="gap-bond flex items-center">
            <span
              class="font-display text-figure-row font-semibold whitespace-nowrap tabular-nums"
              :class="AMOUNT_TEXT[item.type]"
            >
              {{ formatMovementAmount(item) }}
            </span>
            <svg
              class="text-muted size-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M9 6l6 6-6 6" />
            </svg>
          </span>
        </button>
        <NeonButton
          class="-me-group"
          :aria-label="`Confirmar ${item.description}`"
          @click="recurringStore.confirmPending(item.id)"
        >
          Confirmar
        </NeonButton>
      </li>
    </ul>
    <NeonEmptyState v-else>Nada por confirmar.</NeonEmptyState>
    <template v-if="pending.length" #footer>
      <button
        type="button"
        class="bg-accent text-on-accent font-display outline-text rounded-pill px-card min-h-14 w-full text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
        data-pending-confirm-all
        @click="confirmAll"
      >
        {{ confirmAllLabel }}
      </button>
    </template>
  </NeonDetailPanel>

  <NeonDetailPanel
    v-model:open="detailOpen"
    kicker="Por confirmar"
    :title="detail?.description ?? ''"
    :return-focus="props.returnFocus ?? null"
  >
    <dl v-if="detail" class="gap-group grid">
      <div class="gap-bond grid">
        <dt class="text-muted text-label tracking-label font-extrabold uppercase">Importe</dt>
        <dd class="font-display text-2xl font-bold tracking-tight tabular-nums">
          {{ formatMovementAmount(detail) }}
        </dd>
      </div>
      <div class="gap-bond grid">
        <dt class="text-muted text-label tracking-label font-extrabold uppercase">Fecha</dt>
        <dd class="font-bold">{{ dueLabel(detail) }}</dd>
      </div>
      <div class="gap-bond grid">
        <dt class="text-muted text-label tracking-label font-extrabold uppercase">Cuenta</dt>
        <dd class="font-bold">{{ accountName(detail) }}</dd>
      </div>
      <div v-if="detail.categoryId" class="gap-bond grid">
        <dt class="text-muted text-label tracking-label font-extrabold uppercase">Categoría</dt>
        <dd class="font-bold">
          {{ categoryNameOf(financialStateStore.state.categories, detail.categoryId) }}
        </dd>
      </div>
    </dl>
    <template #footer>
      <button
        type="button"
        class="text-text outline-accent px-sibling min-h-11 text-sm font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
        data-pending-skip
        @click="skip"
      >
        Saltar
      </button>
      <button
        type="button"
        class="text-text outline-accent rounded-pill px-group min-h-11 text-sm font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
        data-pending-edit
        @click="edit"
      >
        Editar
      </button>
      <button
        type="button"
        class="bg-accent text-on-accent font-display outline-text rounded-pill px-card min-h-11 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
        data-pending-confirm
        @click="confirm"
      >
        Confirmar
      </button>
    </template>
  </NeonDetailPanel>
</template>
