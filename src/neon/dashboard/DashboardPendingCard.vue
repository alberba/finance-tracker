<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'

import { useEntrySheet } from '../../composables/useEntrySheet'
import { useRecurringStore } from '../../stores/recurring'
import NeonPendingDone from '../layout/NeonPendingDone.vue'
import NeonPendingUnits from '../layout/NeonPendingUnits.vue'
import { usePendingPurchasesStore } from '../layout/pending-purchases'
import NeonPendingPanel from '../layout/NeonPendingPanel.vue'
import NeonCard from '../ui/NeonCard.vue'
import NeonEmptyState from '../ui/NeonEmptyState.vue'
import NeonFitList from '../ui/NeonFitList.vue'
import { holdDone, rowDelay, rowEnter, rowLeave } from '../ui/row-motion'
import type { NeonDashboardViewModel } from './view-model'

// «Por confirmar»: the due dates of the recurring rules, outside the balances
// until confirmed. Each one is confirmed as it is, or pressed to edit it in the
// entry sheet and confirm it there; «Confirmar todo» takes them all at once. A
// recurring purchase asks for its units first.
const props = defineProps<{ pending: NeonDashboardViewModel['pending'] }>()
const emit = defineEmits<{ confirmAll: [] }>()
// The card and its «Por confirmar» panel are siblings: the panel's dialogs stay
// out of the card's region while closed. The attrs (the grid's `h-full`) go to
// the card.
defineOptions({ inheritAttrs: false })

const recurringStore = useRecurringStore()
const purchases = usePendingPurchasesStore()
const { openPendingEdit } = useEntrySheet()

const movementOf = (id: string) =>
  recurringStore.openPendingMovements.find((candidate) => candidate.id === id)

function canConfirm(id: string): boolean {
  const item = movementOf(id)
  return !item || purchases.canConfirm(item)
}

function edit(id: string, event: MouseEvent): void {
  const item = movementOf(id)
  // The row may leave once the sheet confirms it: the focus goes back to the card title.
  const title = (event.currentTarget as HTMLElement)
    .closest('section')
    ?.querySelector<HTMLElement>('h2')
  if (item) openPendingEdit(item, title)
}

// Confirming one marks it as done for a moment before it folds away, so the
// row reads as moved to Movimientos rather than gone. The focus goes back to
// the card title, as the row it was on is leaving.
const confirming = ref<ReadonlySet<string>>(new Set())

async function confirm(id: string, event: Event): Promise<void> {
  if (confirming.value.has(id)) return
  const pressed = event.currentTarget as HTMLElement
  const title = pressed.closest('section')?.querySelector<HTMLElement>('h2')
  const units = pressed.closest('li')?.querySelector<HTMLElement>('input')
  const item = movementOf(id)
  const answer = item ? await purchases.askImported(item) : 'none'
  if (!answer) return
  // It is another one, still without its units.
  if (answer === 'apart' && item && !purchases.isComplete(item)) return units?.focus()
  // The pressed button is about to be replaced: the focus waits on the title.
  title?.setAttribute('tabindex', '-1')
  title?.focus({ preventScroll: true })
  // With what was imported it is already confirmed, and its row gone.
  if (answer === 'same') return
  confirming.value = new Set([...confirming.value, id])
  await holdDone()
  void purchases.confirm(id)
  confirming.value = new Set([...confirming.value].filter((other) => other !== id))
}

// How many rows the box shows: when it cannot show them all, the button to
// open the full list in the «Por confirmar» side panel appears (the card does
// not scroll).
const fitted = ref(Infinity)
const moreLabel = computed(
  () =>
    props.pending.moreLabel ??
    (fitted.value < props.pending.items.length
      ? `Ver los ${props.pending.count} pendientes`
      : null),
)
const panelOpen = ref(false)
const moreButton = useTemplateRef<HTMLButtonElement>('moreButton')

