<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { snapshotKey } from '../../../domain/wealth/view-model'
import { formatNumber } from '../../../lib/format'
import { readSum } from '../../../lib/sum-input'
import type { AccountKind } from '../../../scripts/types'
import NeonButton from '../../ui/NeonButton.vue'
import NeonFigureSheet from '../../ui/NeonFigureSheet.vue'
import NeonMonthStepper from '../../ui/NeonMonthStepper.vue'
import NeonWealthCloseNote from './NeonWealthCloseNote.vue'
import NeonWealthCloseReasons from './NeonWealthCloseReasons.vue'
import { useMonthClose } from './month-close'
import type { MonthEntry } from './mobile-view-model'
import { useNeonWealthScreens, type MonthsView } from './wealth-screens'

// «Balance por meses» in the mobile frame (artboard «Patrimonio · móvil ·
// Pixel 10»): the balance of the month on top, then either the form that
// closes it, one account per row, or «Cada mes», every month with its net
// worth. The same data and the same close as the desktop composition.
const screens = useNeonWealthScreens()
const { formatMoney, currencySymbol } = useMoneyFormatter()
const { monthsView } = storeToRefs(screens)
const {
  title,
  edit,
  totals,
  changes,
  valid,
  snapshotYear,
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
  warning,
  history,
  close,
  discard,
  focusTitle,
  pick,
  stepMonth,
} = useMonthClose()

const views = computed<{ value: MonthsView; label: string }[]>(() => [
  { value: 'close', label: status.value.coming ? 'Saldos' : 'Cerrar mes' },
  { value: 'history', label: 'Historial' },
])

const SWATCH: Record<AccountKind, string> = {
  cash: 'bg-faint',
  investment: 'bg-lilac',
  liability: 'bg-peach',
}

// A balance is typed large in a sheet, and from it the next account that still
// has to be written down: they are copied from the bank one after another.
const writing = ref<string | null>(null)
const rows = computed(() =>
  groups.value.flatMap((group) => group.rows.map((row) => ({ ...row, key: rowKey(row) }))),
)
const rowKey = ({ kind, id }: { kind: AccountKind; id: string }) => snapshotKey(kind, id)
const rowOf = (key: string) => rows.value.find((row) => row.key === key)
const steps = computed(() =>
  rows.value.map((row) => {
    const field = edit.field(row.kind, row.id)
    return {
      key: row.key,
      title: row.name,
      kicker: `${previousName.value} ${row.prev}`,
      label: row.aria,
      caption: 'Saldo',
      currency: currencySymbol.value,
      text: field?.text ?? '',
      placeholder: row.placeholder,
      invalid: field?.invalid,
      signed: row.kind === 'cash',
      sums: true,
      describedBy: 'wealth-close-hint',
    }
  }),
)

/** What the row shows: the balance as any other amount, or as typed while it is no number. */
function shownBalance({ kind, id }: { kind: AccountKind; id: string }): string {
  const field = edit.field(kind, id)
  if (!field || field.invalid || field.parsed === null) return field?.text ?? ''
  return formatNumber(field.parsed, 2)
}

function toWrite({ kind, id }: { kind: AccountKind; id: string }): boolean {
  const note = noteOf(kind, id)
  return !edit.field(kind, id)?.typed && (!note?.filled || note.pending)
}

function nextToWrite(key: string, seen: ReadonlySet<string>): string | null {
  if (status.value.closed) return null
  const at = rows.value.findIndex((row) => row.key === key)
  const around = [...rows.value.slice(at + 1), ...rows.value.slice(0, at)]
  return around.find((row) => !seen.has(row.key) && toWrite(row))?.key ?? null
}

function write(key: string, text: string): void {
  const row = rowOf(key)
  if (row) edit.set(row.kind, row.id, text)
}

function hintOf(key: string): string {
  const row = rowOf(key)
  const field = row && edit.field(row.kind, row.id)
  const sum = readSum(field?.text ?? '')
  if (sum) return sum.problem ?? `= ${formatMoney(sum.value)}`
  if (field?.invalid) return 'Escribe un número.'
  return row && field?.parsed === null ? `Vacío, se queda el calculado: ${row.placeholder}.` : ''
}

