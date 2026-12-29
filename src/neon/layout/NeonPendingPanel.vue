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
import { holdDone } from '../ui/row-motion'
import { swapView } from '../ui/view-swap'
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
const pending = computed(() => leaving.value ?? recurringStore.openPendingMovements)
const ready = computed(() => leaving.value ?? purchases.ready)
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

async function show(item: PendingMovement | null, kind: string, change?: () => void) {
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

const pick = (item: PendingMovement) => void show(item, 'pending-open')
const back = () => void show(null, 'pending-back')

watch(open, (opening) => {
  if (!opening) return
  review.value = null
  picked.value = null
  leaving.value = null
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
  const waiting = (other: PendingMovement) =>
    other.id !== item.id && isRecurringPurchase(other) && !purchases.canConfirm(other)
  return pending.value.find(waiting) ?? null
}

async function confirm(): Promise<void> {
  const item = review.value
  if (!item || !purchases.canConfirm(item) || done.value.has(item.id)) return
  done.value = new Set([item.id])
  await holdDone()
  // Nothing else to confirm: the panel has done its job.
  if (open.value && pending.value.every(({ id }) => id === item.id)) {
    review.value = settled(item)
    purchases.confirm(item.id)
    open.value = false
    return
  }
  done.value = new Set()
  // Closed, or back in the list, while it said «Confirmado».
  if (!open.value || review.value?.id !== item.id) return purchases.confirm(item.id)
  const next = nextAfter(item)
  await show(next, next ? 'pending-next' : 'pending-back', () => purchases.confirm(item.id))
}

async function confirmReady(): Promise<void> {
  if (done.value.size) return
  const ids = purchases.ready.map(({ id }) => id)
  done.value = new Set(ids)
  body.value?.focus({ preventScroll: true })
  await holdDone()
  if (ids.length === pending.value.length) {
    leaving.value = pending.value.map(settled)
    open.value = false
  } else done.value = new Set()
  ids.forEach(purchases.confirm)
}

function edit(): void {
  if (!review.value) return
  // The panel slides out while the sheet comes in; the focus goes back to what
  // opened the panel once the sheet closes, as the pressed button leaves with
  // the panel.
  openPendingEdit(review.value, props.returnFocus ?? null)
  open.value = false
}

function skip(): void {
  const { id } = review.value ?? {}
  if (!id) return
  if (pending.value.length > 1)
    return void show(null, 'pending-back', () => recurringStore.skipPending(id))
  recurringStore.skipPending(id)
  open.value = false
}
</script>

<template>
  <NeonDetailPanel
    v-model:open="open"
    class="pending-panel"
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
        :picked="picked"
        :entering="entering"
        @pick="pick"
      />
      <NeonEmptyState v-else class="motion-safe:animate-swap">Nada por confirmar.</NeonEmptyState>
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
      <NeonButton
        v-else
        variant="primary"
        class="min-h-13.5 w-full"
        data-pending-confirm-all
        @click="confirmReady"
      >
        <span :key="confirmAllLabel" class="motion-safe:animate-swap">{{ confirmAllLabel }}</span>
      </NeonButton>
    </template>
  </NeonDetailPanel>
</template>

<style scoped>
.pending-panel {
  /* eslint-disable-next-line css/use-baseline -- Chrome 111, Safari 18, Firefox 144; without it the view changes at once. */
  view-transition-name: pending-panel;
}
</style>
