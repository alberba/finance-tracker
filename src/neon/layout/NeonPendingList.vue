<script setup lang="ts">
import { computed, ref } from 'vue'

import { useMoneyFormatter } from '../../composables/useMoneyFormatter'
import { isRecurringPurchase } from '../../domain/recurring/purchase'
import { formatDayMonth, formatDueLabel } from '../../lib/format'
import type { PendingMovement, TransactionType } from '../../scripts/types'
import { todayISO } from '../../scripts/utils'
import NeonSwipeRow, { type SwipeAction } from '../ui/NeonSwipeRow.vue'
import { rowDelay, rowEnter, rowLeave } from '../ui/row-motion'
import type { SwipeSide } from '../ui/row-swipe'
import NeonPendingDone from './NeonPendingDone.vue'
import { usePendingPurchasesStore } from './pending-purchases'

// The pendings by kind, a card each. The purchases come first, as they lack
// their units: each row shows them, or asks for them. Pressing a row picks it;
// swiping it confirms it (or picks it, if it lacks something) or skips it.
const props = defineProps<{
  pending: PendingMovement[]
  /** Just confirmed, about to leave. */
  done: ReadonlySet<string>
  /** Just skipped, about to leave. */
  skipped: ReadonlySet<string>
  /** The row whose figure turns into the one of its review. */
  picked: string | null
  /** The panel is opening: the rows come in one after another. */
  entering: boolean
}>()
const emit = defineEmits<{
  pick: [item: PendingMovement]
  confirm: [item: PendingMovement]
  skip: [item: PendingMovement]
}>()

const purchases = usePendingPurchasesStore()
const { formatMovementAmount, formatMoney } = useMoneyFormatter()

const GROUP: Record<TransactionType, string> = {
  expense: 'Gastos',
  income: 'Ingresos',
  saving: 'Ahorro',
  investment: 'Inversión',
}
/** Income reads in gain; the rest in plain text. */
const AMOUNT_TEXT: Record<TransactionType, string> = {
  expense: 'text-text',
  income: 'text-gain',
  investment: 'text-text',
  saving: 'text-text',
}

const groups = computed(() => {
  const bought = props.pending.filter(isRecurringPurchase)
  const rest = props.pending.filter((item) => !isRecurringPurchase(item))
  const days = new Set(bought.map((item) => item.occurrenceDate))
  const [day] = days
  let shown = 0
  return [
    {
      key: 'purchases',
      label: days.size === 1 && day ? `Compras del ${formatDayMonth(day)}` : 'Compras',
      items: bought,
      sameDay: days.size === 1,
      units: true,
    },
    ...(Object.keys(GROUP) as TransactionType[]).map((type) => ({
      key: type as string,
      label: GROUP[type],
      items: rest.filter((item) => item.type === type),
      sameDay: false,
      units: false,
    })),
  ]
    .filter(({ items }) => items.length)
    .map((group) => ({
      ...group,
      rows: group.items.map((item) => ({ item, index: shown++ })),
    }))
})

/** The row a soft swipe left open, one at a time. */
const opened = ref<{ id: string; side: SwipeSide } | null>(null)

function setOpened(id: string, side: SwipeSide | null): void {
  if (side) opened.value = { id, side }
  else if (opened.value?.id === id) opened.value = null
}

/** Touching another row closes the open one. */
function closeOthers(id: string): void {
  if (opened.value?.id !== id) opened.value = null
}

const readyIds = computed(() => new Set(purchases.ready.map(({ id }) => id)))

const CHECK = 'M5 12.5l4.5 4.5L19 7.5'
const CHEVRON = 'm9 6 6 6-6 6'
const SKIP = 'M5 6l7 6-7 6zM18 6v12'

function swipeActions(item: PendingMovement): Record<SwipeSide, SwipeAction> {
  const { description } = item
  return {
    right: readyIds.value.has(item.id)
      ? {
          text: 'Confirmar',
          label: `Confirmar ${description}`,
          icon: CHECK,
          done: 'Confirmado',
          gain: true,
        }
      : { text: 'Revisar', label: `Revisar ${description}`, icon: CHEVRON },
    left: { text: 'Saltar', label: `Saltar ${description}`, icon: SKIP, done: 'Saltado' },
  }
}

