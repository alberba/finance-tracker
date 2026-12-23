<script setup lang="ts">
import { formatMoney } from '../../../lib/format'
import type { AccountKind } from '../../../scripts/types'
import NeonButton from '../../ui/NeonButton.vue'
import NeonMonthStepper from '../../ui/NeonMonthStepper.vue'
import NeonWealthEquation from './NeonWealthEquation.vue'
import NeonWealthMonthTable from './NeonWealthMonthTable.vue'
import NeonWealthCloseField from './NeonWealthCloseField.vue'
import NeonWealthCloseNote from './NeonWealthCloseNote.vue'
import NeonWealthCloseReasons from './NeonWealthCloseReasons.vue'
import { useMonthClose } from './month-close'
import { useNeonWealthScreens } from './wealth-screens'

// «Balance por meses»: close a month by writing down the real balance of
// each account (an empty field keeps the calculated one), next to every
// account at the close of each month. A month in the table opens it here.
const screens = useNeonWealthScreens()
const {
  year,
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
  table,
  close,
  pick,
  stepMonth,
} = useMonthClose()

const SWATCH: Record<AccountKind, string> = {
  cash: 'bg-faint',
  investment: 'bg-lilac',
  liability: 'bg-peach',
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
        width="18"
        height="18"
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

    <header
      class="motion-safe:animate-rise gap-x-card gap-y-sibling flex flex-wrap items-end justify-between"
    >
      <div class="gap-bond grid min-w-0">
        <p class="text-muted text-label tracking-label font-extrabold uppercase">
          Balance patrimonial · {{ year }}
        </p>
        <h1
          id="wealth-title"
          tabindex="-1"
          class="font-display text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
        >
          Balance por meses
        </h1>
      </div>
      <p class="text-soft max-w-[44ch] text-[16px]">
        Apunta cada mes el saldo real de tus cuentas, inversiones y deudas.
      </p>
    </header>

    <NeonWealthEquation
      :totals="totals"
      :status="status"
      class="motion-safe:animate-rise motion-safe:[animation-delay:70ms]"
    />

    <div
      class="motion-safe:animate-rise gap-card grid min-w-0 grid-cols-1 items-stretch motion-safe:[animation-delay:140ms] @min-[1300px]:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]"
    >
      <section
        aria-labelledby="wealth-close-title"
        class="bg-panel border-line rounded-card p-card flex min-w-0 flex-col border"
      >
        <div class="gap-sibling flex items-start justify-between">
          <h2 id="wealth-close-title" class="text-block-title font-extrabold">
            Cerrar {{ monthLower }}
          </h2>
          <NeonMonthStepper
            :can-previous="previousMonth !== null"
            :can-next="nextMonth !== null"
            @step="stepMonth"
          />
        </div>
        <p class="text-soft mt-sibling text-[16px]">
          Lo que dejes vacío toma el saldo calculado con tus movimientos.
        </p>
        <div
          class="text-muted text-label tracking-label mt-card gap-group grid grid-cols-[minmax(0,1fr)_120px_160px] items-end font-extrabold uppercase"
          aria-hidden="true"
        >
          <span>Cuenta o activo</span>
          <span class="text-end">{{ previousName }}</span>
          <span class="text-end">{{ monthName }}</span>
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
            <span class="text-muted text-note whitespace-nowrap">
              {{ group.count }} · {{ formatMoney(totals[group.kind]) }}
            </span>
          </div>
          <div
            v-for="row in group.rows"
            :key="row.id"
            class="border-line gap-x-group py-item grid min-h-16 grid-cols-[minmax(0,1fr)_120px_160px] items-center border-t"
          >
            <span class="gap-item flex min-w-0 items-center">
              <span
                class="size-2 flex-none rounded-[2px]"
                :class="SWATCH[group.kind]"
                aria-hidden="true"
              ></span>
              <span class="grid min-w-0">
                <span class="truncate font-bold">{{ row.name }}</span>
                <NeonWealthCloseNote
                  :id="`close-note-${row.id}`"
                  :note="noteOf(row.kind, row.id)"
                />
              </span>
            </span>
            <span
              class="font-display text-muted text-end text-[16px] font-semibold whitespace-nowrap"
            >
              {{ row.prev }}
            </span>
            <label class="gap-item flex min-w-0 items-baseline justify-end">
              <NeonWealthCloseField
                :data-close-field="row.id"
                :field="edit.field(row.kind, row.id)"
                :label="row.aria"
                :placeholder="row.placeholder"
                :filled="noteOf(row.kind, row.id)?.filled ?? false"
                :described-by="describedBy(row.kind, row.id)"
                class="w-full min-w-0"
                @input="(text) => edit.set(row.kind, row.id, text)"
              />
              <span class="font-display text-muted text-[16px]" aria-hidden="true">€</span>
            </label>
            <NeonWealthCloseReasons
              v-if="noteOf(row.kind, row.id)?.pending"
              :id="`close-reason-${row.id}`"
              :account-id="row.id"
              :name="row.name"
              :reasons="noteOf(row.kind, row.id)?.reasons ?? []"
              class="ps-group col-span-full"
            />
          </div>
        </div>
        <div
          class="border-line gap-x-group gap-y-group pt-group mt-auto flex flex-wrap items-center justify-between border-t"
        >
          <span
            class="text-note"
            :class="valid ? 'text-muted' : 'text-loss'"
            role="status"
            data-close-status
            >{{ action.text }}</span
          >
          <div class="gap-sibling flex items-center">
            <NeonButton v-if="changes > 0" @click="edit.discard">Descartar</NeonButton>
            <NeonButton variant="primary" :disabled="action.locked" @click="close">
              {{ action.label }}
            </NeonButton>
          </div>
        </div>
      </section>

      <NeonWealthMonthTable :table="table" :month="snapshotMonth" @pick="pick" />
    </div>
  </div>
</template>
