<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'

import { useEntrySheet } from '../../composables/useEntrySheet'
import { useMoneyFormatter } from '../../composables/useMoneyFormatter'
import { isRecurringPurchase } from '../../domain/recurring/purchase'
import { signedAmount } from '../../domain/transactions/registry'
import type { PendingMovement } from '../../scripts/types'
import { useRecurringStore } from '../../stores/recurring'
import NeonButton from '../ui/NeonButton.vue'
import NeonDetailPanel from '../ui/NeonDetailPanel.vue'
import NeonEmptyState from '../ui/NeonEmptyState.vue'
import NeonUndoToast from '../ui/NeonUndoToast.vue'
import { holdDone, SWIPED_HOLD } from '../ui/row-motion'
import { swapView, type SwapKind } from '../ui/view-swap'
import NeonPendingDone from './NeonPendingDone.vue'
import NeonPendingList from './NeonPendingList.vue'
import NeonPendingReview from './NeonPendingReview.vue'
import { usePendingPurchasesStore } from './pending-purchases'

// «Por confirmar»: the movements still waiting for a yes (recurring ones that
// came due), a bottom sheet in the mobile top bar and a side panel from the
// Dashboard card's «Ver los N pendientes» on desktop. The list confirms at once
// all that lack nothing. Pressing one turns the same panel into its review,
// where a purchase gets its units, and it is confirmed, skipped, or edited in
// the entry sheet and confirmed there in one step.
const props = defineProps<{ returnFocus?: HTMLElement | null }>()
const open = defineModel<boolean>('open', { required: true })

const recurringStore = useRecurringStore()
const purchases = usePendingPurchasesStore()
const { formatSignedMoney } = useMoneyFormatter()
const { openPendingEdit } = useEntrySheet()

/** The last ones, confirmed at once: they stay in sight while the panel slides out. */
const leaving = ref<PendingMovement[] | null>(null)
/**
 * Confirmed since the panel opened: when the server answers, the sync shows them open again for a
 * moment, and their rows would unfold and fold back.
 */
const confirmed = ref<ReadonlySet<string>>(new Set())
const unconfirmed = ({ id }: PendingMovement) => !confirmed.value.has(id)
const pending = computed(
  () => leaving.value ?? recurringStore.openPendingMovements.filter(unconfirmed),
)
const ready = computed(() => leaving.value ?? purchases.ready.filter(unconfirmed))
const confirmAllLabel = computed(() => {
  const count = ready.value.length
  const total = ready.value.reduce((sum, item) => sum + signedAmount(item), 0)
  return `${count === 1 ? 'Confirmar 1' : `Confirmar los ${count}`} · ${formatSignedMoney(total)}`
})

// A copy, so the panel still reads it while it slides out after it left the list.
const review = ref<PendingMovement | null>(null)
/** The row the review came from, or goes back to. */
const picked = ref<string | null>(null)
const done = ref<ReadonlySet<string>>(new Set())
const skipped = ref<ReadonlySet<string>>(new Set())
const undoable = ref<PendingMovement | null>(null)
const undoOpen = ref(false)
const entering = ref(true)
const body = useTemplateRef<HTMLElement>('body')
const footer = useTemplateRef<HTMLElement>('footer')

/** The control that was pressed leaves with its view: the focus goes to the new one's. */
function focusView(): void {
  const row = `[data-pending-item="${picked.value}"] button`
  const target = review.value
    ? (body.value?.querySelector<HTMLElement>('input') ??
      footer.value?.querySelector<HTMLElement>('[data-pending-confirm]'))
    : (body.value?.querySelector<HTMLElement>(row) ??
      body.value?.querySelector<HTMLElement>('[data-pending-item] button') ??
      body.value)
  target?.focus({ preventScroll: true })
}

async function show(item: PendingMovement | null, kind: SwapKind, change?: () => void) {
  entering.value = false
  if (item) picked.value = item.id
  // The row's figure takes its name before the snapshot.
  await nextTick()
  await swapView(() => {
    change?.()
    review.value = item && { ...item }
  }, kind)
  focusView()
}

function pick(item: PendingMovement): void {
  // The notice would cover the keypad.
  undoOpen.value = false
  void show(item, 'sheet')
}
const back = () => void show(null, 'sheet')

watch(open, (opening) => {
  if (!opening) return
  review.value = null
  picked.value = null
  leaving.value = null
  confirmed.value = new Set()
  done.value = new Set()
  entering.value = true
})

/** With what it is confirmed with, as the typed units go once they are saved. */
function settled(item: PendingMovement): PendingMovement {
  const edit = isRecurringPurchase(item) ? purchases.read(item).edit : null
  return edit ? { ...item, units: edit.units, unitPrice: edit.unitPrice } : { ...item }
}

/** After a purchase, the next one without its units: they are copied from the broker in a row. */
function nextAfter(item: PendingMovement): PendingMovement | null {
  if (!isRecurringPurchase(item)) return null
  const waiting = (other: PendingMovement) => other.id !== item.id && !purchases.isComplete(other)
  return pending.value.find(waiting) ?? null
}

async function save(id: string): Promise<void> {
  if (await purchases.confirm(id)) confirmed.value = new Set([...confirmed.value, id])
}