function act(item: PendingMovement, side: SwipeSide): void {
  if (side === 'left') emit('skip', item)
  else if (readyIds.value.has(item.id)) emit('confirm', item)
  else emit('pick', item)
}

const due = (item: PendingMovement) => formatDueLabel(item.occurrenceDate, todayISO())

function noteOf(item: PendingMovement, sameDay: boolean): string {
  if (!isRecurringPurchase(item)) return due(item)
  const amount = formatMoney(item.amount)
  return sameDay ? amount : `${amount} · ${formatDayMonth(item.occurrenceDate)}`
}

function rowLabel(item: PendingMovement): string {
  const units = isRecurringPurchase(item) && purchases.unitsOf(item)
  return [
    `Revisar ${item.description}`,
    formatMovementAmount(item),
    `${due(item)} · ${formatDayMonth(item.occurrenceDate)}`,
    ...(units ? [`${units} títulos`] : []),
  ].join(', ')
}
</script>

<template>
  <div>
    <TransitionGroup :css="false" @enter="rowEnter" @leave="rowLeave">
      <section
        v-for="group in groups"
        :key="group.key"
        class="pbe-group gap-item grid grid-cols-[minmax(0,1fr)]"
        :aria-label="group.label"
      >
        <h3 class="text-muted text-meta px-group flex justify-between font-bold">
          {{ group.label }}
          <span v-if="group.units" aria-hidden="true">Títulos</span>
        </h3>
        <ul class="bg-panel2 rounded-card overflow-clip">
          <TransitionGroup :css="false" @enter="rowEnter" @leave="rowLeave">
            <li
              v-for="{ item, index } in group.rows"
              :key="item.id"
              class="border-ctrl-line not-first:border-t"
              :class="entering && 'motion-safe:animate-row'"
              :style="entering ? { animationDelay: `${rowDelay(index) / 2}ms` } : undefined"
              :data-pending-item="item.id"
            >
              <NeonSwipeRow
                :rest="opened?.id === item.id ? opened.side : null"
                :actions="swipeActions(item)"
                :busy="done.has(item.id) || skipped.has(item.id)"
                @update:rest="setOpened(item.id, $event)"
                @touch="closeOthers(item.id)"
                @press="emit('pick', item)"
                @act="act(item, $event)"
              >
                <button
                  type="button"
                  class="outline-accent active:bg-line gap-sibling px-group py-item hover:bg-line flex min-h-18 w-full cursor-pointer items-center justify-between text-start focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-colors motion-safe:duration-160"
                  :aria-label="rowLabel(item)"
                  :disabled="done.has(item.id)"
                >
                  <span class="grid min-w-0">
                    <span class="text-row line-clamp-2 font-bold">{{ item.description }}</span>
                    <span class="text-muted text-meta truncate">{{
                      noteOf(item, group.sameDay)
                    }}</span>
                  </span>
                  <NeonPendingDone v-if="done.has(item.id)" class="shrink-0" />
                  <span v-else-if="group.units" class="grid shrink-0 justify-items-end">
                    <span
                      v-if="purchases.unitsOf(item)"
                      class="font-display text-[18px] font-semibold tabular-nums"
                      :data-swap-figure="picked === item.id || undefined"
                    >
                      {{ purchases.unitsOf(item) }}
                    </span>
                    <span
                      v-else
                      class="text-sm font-extrabold underline underline-offset-4"
                      :data-swap-figure="picked === item.id || undefined"
                    >
                      Añadir
                    </span>
                    <span
                      v-if="purchases.read(item).price"
                      class="text-meta tabular-nums"
                      :class="purchases.read(item).unlike ? 'text-loss font-bold' : 'text-muted'"
                    >
                      {{ purchases.read(item).unlike ? 'Revisa: a' : 'a' }}
                      {{ purchases.read(item).price }}
                    </span>
                  </span>
                  <span
                    v-else
                    class="font-display shrink-0 text-[18px] font-semibold whitespace-nowrap tabular-nums"
                    :class="AMOUNT_TEXT[item.type]"
                    :data-swap-figure="picked === item.id || undefined"
                  >
                    {{ formatMovementAmount(item) }}
                  </span>
                </button>
              </NeonSwipeRow>
            </li>
          </TransitionGroup>
        </ul>
      </section>
    </TransitionGroup>
  </div>
</template>
