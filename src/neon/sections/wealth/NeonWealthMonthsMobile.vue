<script setup lang="ts">
import { storeToRefs } from 'pinia'

import { formatMoney } from '../../../lib/format'
import type { Month } from '../../../lib/month'
import type { AccountKind } from '../../../scripts/types'
import NeonButton from '../../ui/NeonButton.vue'
import NeonMonthStepper from '../../ui/NeonMonthStepper.vue'
import NeonWealthCloseField from './NeonWealthCloseField.vue'
import NeonWealthCloseNote from './NeonWealthCloseNote.vue'
import NeonWealthCloseReasons from './NeonWealthCloseReasons.vue'
import { useMonthClose } from './month-close'
import { useNeonWealthScreens, type MonthsView } from './wealth-screens'

// «Balance por meses» in the mobile frame (artboard «Patrimonio · móvil ·
// Pixel 10»): the balance of the month on top, then either the form that
// closes it, one account per row, or «Cada mes», every month with its net
// worth. The same data and the same close as the desktop composition.
const screens = useNeonWealthScreens()
const { monthsView } = storeToRefs(screens)
const {
  title,
  edit,
  totals,
  changes,
  valid,
  snapshotMonth,
  monthName,
  monthLower,
  previousMonth,
  nextMonth,
  previousName,
  status,
  groups,
  noteOf,
  describedBy,
  action,
  history,
  close,
  pick,
  stepMonth,
} = useMonthClose()

const VIEWS: { value: MonthsView; label: string }[] = [
  { value: 'close', label: 'Cerrar mes' },
  { value: 'history', label: 'Historial' },
]

const SWATCH: Record<AccountKind, string> = {
  cash: 'bg-faint',
  investment: 'bg-lilac',
  liability: 'bg-peach',
}

function open(month: Month): void {
  pick(month)
  monthsView.value = 'close'
}
</script>

