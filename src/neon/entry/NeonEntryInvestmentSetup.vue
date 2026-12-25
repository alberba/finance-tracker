<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'

import {
  useInvestmentRequirement,
  type InvestmentRequirement,
} from '../../composables/useInvestmentRequirement'
import { withoutCurrency } from '../../lib/number'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSettingsStore } from '../../stores/settings'
import { useEntityActions } from '../sections/settings/entity-actions'
import NeonButton from '../ui/NeonButton.vue'
import NeonFieldError from '../ui/NeonFieldError.vue'
import { useFieldError } from '../ui/field-error'
import { ENTRY_FIELD_CLASS, ENTRY_LABEL_CLASS } from './entry-types'

// What is missing to write down an investment, created right in the sheet
// (#330): one row each, the one being created unfolded. The sheet shows it in
// place of the operation's fields and, on submit, calls `create()`.
const { missing: lacking } = useInvestmentRequirement()
/** What was missing when a creation started: nothing moves on until it is known to be saved. */
const held = ref<InvestmentRequirement[] | null>(null)
const missing = computed(() => held.value ?? lacking.value)
const creating = computed(() => held.value !== null)
const financialStateStore = useFinancialStateStore()
const settingsStore = useSettingsStore()
const cash = useEntityActions('cash')
const investment = useEntityActions('investment')

const WORDS: Record<InvestmentRequirement, { title: string; why: string; example: string }> = {
  cash: {
    title: 'Una cuenta',
    why: 'De donde sale el dinero de la compra.',
    example: 'Cuenta nómina',
  },
  investment: {
    title: 'Una cuenta de inversión',
    why: 'Donde quedan los títulos.',
    example: 'Trade Republic',
  },
  category: {
    title: 'Una categoría de inversión',
    why: 'Para agrupar tus operaciones.',
    example: 'Fondos',
  },
}
/** The category a new user starts with. */
const DEFAULT_CATEGORY = 'Inversión'

// What was asked for stays listed once created, with its name and a check.
const asked = [...missing.value]
const rows = computed(() =>
  [...new Set([...asked, ...missing.value])].map((key) => ({
    key,
    ...WORDS[key],
    done: !missing.value.includes(key),
  })),
)
const chosen = ref<InvestmentRequirement | null>(null)
const current = computed(() =>
  chosen.value && missing.value.includes(chosen.value) ? chosen.value : missing.value[0],
)

const initialName = (key: InvestmentRequirement | undefined) =>
  key === 'category' ? DEFAULT_CATEGORY : ''
const name = ref(initialName(current.value))
const balance = ref('')
const fieldError = useFieldError({ name, balance })
const nameInput = useTemplateRef<HTMLInputElement[]>('nameInput')

function createdName(key: InvestmentRequirement): string | undefined {
  if (key === 'cash') return financialStateStore.cashAccounts[0]?.name
  if (key === 'investment') return financialStateStore.activeInvestmentAccounts[0]?.name
  return undefined
}

function unfold(key: InvestmentRequirement | undefined): void {
  chosen.value = key ?? null
  name.value = initialName(key)
  balance.value = ''
  fieldError.clear()
  void nextTick(() => nameInput.value?.[0]?.focus())
}

const NAME_PROBLEM: Record<InvestmentRequirement, () => string | null> = {
  cash: () => cash.nameProblem(name.value),
  investment: () => investment.nameProblem(name.value),
  category: () => settingsStore.categoryNameProblem('investment', name.value),
}

const CREATE: Record<InvestmentRequirement, () => Promise<boolean>> = {
  cash: () => cash.add(name.value, balance.value),
  // Its purchases are written down afterwards: a starting value would count them twice.
  investment: () => investment.add(name.value, ''),
  category: async () => (await settingsStore.addCategory('investment', name.value)) !== null,
}

/** Creates the unfolded one and moves on to the next, or says under the field what is wrong. */
async function create(): Promise<void> {
  if (!current.value || creating.value) return
  const nameProblem = NAME_PROBLEM[current.value]()
  if (nameProblem) return fieldError.refuse('name', nameProblem)
  const balanceProblem = withoutCurrency(balance.value) ? cash.balanceProblem(balance.value) : null
  if (balanceProblem) return fieldError.refuse('balance', balanceProblem)
  held.value = missing.value
  const created = await CREATE[current.value]().finally(() => (held.value = null))
  if (created) unfold(missing.value[0])
}

defineExpose({ create, creating })
</script>

<template>
  <p class="text-soft text-[15px]">Antes de apuntar una inversión necesitas:</p>
  <ul
    class="border-ctrl-line rounded-card divide-line mbe-card px-group divide-y border border-dashed"
    aria-label="Lo que falta para apuntar una inversión"
  >
    <li
      v-for="row in rows"
      :key="row.key"
      class="gap-x-group gap-y-sibling py-sibling flex flex-wrap items-center"
      :data-investment-requirement="row.key"
    >
      <div class="gap-bond grid min-w-0 flex-1">
        <span class="text-[16px] font-bold wrap-anywhere">
          {{ (row.done && createdName(row.key)) || row.title }}
        </span>
        <span class="text-muted text-meta">{{ row.done ? `${row.title}, creada` : row.why }}</span>
      </div>
      <svg
        v-if="row.done"
        class="text-gain size-5 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m5 12 4 4L19 6" />
      </svg>
      <div v-else-if="row.key === current" class="gap-item flex basis-full flex-wrap items-end">
        <label :class="[ENTRY_LABEL_CLASS, 'flex-[1_1_9.5rem]']">
          Nombre
          <input
            ref="nameInput"
            v-model="name"
            name="requirementName"
            :readonly="creating"
            :placeholder="row.example"
            v-bind="fieldError.attrs('name')"
            :class="[ENTRY_FIELD_CLASS, 'placeholder:text-faint']"
          />
        </label>
        <label v-if="row.key === 'cash'" :class="[ENTRY_LABEL_CLASS, 'flex-[0_1_7.5rem]']">
          Saldo actual
          <input
            v-model="balance"
            name="requirementBalance"
            :readonly="creating"
            inputmode="decimal"
            placeholder="0,00"
            v-bind="fieldError.attrs('balance')"
            :class="[
              ENTRY_FIELD_CLASS,
              'font-display placeholder:text-faint text-end tabular-nums',
            ]"
          />
        </label>
        <NeonButton
          type="submit"
          class="ms-auto min-h-12"
          :aria-label="`Crear ${row.title.toLowerCase()}`"
        >
          Crear
        </NeonButton>
        <NeonFieldError v-bind="fieldError.shown('name')" class="basis-full" />
        <NeonFieldError v-bind="fieldError.shown('balance')" class="basis-full" />
      </div>
      <NeonButton v-else :aria-label="`Crear ${row.title.toLowerCase()}`" @click="unfold(row.key)">
        Crear
      </NeonButton>
    </li>
  </ul>
</template>
