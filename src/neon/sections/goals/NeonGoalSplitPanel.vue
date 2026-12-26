<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { keepUntouched } from '../../../lib/changed-fields'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import { roundMoney } from '../../../lib/money'
import { parseMoneyInput, withoutCurrency } from '../../../lib/number'
import { useFieldError } from '../../ui/field-error'
import NeonFieldError from '../../ui/NeonFieldError.vue'
import { amountText, clampAmount, MAX_MONTHLY, splitView, type GoalPlan } from './view-model'

// «Repartir el ahorro»: what is saved each month (the saving budget of this
// month, to start with) shared among the goals, ten euros at a time or typed.
// Each goal says where its share gets it; the bar shows the split and the
// foot what is left to assign. Saving keeps every goal's monthly amount.
const props = defineProps<{ plans: GoalPlan[]; saving: number; today: Date }>()
const emit = defineEmits<{ save: [amounts: Record<string, number>] }>()

const open = defineModel<boolean>('open', { required: true })
const { currency, currencySymbol } = useMoneyFormatter()

const FORM_ID = 'neon-goal-split-form'
/** One hue per goal, in order, as in the artboard. */
const HUES = ['bg-accent', 'bg-lilac', 'bg-peach', 'bg-lilac2', 'bg-lilac3', 'bg-neutral-bar']

const total = ref('')
const shares = reactive<Record<string, number>>({})
/** What is typed in a share while it is not a number yet. */
const drafts = reactive<Record<string, string>>({})
const NOT_AN_AMOUNT = 'Escribe un importe de 0 o más.'
/** The goal whose typed share was refused on saving. */
const refused = ref('')
const fieldError = useFieldError({ total, share: () => drafts[refused.value] })
/** The shares on opening: what still matches them was not changed by the person. */
let opened: Record<string, number> = {}

const savedShares = () => Object.fromEntries(props.plans.map((plan) => [plan.id, plan.monthly]))

watch(
  open,
  (isOpen) => {
    if (!isOpen) return
    const sum = props.plans.reduce((acc, plan) => acc + plan.monthly, 0)
    total.value = amountText(props.saving || sum)
    for (const key of Object.keys(shares)) delete shares[key]
    for (const key of Object.keys(drafts)) delete drafts[key]
    opened = savedShares()
    Object.assign(shares, opened)
  },
  { immediate: true },
)

/** An amount as it will be saved: yen have no decimals. */
function amountOf(value: number): number {
  return roundMoney(clampAmount(value, MAX_MONTHLY), currency.value)
}

const totalAmount = computed(() => {
  return amountOf(parseMoneyInput(total.value))
})
const view = computed(() =>
  splitView(props.plans, shares, totalAmount.value, props.today, currency.value),
)

function hue(index: number): string {
  return HUES[index % HUES.length]
}

function shareText(id: string): string {
  return drafts[id] ?? amountText(shares[id] ?? 0)
}

function step(id: string, delta: number): void {
  delete drafts[id]
  shares[id] = amountOf((shares[id] ?? 0) + delta)
}

function type(id: string, text: string): void {
  drafts[id] = text
  const value = parseMoneyInput(text)
  shares[id] = amountOf(value)
}

/** Empty is zero; anything else has to be an amount. */
function isWrong(text: string): boolean {
  return Boolean(withoutCurrency(text)) && !(parseMoneyInput(text) >= 0)
}

function save(): void {
  if (isWrong(total.value)) return fieldError.refuse('total', NOT_AN_AMOUNT)
  const wrong = props.plans.find(({ id }) => isWrong(drafts[id] ?? ''))
  if (wrong) {
    refused.value = wrong.id
    return fieldError.refuse('share', NOT_AN_AMOUNT)
  }
  emit('save', keepUntouched({ ...shares }, opened, savedShares()))
}

const iconButton =
  'border-ctrl-line text-text outline-accent grid size-11 shrink-0 place-items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]'
</script>