async function confirm(): Promise<void> {
  const item = review.value
  if (!item || !purchases.canConfirm(item) || done.value.has(item.id)) return
  const closing = settled(item)
  const answer = await purchases.askImported(item)
  if (!answer || review.value?.id !== item.id) return
  // It is another one, still without its units.
  if (answer === 'apart' && !purchases.isComplete(item)) return focusView()
  // With what was imported it is already confirmed.
  const write = () => (answer === 'same' ? undefined : void save(item.id))
  done.value = new Set([item.id])
  await holdDone()
  // Nothing else to confirm: the panel has done its job.
  if (open.value && pending.value.every(({ id }) => id === item.id)) {
    review.value = closing
    write()
    open.value = false
    return
  }
  done.value = new Set()
  // Closed, or back in the list, while it said «Confirmado».
  if (!open.value || review.value?.id !== item.id) return write()
  const next = nextAfter(item)
  await show(next, next ? 'next' : 'sheet', write)
}

async function confirmRows(ids: string[], hold?: number): Promise<void> {
  if (!ids.length) return
  done.value = new Set([...done.value, ...ids])
  await holdDone(hold)
  // With another row still saying «Confirmado», the last one of them closes the panel.
  if (open.value && !review.value && pending.value.every(({ id }) => done.value.has(id))) {
    leaving.value = pending.value.map(settled)
    open.value = false
  }
  await Promise.all(ids.map(save))
  // The rows left as they were: one that could not be saved comes back.
  if (open.value) done.value = new Set([...done.value].filter((id) => !ids.includes(id)))
}

function confirmReady(): void {
  body.value?.focus({ preventScroll: true })
  void confirmRows(
    ready.value.map(({ id }) => id).filter((id) => !done.value.has(id) && !skipped.value.has(id)),
  )
}

function edit(): void {
  if (!review.value) return
  // The panel slides out while the sheet comes in; the focus goes back to what
  // opened the panel once the sheet closes, as the pressed button leaves with
  // the panel.
  openPendingEdit(review.value, props.returnFocus ?? null)
  open.value = false
}

async function skipItem(item: PendingMovement): Promise<boolean> {
  const saved = await recurringStore.skipPending(item.id)
  if (saved) {
    undoable.value = item
    undoOpen.value = true
  }
  return saved
}

function skip(): void {
  const item = review.value
  if (!item) return
  if (pending.value.length > 1) return void show(null, 'sheet', () => void skipItem(item))
  void skipItem(item)
  open.value = false
}

async function skipRow(item: PendingMovement): Promise<void> {
  skipped.value = new Set([...skipped.value, item.id])
  await holdDone(SWIPED_HOLD)
  const saved = await skipItem(item)
  skipped.value = new Set([...skipped.value].filter((id) => id !== item.id))
  if (saved && !pending.value.length) open.value = false
}

function undoSkip(): void {
  if (undoable.value) void recurringStore.reopenPending(undoable.value.id)
}
</script>

<template>
  <NeonDetailPanel
    v-model:open="open"
    :title="review?.description ?? 'Por confirmar'"
    :back-label="review ? 'Volver a la lista' : undefined"
    :return-focus="props.returnFocus ?? null"
    @back="back"
  >
    <div ref="body" tabindex="-1" class="outline-none">
      <NeonPendingReview v-if="review" :key="review.id" :item="review" @submit="confirm" />
      <NeonPendingList
        v-else-if="pending.length"
        :pending="pending"
        :done="done"
        :skipped="skipped"
        :picked="picked"
        :entering="entering"
        @pick="pick"
        @confirm="confirmRows([$event.id], SWIPED_HOLD)"
        @skip="skipRow"
      />
      <NeonEmptyState v-else class="motion-safe:animate-swap">Nada por confirmar.</NeonEmptyState>
      <!-- Outside the open dialog it would be inert. -->
      <NeonUndoToast
        :open="undoOpen && open"
        :message="`Saltado: ${undoable?.description}`"
        @update:open="undoOpen = $event"
        @undo="undoSkip"
      />
    </div>
    <template v-if="review || ready.length" #footer>
      <div
        v-if="review"
        ref="footer"
        class="gap-bond grid w-full [@media(height<720px)]:grid-cols-[auto_minmax(0,1fr)]"
      >
        <NeonButton
          variant="primary"
          class="min-h-13.5 w-full [@media(height<720px)]:order-1 [@media(height<720px)]:min-h-12"
          :disabled="!purchases.canConfirm(review)"
          data-pending-confirm
          @click="confirm"
        >
          <NeonPendingDone v-if="done.has(review.id)" class="text-on-accent!" />
          <template v-else>Confirmar</template>
        </NeonButton>
        <div class="gap-sibling flex justify-center [@media(height<720px)]:gap-0">
          <NeonButton data-pending-skip :disabled="done.size > 0" @click="skip">Saltar</NeonButton>
          <NeonButton data-pending-edit :disabled="done.size > 0" @click="edit">Editar</NeonButton>
        </div>
      </div>
      <div v-else class="gap-bond grid w-full">
        <p v-if="purchases.leftOut" class="text-muted text-note text-pretty">
          {{ purchases.leftOut }}
        </p>
        <NeonButton
          variant="primary"
          class="min-h-13.5 w-full"
          data-pending-confirm-all
          @click="confirmReady"
        >
          <span :key="confirmAllLabel" class="motion-safe:animate-swap">{{ confirmAllLabel }}</span>
        </NeonButton>
      </div>
    </template>
  </NeonDetailPanel>
  <NeonUndoToast
    :open="undoOpen && !open"
    :message="`Saltado: ${undoable?.description}`"
    @update:open="undoOpen = $event"
    @undo="undoSkip"
  />
</template>