const TONE_TEXT = { gain: 'text-gain', loss: 'text-loss', neutral: 'text-text' } as const
const linkButton =
  'outline-accent rounded-pill min-h-11 text-sm font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.96]'
</script>

<template>
  <NeonCard
    data-report-block="dashboard-pending"
    v-bind="$attrs"
    title="Por confirmar"
    title-id="dashboard-pending-title"
    data-dashboard-pending
  >
    <template #badge>
      <span
        v-if="pending.count"
        class="bg-panel2 text-text rounded-pill px-item grid h-5.5 min-w-5.5 place-items-center text-xs font-extrabold"
      >
        {{ pending.count }}
      </span>
    </template>
    <template #actions>
      <button
        v-if="pending.count > 1 && purchases.ready.length"
        type="button"
        class="text-text -me-group px-group"
        :class="linkButton"
        @click="emit('confirmAll')"
      >
        {{
          purchases.ready.length === pending.count
            ? 'Confirmar todo'
            : `Confirmar ${purchases.ready.length}`
        }}
      </button>
    </template>

    <p v-if="pending.count" class="text-muted text-note -mt-item text-pretty">
      No cuentan hasta que los confirmes.
      <template v-if="pending.count > 1 && purchases.ready.length">{{
        purchases.leftOut
      }}</template>
    </p>
    <div v-if="!pending.count" class="grid flex-1">
      <NeonEmptyState
        class="content-center justify-items-center! border-transparent! text-center text-pretty"
      >
        Nada por confirmar.
      </NeonEmptyState>
    </div>
    <NeonFitList v-else @fitted="fitted = $event">
      <TransitionGroup :css="false" @enter="rowEnter" @leave="rowLeave">
        <li
          v-for="(item, index) in pending.items"
          :key="item.id"
          class="border-line motion-safe:animate-row gap-x-item flex min-h-16 flex-wrap items-center border-t"
          :style="{ animationDelay: `${rowDelay(index)}ms` }"
          :data-dashboard-pending-item="item.id"
        >
          <button
            type="button"
            class="outline-accent rounded-field hover:bg-panel2 -ms-sibling gap-sibling px-sibling py-item flex min-h-14 min-w-0 flex-1 cursor-pointer items-center justify-between text-start focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-[background-color,transform] motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.985]"
            :aria-label="`Editar ${item.description} antes de confirmar: ${item.amount}, ${item.due}`"
            :disabled="confirming.has(item.id)"
            @click="edit(item.id, $event)"
          >
            <span class="flex min-w-0 flex-col">
              <span class="text-row font-bold">{{ item.description }}</span>
              <span class="text-muted text-meta">{{ item.due }}</span>
            </span>
            <span class="gap-bond flex items-center">
              <span
                class="font-display text-figure-row font-semibold whitespace-nowrap tabular-nums"
                :class="TONE_TEXT[item.tone]"
              >
                {{ item.amount }}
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
          <NeonPendingDone v-if="confirming.has(item.id)" />
          <button
            v-else
            type="button"
            class="text-text disabled:text-muted -me-sibling px-sibling disabled:no-underline"
            :class="linkButton"
            :disabled="!canConfirm(item.id)"
            :aria-label="`Confirmar ${item.description}`"
            @click="confirm(item.id, $event)"
          >
            Confirmar
          </button>
          <NeonPendingUnits
            v-if="movementOf(item.id) && !confirming.has(item.id)"
            class="w-full"
            :item="movementOf(item.id)!"
            @submit="confirm(item.id, $event)"
          />
        </li>
      </TransitionGroup>
    </NeonFitList>
    <button
      v-if="moreLabel"
      ref="moreButton"
      type="button"
      class="text-text outline-accent inline-flex min-h-11 items-center self-start text-sm font-extrabold underline underline-offset-4 focus-visible:outline-2"
      aria-haspopup="dialog"
      @click="panelOpen = true"
    >
      {{ moreLabel }}
    </button>
  </NeonCard>
  <NeonPendingPanel v-model:open="panelOpen" :return-focus="moreButton" />
</template>