<template>
  <NeonDetailPanel v-model:open="open" title="Repartir el ahorro">
    <form
      :id="FORM_ID"
      class="gap-group frame:gap-card grid grid-cols-[minmax(0,1fr)]"
      autocomplete="off"
      @submit.prevent="save"
    >
      <div class="gap-item grid">
        <label
          class="text-muted gap-item grid min-w-0 grid-cols-[minmax(0,1fr)] text-[13px] font-bold"
        >
          Ahorras al mes
          <span
            class="border-ctrl-line gap-item has-aria-invalid:border-loss flex items-baseline border-b-2"
          >
            <input
              v-model="total"
              name="splitTotal"
              inputmode="decimal"
              v-bind="fieldError.attrs('total')"
              class="font-display text-text py-bond min-w-0 flex-1 bg-transparent text-[32px] font-bold tracking-[-0.02em] outline-none"
            />
            <span class="font-display text-muted text-[20px] font-bold" aria-hidden="true">{{
              currencySymbol
            }}</span>
          </span>
        </label>
        <NeonFieldError v-bind="fieldError.shown('total')" />
      </div>

      <span
        class="gap-bond flex h-3.5 overflow-clip rounded-[7px] shadow-[inset_0_0_0_1px_var(--color-ctrl-line)]"
        aria-hidden="true"
      >
        <span
          v-for="(segment, index) in view.segments"
          :key="segment.id"
          class="shrink-0"
          :class="hue(index)"
          :title="segment.name"
          :style="{ width: `${segment.width}%` }"
        ></span>
      </span>

      <ul>
        <li
          v-for="(row, index) in view.rows"
          :key="row.id"
          class="border-line gap-sibling py-sibling flex flex-wrap items-center border-t"
          :data-split-row="row.name"
        >
          <span class="gap-sibling flex min-w-0 flex-[1_1_10rem] items-start">
            <span
              class="mbs-item size-2.5 shrink-0 rounded-[3px]"
              :class="hue(index)"
              aria-hidden="true"
            ></span>
            <span class="gap-bond grid min-w-0">
              <span class="truncate text-[16px] font-bold">{{ row.name }}</span>
              <span class="text-meta" :class="row.late ? 'text-loss' : 'text-muted'">
                {{ row.line }}
              </span>
            </span>
          </span>
          <span class="gap-item ms-auto flex shrink-0 items-center" data-edits>
            <button
              type="button"
              :class="iconButton"
              :aria-label="`Restar 10 ${currencySymbol} a ${row.name}`"
              @click="step(row.id, -10)"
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
            <span
              class="border-ctrl-line bg-panel rounded-field gap-bond px-item has-aria-invalid:border-loss flex min-h-11 w-40 items-center border"
            >
              <input
                :value="shareText(row.id)"
                inputmode="decimal"
                :aria-label="`Al mes para ${row.name}`"
                v-bind="row.id === refused ? fieldError.attrs('share') : {}"
                class="font-display text-text min-w-0 flex-1 bg-transparent text-end text-[16px] font-semibold outline-none pointer-coarse:min-h-11"
                @input="type(row.id, ($event.target as HTMLInputElement).value)"
              />
              <span class="text-muted text-[14px]" aria-hidden="true">{{ currencySymbol }}</span>
            </span>
            <button
              type="button"
              :class="iconButton"
              :aria-label="`Sumar 10 ${currencySymbol} a ${row.name}`"
              @click="step(row.id, 10)"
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
          <NeonFieldError
            v-if="row.id === refused"
            v-bind="fieldError.shown('share')"
            class="basis-full text-end"
          />
        </li>
      </ul>

      <p
        class="border-line gap-sibling pbs-group flex items-baseline justify-between border-t"
        :class="view.rest.over ? 'text-loss' : 'text-text'"
        data-split-rest
      >
        <span class="text-[15px] font-bold">{{ view.rest.label }}</span>
        <span class="font-display text-[20px] font-bold tabular-nums">{{ view.rest.amount }}</span>
      </p>
    </form>

    <template #footer>
      <NeonButton @click="open = false">Cancelar</NeonButton>
      <NeonButton variant="primary" type="submit" :form="FORM_ID">Guardar reparto</NeonButton>
    </template>
  </NeonDetailPanel>
</template>
