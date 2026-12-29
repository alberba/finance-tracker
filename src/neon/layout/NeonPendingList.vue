<script setup lang="ts">
import { computed } from 'vue'

import { useMoneyFormatter } from '../../composables/useMoneyFormatter'
import { isRecurringPurchase } from '../../domain/recurring/purchase'
import { formatDayMonth, formatDueLabel } from '../../lib/format'
import type { PendingMovement, TransactionType } from '../../scripts/types'
import { todayISO } from '../../scripts/utils'
import { rowDelay, rowEnter, rowLeave } from '../ui/row-motion'
import NeonPendingDone from './NeonPendingDone.vue'
import { usePendingPurchasesStore } from './pending-purchases'

// The pendings by kind, a card each. The purchases come first, as they lack
// their units: each row shows them, or asks for them. Pressing a row picks it.
const props = defineProps<{
  pending: PendingMovement[]
  /** Just confirmed, about to leave. */
  done: ReadonlySet<string>
  /** The row whose figure turns into the one of its review. */
  picked: string | null
  /** The panel is opening: the rows come in one after another. */
  entering: boolean
}>()
const emit = defineEmits<{ pick: [item: PendingMovement] }>()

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
              <button
                type="button"
                class="outline-accent active:bg-line gap-sibling px-group py-item hover:bg-line flex min-h-18 w-full cursor-pointer items-center justify-between text-start focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-colors motion-safe:duration-160"
                :aria-label="rowLabel(item)"
                :disabled="done.has(item.id)"
                @click="emit('pick', item)"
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
                    :class="picked === item.id && 'pending-figure'"
                  >
                    {{ purchases.unitsOf(item) }}
                  </span>
                  <span
                    v-else
                    class="text-sm font-extrabold underline underline-offset-4"
                    :class="picked === item.id && 'pending-figure'"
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
                  :class="[AMOUNT_TEXT[item.type], picked === item.id && 'pending-figure']"
                >
                  {{ formatMovementAmount(item) }}
                </span>
              </button>
            </li>
          </TransitionGroup>
        </ul>
      </section>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.pending-figure {
  /* eslint-disable-next-line css/use-baseline -- Chrome 111, Safari 18, Firefox 144; without it the view changes at once. */
  view-transition-name: pending-figure;
}
</style>
