<script setup lang="ts">
import { formatMoney } from '../../../lib/format'
import { formatDecimalInput } from '../../../lib/number'
import NeonButton from '../../ui/NeonButton.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import { useNeonBudgetScreens } from './budget-screens'
import NeonBudgetSubscriptionLink from './NeonBudgetSubscriptionLink.vue'
import { usePrepareSession } from './prepare-session'
import {
  barLabel,
  prepareKicker,
  prepareLede,
  rowNote,
  shareText,
  showUseAverage,
  stepFor,
  stepValue,
} from './prepare-view-model'

// «Hacer el presupuesto» (artboard «Presupuesto · 2560 px», #433): the plan of
// next month, a stepper per category and the split of the income beside it.
const screens = useNeonBudgetScreens()
const {
  view,
  target,
  groups,
  figure,
  free,
  start,
  drafts,
  repeat,
  confirmation,
  values,
  currentName,
  targetName,
  closedCount,
  options,
  repeatText,
  spendLegend,
  segments,
  freeWeight,
  freeShare,
  groupTotal,
  pickStart,
  setValue,
  onInput,
  onBlur,
  save,
} = usePrepareSession()

const iconButton =
  'border-ctrl-line text-text outline-accent grid size-11 flex-none place-items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:active:scale-[0.93]'
</script>

