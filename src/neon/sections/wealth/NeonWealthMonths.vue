<script setup lang="ts">
import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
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
const { formatMoney, currencySymbol } = useMoneyFormatter()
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
  table,
  close,
  discard,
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

    <h1
      id="wealth-title"
      tabindex="-1"
      class="font-display motion-safe:animate-rise text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
    >
      {{ title }}
    </h1>

    <NeonWealthEquation
      :totals="totals"
      :status="status"
      class="motion-safe:animate-rise motion-safe:[animation-delay:70ms]"
    />

    <div
      class="motion-safe:animate-rise gap-card grid min-w-0 grid-cols-1 items-stretch motion-safe:[animation-delay:140ms] @min-[1300px]:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]"
    >
      <section
        data-report-block="wealth-close"
        aria-labelledby="wealth-close-title"
        class="bg-panel border-line rounded-card p-card flex min-w-0 flex-col border"
      >
        <div class="gap-sibling flex items-start justify-between">
          <h2
            id="wealth-close-title"
            tabindex="-1"
            class="text-block-title font-extrabold outline-none"
          >
            {{ status.closed || status.coming ? 'Saldos de' : 'Cerrar' }} {{ monthLower }}
          </h2>
          <NeonMonthStepper
            :can-previous="previousMonth !== null"
            :can-next="nextMonth !== null"
            @step="stepMonth"
          />
        </div>
        <!-- Every row shares the columns, as wide as the longest balance of each. -->
        <div
          class="gap-x-group grid grid-cols-[minmax(0,1fr)_minmax(120px,auto)_minmax(160px,auto)]"
        >
          <div
            class="text-muted text-label tracking-label mt-card gap-x-group col-span-full grid grid-cols-subgrid items-end font-extrabold uppercase"
            aria-hidden="true"
          >
            <span>Cuenta o activo</span>
            <span class="text-end">{{ previousName }}</span>
            <span class="text-end">{{ monthName }}</span>
          </div>
          <div
            v-for="group in groups"
            :key="group.kind"
            class="col-span-full grid grid-cols-subgrid"
            :data-ledger-group="group.kind"
          >
            <div
              class="border-line gap-sibling pt-card pb-item col-span-full flex items-baseline justify-between border-t"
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
                {{ formatMoney(totals[group.kind]) }}
              </span>
            </div>
            <div
              v-for="row in group.rows"
              :key="row.id"
              class="border-line gap-x-group py-item group/row col-span-full grid min-h-16 grid-cols-subgrid items-center border-t"
            >
              <span class="grid min-w-0">
                <span class="truncate font-bold">{{ row.name }}</span>
                <NeonWealthCloseNote
                  :id="`close-note-${row.id}`"
                  :note="noteOf(row.kind, row.id)"
                />
              </span>
              <span
                class="font-display text-muted text-end text-[16px] font-semibold whitespace-nowrap group-has-data-summing/row:invisible"
              >
                {{ row.prev }}
              </span>
              <label class="gap-item flex min-w-0 items-center justify-end">
                <NeonWealthCloseField
                  :data-close-field="row.id"
                  :field="edit.field(row.kind, row.id)"
                  :label="row.aria"
                  :placeholder="row.placeholder"
                  :filled="noteOf(row.kind, row.id)?.filled ?? false"
                  :described-by="describedBy(row.kind, row.id)"
                  :disabled="status.coming"
                  class="flex-1"
                  @input="(text) => edit.set(row.kind, row.id, text)"
                  @reset="edit.reset(row.kind, row.id)"
                />
                <span class="font-display text-muted text-[16px]" aria-hidden="true">{{
                  currencySymbol
                }}</span>
              </label>
              <NeonWealthCloseReasons
                v-if="noteOf(row.kind, row.id)?.pending"
                :id="`close-reason-${row.id}`"
                :account-id="row.id"
                :name="row.name"
                :reasons="noteOf(row.kind, row.id)?.reasons ?? []"
                class="col-span-full"
              />
            </div>
          </div>
        </div>
        <div
          class="border-line gap-x-group gap-y-group pt-group mt-auto flex flex-wrap items-center justify-between border-t"
        >
          <div class="gap-bond text-note grid min-w-0 flex-[1_1_240px]">
            <span :class="valid ? 'text-muted' : 'text-loss'" role="status" data-close-status>{{
              action.text
            }}</span>
            <p v-if="warning" id="wealth-close-warning" class="text-soft">{{ warning }}</p>
          </div>
          <div class="gap-sibling flex items-center">
            <NeonButton v-if="changes > 0" @click="discard">Descartar</NeonButton>
            <NeonButton
              v-if="action.label"
              variant="primary"
              :disabled="action.locked"
              :aria-describedby="warning ? 'wealth-close-warning' : undefined"
              @click="close"
            >
              {{ action.label }}
            </NeonButton>
          </div>
        </div>
      </section>

      <NeonWealthMonthTable
        :table="table"
        :year="snapshotYear"
        :month="snapshotMonth"
        @pick="pick"
      />
    </div>
  </div>
</template>
