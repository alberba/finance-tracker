<script setup lang="ts">
import { computed } from 'vue'

import type { Benchmark } from '../../../domain/investment/benchmarks'
import type { ReturnMode } from '../../../domain/investment/view-model'
import NeonChoiceMenu, { type ChoiceGroup } from '../../ui/NeonChoiceMenu.vue'
import { TONE_TEXT, type LeadFigure, type Tone } from './view-model'

// The figures over the cover's chart: what the portfolio is worth, what it has
// won and how far it is from the index the chart draws, each under its label.
// While the chart is walked they are that month's. The index is picked from its
// label, in the lilac of its own line; how the return is measured, from the
// segmented control on the right.
const props = defineProps<{
  lead: LeadFigure
  /** What the value is «at» at rest: «Vale hoy». */
  valueLabel: string
  /** «último año»: what the gain and the TWR are of. */
  period: string
  difference: { text: string; tone: Tone } | null
  options: readonly Benchmark[]
  selected: string
  loading: boolean
  available: boolean
  method: ReturnMode
}>()

const emit = defineEmits<{ select: [id: string]; method: [method: ReturnMode] }>()

const METHODS: ReadonlyArray<{ value: ReturnMode; label: string; hint: string }> = [
  { value: 'simple', label: 'Simple', hint: 'Ganancia sobre lo que has puesto' },
  {
    value: 'twr',
    label: 'TWR',
    hint: 'Rentabilidad ponderada en el tiempo: no depende de cuándo aportas',
  },
]

const selectedName = computed(
  () => props.options.find((option) => option.id === props.selected)?.name ?? 'un índice',
)
const groups = computed<ChoiceGroup<string>[]>(() => [
  {
    key: 'index',
    value: props.selected,
    options: props.options.map(({ id, name, withoutDividends }) => ({
      value: id,
      label: withoutDividends ? `${name}, sin dividendos` : name,
    })),
  },
])

const FIGURE =
  'font-display m-0 text-figure-lg leading-none font-semibold tracking-[-0.035em] whitespace-nowrap tabular-nums'
const LABEL = 'text-muted text-base leading-snug font-semibold'
const SPLIT = 'border-line ps-card @5xl:ps-page border-s'
</script>

<template>
  <div
    class="gap-x-region gap-y-card relative z-20 flex flex-wrap items-end justify-between"
    data-investment-figures
  >
    <dl class="gap-y-card m-0 flex flex-wrap items-end" :aria-live="lead.when ? 'off' : 'polite'">
      <div class="gap-item pe-card @5xl:pe-page grid" data-investment-figure="value">
        <dt :class="LABEL">{{ lead.when ?? valueLabel }}</dt>
        <dd :class="FIGURE">{{ lead.value }}</dd>
      </div>
      <div
        class="gap-item pe-card @5xl:pe-page grid"
        :class="SPLIT"
        data-investment-figure="return"
      >
        <dt :class="LABEL">
          {{ method === 'simple' ? 'Ganancia' : 'Rentabilidad TWR' }} · {{ period }}
        </dt>
        <dd class="gap-x-sibling m-0 flex items-baseline">
          <span v-if="lead.gain" :class="[FIGURE, TONE_TEXT[lead.tone]]">{{ lead.gain }}</span>
          <span
            :class="[
              lead.gain
                ? 'font-display text-figure-block font-semibold whitespace-nowrap tabular-nums'
                : FIGURE,
              TONE_TEXT[lead.retTone],
            ]"
            >{{ lead.ret }}</span
          >
        </dd>
      </div>
      <div class="gap-item grid" :class="SPLIT" data-investment-benchmark>
        <dt class="gap-x-item flex flex-wrap items-baseline" :class="LABEL">
          Frente al
          <NeonChoiceMenu
            class="text-lilac"
            look="link"
            placement="start"
            :text="`Comparar con ${selectedName}`"
            :short-text="selectedName"
            label="Comparar con un índice"
            :groups="groups"
            @select="(_, id) => emit('select', id)"
          />
        </dt>
        <dd v-if="difference" :class="[FIGURE, TONE_TEXT[difference.tone]]">
          {{ difference.text }}
        </dd>
        <dd v-else class="text-muted text-figure-lg m-0 leading-none">
          <span class="text-base font-semibold tracking-normal">{{
            loading ? 'Cargando…' : available ? '—' : 'Sin datos'
          }}</span>
        </dd>
      </div>
    </dl>

    <div
      class="bg-panel2 rounded-pill gap-bond p-bond flex"
      role="group"
      aria-label="Cómo medir la rentabilidad"
    >
      <button
        v-for="option in METHODS"
        :key="option.value"
        type="button"
        :aria-pressed="method === option.value"
        :title="option.hint"
        class="rounded-pill outline-accent px-group min-h-9 text-sm font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.97] pointer-coarse:min-h-11"
        :class="
          method === option.value
            ? 'bg-sel-bg text-sel-text'
            : 'text-soft pointer-fine:hover:text-text'
        "
        @click="emit('method', option.value)"
      >
        {{ option.label }}
      </button>
    </div>
  </div>
</template>