<template>
  <div class="gap-card @container grid min-w-0 content-start">
    <button
      type="button"
      class="text-text outline-accent rounded-pill gap-item pr-group pl-sibling inline-flex min-h-11 items-center self-start py-0 text-[14px] font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
      @click="screens.go('month')"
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
      Este mes
    </button>

    <template v-if="!target">
      <h1
        id="budget-title"
        tabindex="-1"
        class="font-display text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
      >
        Hacer el presupuesto
      </h1>
      <NeonEmptyState role="status">No hay un mes siguiente que preparar este año.</NeonEmptyState>
    </template>

    <template v-else>
      <header class="gap-x-card gap-y-group flex flex-wrap items-end justify-between">
        <div class="gap-item grid min-w-0">
          <p class="text-muted text-label tracking-label font-extrabold uppercase">
            {{ prepareKicker(view.year, target) }}
          </p>
          <h1
            id="budget-title"
            tabindex="-1"
            class="font-display text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
          >
            Hacer el presupuesto
          </h1>
          <p class="text-soft max-w-[60ch] text-[16px]">{{ prepareLede(closedCount) }}</p>
        </div>
        <div class="gap-item grid justify-items-end">
          <span class="text-muted text-label tracking-label font-extrabold uppercase">
            Empezar desde
          </span>
          <div
            role="group"
            aria-label="Empezar desde"
            class="bg-panel2 rounded-pill gap-bond p-bond inline-flex max-w-full"
          >
            <button
              v-for="option in options"
              :key="option.mode"
              type="button"
              :aria-pressed="start === option.mode"
              class="outline-accent rounded-pill px-sibling min-h-9 text-[14px] font-extrabold whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2"
              :class="start === option.mode ? 'bg-sel-bg text-sel-text' : 'text-soft'"
              @click="pickStart(option.mode)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>
      </header>

      <div class="gap-card grid min-w-0 items-start @[980px]:grid-cols-[minmax(0,1fr)_440px]">
        <div class="gap-group grid min-w-0">
          <NeonBudgetSubscriptionLink :year="view.year" :month="target" />
          <section
            v-for="group in groups"
            :key="group.type"
            :aria-labelledby="`prepare-${group.id}`"
            class="bg-panel border-line rounded-card p-card grid min-w-0 border"
          >
            <div
              class="gap-x-group gap-y-bond pb-sibling flex flex-wrap items-baseline justify-between"
            >
              <div class="gap-sibling flex min-w-0 items-baseline">
                <span
                  class="size-2.5 flex-none rounded-[3px]"
                  :class="group.swatch"
                  aria-hidden="true"
                ></span>
                <span class="grid min-w-0">
                  <h2 :id="`prepare-${group.id}`" class="text-[18px] font-extrabold">
                    {{ group.label }}
                  </h2>
                  <span class="text-muted text-[13px]">
                    {{ group.rows.length ? group.note : 'Sin categorías' }}
                  </span>
                </span>
              </div>
              <span class="gap-item flex items-baseline">
                <span
                  class="font-display text-[20px] font-semibold tracking-[-0.02em] tabular-nums"
                >
                  {{ formatMoney(groupTotal(group.type)?.total ?? 0) }}
                </span>
                <span v-if="!group.income" class="text-muted text-[13px] font-bold">
                  {{ shareText(groupTotal(group.type)?.share ?? null) }}
                </span>
              </span>
            </div>
            <ul v-if="group.rows.length" class="m-0 list-none p-0">
              <li
                v-for="row in group.rows"
                :key="row.key"
                class="border-line gap-x-group gap-y-item py-item flex min-h-16 flex-wrap items-center border-t"
              >
                <span class="grid min-w-0 flex-[1_1_200px]">
                  <span class="truncate text-[16px] font-bold">{{ row.label }}</span>
                  <span class="text-muted text-[13px]">{{ rowNote(row, currentName) }}</span>
                </span>
                <button
                  v-if="showUseAverage(row, values[row.key] ?? 0)"
                  type="button"
                  :aria-label="`Usar la media de ${formatMoney(row.average)} en ${row.category}`"
                  class="text-muted outline-accent min-h-11 flex-none text-[13px] font-bold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
                  @click="setValue(row.key, row.average ?? 0)"
                >
                  Usar media
                </button>
                <span class="gap-item ml-auto flex flex-none items-center">
                  <button
                    type="button"
                    :class="iconButton"
                    :aria-label="`Restar ${stepFor(row.type, values[row.key] ?? 0)} € a ${row.category}`"
                    @click="setValue(row.key, stepValue(row.type, values[row.key] ?? 0, -1))"
                  >
                    <svg
                      class="size-5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      aria-hidden="true"
                    >
                      <path d="M5 12h14" />
                    </svg>
                  </button>
                  <label class="gap-item flex items-center">
                    <span class="sr-only">{{ row.category }} en {{ targetName }}, en euros</span>
                    <input
                      type="text"
                      inputmode="decimal"
                      :value="drafts[row.key] ?? formatDecimalInput(values[row.key] ?? 0)"
                      class="bg-panel text-text outline-accent rounded-field font-display px-group min-h-[46px] w-[104px] border text-end text-[15px] font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2"
                      :class="row.key in drafts ? 'border-accent' : 'border-ctrl-line'"
                      @input="onInput(row.key, $event)"
                      @blur="onBlur(row.key)"
                    />
                    <span class="text-muted text-[14px]" aria-hidden="true">€</span>
                  </label>
                  <button
                    type="button"
                    :class="iconButton"
                    :aria-label="`Sumar ${stepFor(row.type, values[row.key] ?? 0)} € a ${row.category}`"
                    @click="setValue(row.key, stepValue(row.type, values[row.key] ?? 0, 1))"
                  >
                    <svg
                      class="size-5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      aria-hidden="true"
                    >
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </button>
                </span>
              </li>
            </ul>
          </section>
        </div>

        <aside
          aria-labelledby="prepare-split-title"
          class="bg-panel border-line rounded-card top-card gap-group p-card sticky grid min-w-0 border"
        >
          <div class="gap-sibling flex items-baseline justify-between">
            <h2 id="prepare-split-title" class="text-[18px] font-extrabold">Reparto del mes</h2>
            <span class="text-muted text-[14px]">
              Entra <b class="text-text font-extrabold">{{ formatMoney(figure.income) }}</b>
            </span>
          </div>
          <div
            role="img"
            :aria-label="barLabel(groups, figure)"
            class="gap-bond flex h-1.5 min-w-0"
          >
            <span
              v-for="segment in segments"
              :key="segment.key"
              class="rounded-pill min-w-0"
              :class="segment.swatch"
              :style="{ flex: `${segment.weight} 1 0px` }"
            ></span>
            <span
              v-if="freeWeight > 0.005"
              class="rounded-pill bg-grid min-w-0"
              :style="{ flex: `${freeWeight} 1 0px` }"
            ></span>
            <span
              v-if="!segments.length && freeWeight <= 0.005"
              class="bg-grid rounded-pill flex-1"
            ></span>
          </div>
          <ul class="m-0 list-none p-0">
            <li
              v-for="entry in spendLegend"
              :key="entry.g.type"
              class="border-line gap-sibling grid min-h-10 grid-cols-[14px_minmax(0,1fr)_auto_52px] items-center border-t"
            >
              <span
                class="size-2.5 rounded-[3px]"
                :class="entry.def.swatch"
                aria-hidden="true"
              ></span>
              <span class="text-[15px] font-bold">{{ entry.def.label }}</span>
              <span class="font-display text-[15px] font-semibold tabular-nums">
                {{ formatMoney(entry.g.total) }}
              </span>
              <span class="text-muted text-end text-[13px] font-bold">
                {{ shareText(entry.g.share) }}
              </span>
            </li>
            <li
              class="border-line gap-sibling grid min-h-10 grid-cols-[14px_minmax(0,1fr)_auto_52px] items-center border-t"
            >
              <span
                class="bg-grid border-ctrl-line size-2.5 rounded-[3px] border"
                aria-hidden="true"
              ></span>
              <span class="text-[15px] font-bold">Sin destino</span>
              <span class="font-display text-[15px] font-semibold tabular-nums">
                {{ formatMoney(freeWeight) }}
              </span>
              <span class="text-muted text-end text-[13px] font-bold">{{
                shareText(freeShare)
              }}</span>
            </li>
          </ul>
          <div class="bg-panel2 gap-bond px-group py-sibling grid rounded-[18px]">
            <span class="text-muted text-[14px] font-bold">{{ free.label }}</span>
            <span
              class="font-display text-[22px] font-semibold tracking-[-0.02em] tabular-nums"
              :class="free.tone === 'over' ? 'text-loss' : 'text-text'"
            >
              {{ formatMoney(figure.free) }}
            </span>
            <span class="text-muted text-[13px]">{{ free.note }}</span>
          </div>
          <label
            v-if="repeatText"
            class="text-soft gap-sibling flex min-h-11 cursor-pointer items-center text-[14px] font-semibold"
          >
            <input v-model="repeat" type="checkbox" class="accent-accent m-0 size-[18px]" />
            {{ repeatText }}
          </label>
          <NeonButton variant="primary" @click="save">Guardar presupuesto</NeonButton>
          <p v-if="confirmation" role="status" class="text-[14px] font-bold">{{ confirmation }}</p>
        </aside>
      </div>
    </template>
  </div>
</template>