<template>
  <div class="gap-card grid min-w-0">
    <button
      type="button"
      class="text-text rounded-pill outline-accent -ms-sibling gap-item ps-sibling pe-group inline-flex min-h-11 items-center self-start text-sm font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
      @click="screens.go('home')"
    >
      <svg
        class="size-[18px]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M19 12H5M11 6l-6 6 6 6" />
      </svg>
      Patrimonio
    </button>

    <h1
      id="wealth-title"
      tabindex="-1"
      class="font-display text-h1 tracking-h1 motion-safe:animate-rise leading-[1.1] font-bold outline-none"
    >
      {{ title }}
    </h1>

    <section
      aria-label="Balance del mes"
      class="border-line motion-safe:animate-rise gap-x-sibling gap-y-bond py-sibling flex flex-wrap items-baseline justify-between border-y motion-safe:[animation-delay:50ms]"
      data-wealth-equation
    >
      <p class="gap-item flex items-baseline whitespace-nowrap">
        <span class="text-muted text-note">Patrimonio</span>
        <span
          class="font-display text-[18px] font-bold tracking-[-0.03em] tabular-nums"
          data-wealth-net
          >{{ formatMoney(totals.net) }}</span
        >
      </p>
      <span
        class="text-soft text-meta gap-item flex items-center font-bold whitespace-nowrap"
        data-wealth-status
      >
        <span
          class="size-2 rounded-full border-[1.5px]"
          :class="status.closed ? 'border-text bg-text' : 'border-muted'"
          aria-hidden="true"
        ></span>
        {{ status.text }}
      </span>
    </section>

    <div
      role="group"
      aria-label="Vista"
      class="bg-panel2 rounded-pill gap-bond p-bond mx-auto flex"
    >
      <button
        v-for="option in VIEWS"
        :key="option.value"
        type="button"
        :aria-pressed="monthsView === option.value"
        class="rounded-pill outline-accent text-note px-sibling min-h-9 font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:min-h-11"
        :class="monthsView === option.value ? 'bg-sel-bg text-sel-text' : 'text-soft'"
        @click="monthsView = option.value"
      >
        {{ option.label }}
      </button>
    </div>

    <template v-if="monthsView === 'close'">
      <section
        aria-labelledby="wealth-close-title"
        class="bg-panel border-line rounded-card gap-sibling px-sibling py-group grid min-w-0 border"
      >
        <div class="gap-sibling flex items-start justify-between">
          <h2 id="wealth-close-title" class="text-block-title font-extrabold">
            Saldos de {{ monthLower }}
          </h2>
          <NeonMonthStepper
            :can-previous="previousMonth !== null"
            :can-next="nextMonth !== null"
            @step="stepMonth"
          />
        </div>
        <p class="text-soft text-note">
          Lo que dejes vacío toma el saldo calculado con tus movimientos.
        </p>
        <div v-for="group in groups" :key="group.kind" :data-ledger-group="group.kind">
          <div
            class="border-line gap-sibling pt-card pb-item flex items-baseline justify-between border-t"
          >
            <span class="gap-item flex items-center text-[18px] font-extrabold">
              <span
                class="size-2 flex-none rounded-[2px]"
                :class="SWATCH[group.kind]"
                aria-hidden="true"
              ></span>
              {{ group.title }}
            </span>
            <span class="text-soft text-meta whitespace-nowrap">
              {{ group.count }} · {{ formatMoney(totals[group.kind]) }}
            </span>
          </div>
          <div v-for="row in group.rows" :key="row.id" class="border-line border-t">
            <label class="gap-item py-item flex min-h-16 items-center">
              <span class="gap-bond grid min-w-0 flex-1">
                <span class="gap-item flex min-w-0 items-center">
                  <span
                    class="size-2 flex-none rounded-[2px]"
                    :class="SWATCH[group.kind]"
                    aria-hidden="true"
                  ></span>
                  <span class="truncate text-[16px] font-bold">{{ row.name }}</span>
                </span>
                <span class="text-muted text-meta ps-group truncate tabular-nums">
                  {{ previousName }} {{ row.prev }}
                </span>
                <NeonWealthCloseNote
                  :id="`close-note-${row.id}`"
                  :note="noteOf(row.kind, row.id)"
                  class="ps-group"
                />
              </span>
              <span class="gap-item flex flex-none items-baseline">
                <NeonWealthCloseField
                  :data-close-field="row.id"
                  :field="edit.field(row.kind, row.id)"
                  :label="row.aria"
                  :placeholder="row.placeholder"
                  :filled="noteOf(row.kind, row.id)?.filled ?? false"
                  :described-by="describedBy(row.kind, row.id)"
                  class="w-[clamp(112px,38cqi,150px)]"
                  @input="(text) => edit.set(row.kind, row.id, text)"
                />
                <span class="font-display text-muted text-[16px]" aria-hidden="true">€</span>
              </span>
            </label>
            <NeonWealthCloseReasons
              v-if="noteOf(row.kind, row.id)?.pending"
              :id="`close-reason-${row.id}`"
              :account-id="row.id"
              :name="row.name"
              :reasons="noteOf(row.kind, row.id)?.reasons ?? []"
              class="-mbs-item ps-group pbe-item"
            />
          </div>
        </div>
        <div class="border-line mt-sibling gap-sibling pt-group grid border-t">
          <div class="gap-sibling flex items-center justify-between">
            <span
              class="text-note min-w-0"
              :class="valid ? 'text-soft' : 'text-loss'"
              role="status"
              data-close-status
              >{{ action.text }}</span
            >
            <NeonButton v-if="changes > 0" class="flex-none" @click="edit.discard">
              Descartar
            </NeonButton>
          </div>
          <NeonButton variant="primary" class="w-full" :disabled="action.locked" @click="close">
            {{ action.label }}
          </NeonButton>
        </div>
      </section>
    </template>

    <section
      v-else
      aria-labelledby="wealth-history-title"
      class="bg-panel border-line rounded-card gap-sibling px-sibling py-group grid min-w-0 border"
    >
      <h2 id="wealth-history-title" class="text-block-title font-extrabold">Cada mes</h2>
      <p class="text-soft text-note pbe-item">Pulsa un mes para abrir su saldo.</p>
      <ul>
        <li v-for="entry in history" :key="entry.month">
          <button
            type="button"
            :aria-current="entry.month === snapshotMonth ? 'date' : undefined"
            :aria-label="entry.aria"
            class="border-line text-text outline-accent gap-x-sibling gap-y-bond py-item grid min-h-16 w-full grid-cols-[minmax(0,1fr)_auto] items-center border-t text-start focus-visible:outline-2 focus-visible:-outline-offset-2"
            @click="open(entry.month)"
          >
            <span class="gap-item flex min-w-0 items-center text-[16px] font-extrabold">
              <span
                class="size-2 flex-none rounded-full border-[1.5px]"
                :class="entry.closed ? 'border-text bg-text' : 'border-muted'"
                aria-hidden="true"
              ></span>
              {{ entry.label }}
            </span>
            <span
              class="font-display text-end text-[15px] font-semibold whitespace-nowrap tabular-nums"
              >{{ entry.net }}</span
            >
            <span class="text-muted text-meta ps-group col-span-full">{{ entry.summary }}</span>
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>