function open(entry: MonthEntry): void {
  pick(entry)
  monthsView.value = 'close'
  focusTitle()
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
      data-report-block="wealth-balance"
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
        v-for="option in views"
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
        data-report-block="wealth-close"
        aria-labelledby="wealth-close-title"
        class="bg-panel border-line rounded-card gap-sibling px-sibling py-group grid min-w-0 border"
      >
        <div class="gap-sibling flex items-start justify-between">
          <h2
            id="wealth-close-title"
            tabindex="-1"
            class="text-block-title font-extrabold outline-none"
          >
            Saldos de {{ monthLower }}
          </h2>
          <NeonMonthStepper
            :can-previous="previousMonth !== null"
            :can-next="nextMonth !== null"
            @step="stepMonth"
          />
        </div>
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
              {{ formatMoney(totals[group.kind]) }}
            </span>
          </div>
          <div v-for="row in group.rows" :key="row.id" class="border-line border-t">
            <button
              type="button"
              class="gap-item py-item outline-accent flex min-h-16 w-full flex-wrap items-center text-start focus-visible:outline-2 focus-visible:outline-offset-2"
              aria-haspopup="dialog"
              :aria-label="`${row.aria}: ${shownBalance(row) || row.placeholder}`"
              :aria-describedby="describedBy(row.kind, row.id)"
              :disabled="status.coming"
              :data-close-field="row.id"
              @click="writing = rowKey(row)"
            >
              <span class="gap-bond grid min-w-0 flex-[1_1_128px]">
                <span class="truncate text-[16px] font-bold">{{ row.name }}</span>
                <span class="text-muted text-meta tabular-nums">
                  {{ previousName }} <span class="whitespace-nowrap">{{ row.prev }}</span>
                </span>
                <NeonWealthCloseNote
                  :id="`close-note-${row.id}`"
                  :note="noteOf(row.kind, row.id)"
                />
              </span>
              <span
                class="bg-panel2 rounded-field px-group font-display ms-auto inline-flex min-h-[46px] flex-none items-center border text-[16px] font-semibold whitespace-nowrap tabular-nums motion-safe:transition-[border-color] motion-safe:duration-160"
                :class="[
                  edit.field(row.kind, row.id)?.edited ? 'border-accent' : 'border-transparent',
                  edit.field(row.kind, row.id)?.invalid
                    ? 'text-loss'
                    : shownBalance(row)
                      ? 'text-text'
                      : 'text-muted',
                ]"
              >
                {{ shownBalance(row) || row.placeholder }} {{ currencySymbol }}
              </span>
            </button>
            <NeonWealthCloseReasons
              v-if="noteOf(row.kind, row.id)?.pending"
              :id="`close-reason-${row.id}`"
              :account-id="row.id"
              :name="row.name"
              :reasons="noteOf(row.kind, row.id)?.reasons ?? []"
              class="-mbs-item pbe-item"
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
            <NeonButton v-if="changes > 0" class="flex-none" @click="discard">
              Descartar
            </NeonButton>
          </div>
          <p v-if="warning" id="wealth-close-warning" class="text-note text-soft">{{ warning }}</p>
          <NeonButton
            v-if="action.label"
            variant="primary"
            class="w-full"
            :disabled="action.locked"
            :aria-describedby="warning ? 'wealth-close-warning' : undefined"
            @click="close"
          >
            {{ action.label }}
          </NeonButton>
        </div>
      </section>
      <NeonFigureSheet v-model="writing" :steps="steps" :next="nextToWrite" @input="write">
        <template #hint="{ step }">
          <p
            id="wealth-close-hint"
            class="text-meta"
            :class="
              step.invalid
                ? 'text-loss font-bold'
                : readSum(step.text)
                  ? 'text-text font-bold'
                  : 'text-muted'
            "
            role="status"
          >
            {{ hintOf(step.key) }}
          </p>
        </template>
      </NeonFigureSheet>
    </template>

    <section
      v-else
      data-report-block="wealth-history"
      aria-labelledby="wealth-history-title"
      class="bg-panel border-line rounded-card px-sibling py-item min-w-0 border"
    >
      <h2 id="wealth-history-title" class="sr-only">Cada mes</h2>
      <ul>
        <li
          v-for="entry in history"
          :key="`${entry.year}-${entry.month}`"
          class="border-line not-first:border-t"
        >
          <button
            type="button"
            :aria-current="
              entry.year === snapshotYear && entry.month === snapshotMonth ? 'date' : undefined
            "
            :aria-label="entry.aria"
            class="text-text outline-accent gap-sibling flex min-h-13 w-full items-center justify-between text-start focus-visible:outline-2 focus-visible:-outline-offset-2"
            @click="open(entry)"
          >
            <span class="gap-x-item flex min-w-0 flex-wrap items-center text-[16px] font-extrabold">
              <span
                class="size-2 flex-none rounded-full border-[1.5px]"
                :class="entry.closed ? 'border-text bg-text' : 'border-muted'"
                aria-hidden="true"
              ></span>
              {{ entry.label }}
              <span v-if="!entry.closed" class="text-muted text-meta font-normal">Sin cerrar</span>
            </span>
            <span
              class="font-display text-end text-[15px] font-semibold whitespace-nowrap tabular-nums"
              >{{ entry.net }}</span
            >
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>
