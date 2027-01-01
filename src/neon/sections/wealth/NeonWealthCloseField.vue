<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'

import type { SnapshotField } from '../../../composables/useSnapshotEdit'
import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { formatNumber } from '../../../lib/format'
import { formatDecimalInput } from '../../../lib/number'
import { readSum } from '../../../lib/sum-input'
import { amountToEdit, sumKey } from '../../ui/sum-typing'

// The balance of one row of «Cerrar {mes}». At rest it reads like any other
// amount («8.611,86»); while it is being edited it is the plain text, so no
// thousands dot gets in the way of the keyboard, and a price that arrives
// meanwhile waits for the field to be left. It also takes a sum («1513,69 +
// 200»): what it comes to shows below, and stays in its place on leaving.
defineOptions({ inheritAttrs: false })

const props = defineProps<{
  field: SnapshotField | undefined
  label: string
  placeholder: string
  /** It shows a price the user has not touched. */
  filled: boolean
  describedBy?: string
}>()
const emit = defineEmits<{ input: [text: string]; reset: [] }>()
const { formatMoney } = useMoneyFormatter()

const input = useTemplateRef<HTMLInputElement>('input')
/** The text being edited; null at rest. */
const draft = ref<string | null>(null)
/** What the field had on entering it, for Escape. */
let entry = { text: '', typed: false }
const shown = computed(() => {
  if (draft.value !== null) return draft.value
  const { text = '', parsed = null, invalid = false } = props.field ?? {}
  return invalid || parsed === null ? text : formatNumber(parsed, 2)
})
const sum = computed(() => (draft.value === null ? null : readSum(draft.value)))
/** What gives the column its width: a sum goes over the previous month instead of widening it. */
const resting = computed(() => {
  if (!sum.value) return shown.value || props.placeholder
  return sum.value.problem ? props.placeholder : formatNumber(sum.value.value, 2)
})

/** Written at once, not on the next render, which would drop the caret or the selection. */
function put(text: string): void {
  draft.value = text
  if (input.value) input.value.value = text
}

function edit(): void {
  entry = { text: props.field?.text ?? '', typed: props.field?.typed ?? false }
  put(entry.text || amountToEdit(props.placeholder))
  input.value?.select()
}

function write(text: string, caret: number): void {
  put(text)
  input.value?.setSelectionRange(caret, caret)
  emit('input', text)
}

function type(event: Event): void {
  draft.value = (event.target as HTMLInputElement).value
  emit('input', draft.value)
}

/** Leaves the result of a sum in its place. */
function settle(): void {
  if (!sum.value || sum.value.problem) return
  const text = formatDecimalInput(sum.value.value)
  write(text, text.length)
}

function typeSum(event: Event): void {
  const key = event as InputEvent
  const typed = sumKey(key, props.placeholder)
  if (key.data !== '=' && !typed) return
  event.preventDefault()
  if (typed) write(typed.text, typed.caret)
  else settle()
}

function takeBack(): void {
  if (entry.typed) emit('input', entry.text)
  else emit('reset')
  put(entry.text || amountToEdit(props.placeholder))
  input.value?.select()
}

function leave(): void {
  // Without touching the caret, which would bring the focus back in Safari.
  if (sum.value && !sum.value.problem) emit('input', formatDecimalInput(sum.value.value))
  draft.value = null
}
</script>

<template>
  <!-- The text behind the input gives the field its width, so it grows with a long balance. -->
  <span
    :class="$attrs.class"
    class="font-display relative inline-grid text-[16px] font-semibold tabular-nums"
    :data-summing="sum ? '' : undefined"
  >
    <span class="px-group invisible min-h-[46px] border whitespace-pre" aria-hidden="true">{{
      resting
    }}</span>
    <span
      class="absolute inset-y-0 end-0 grid w-max max-w-80 min-w-full grid-cols-[minmax(0,1fr)]"
      :class="sum && 'z-10'"
    >
      <span
        class="px-group invisible overflow-hidden border whitespace-pre [grid-area:1/1]"
        aria-hidden="true"
        >{{ shown || placeholder }}</span
      >
      <input
        v-bind="{ ...$attrs, class: undefined }"
        ref="input"
        type="text"
        size="1"
        inputmode="decimal"
        autocomplete="off"
        :aria-label="label"
        :placeholder="placeholder"
        :value="shown"
        :aria-describedby="describedBy"
        :aria-invalid="field?.invalid ?? false"
        class="rounded-field placeholder:text-muted outline-accent px-group min-h-[46px] w-full min-w-0 border text-end [grid-area:1/1] focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-[border-color] motion-safe:duration-160"
        :class="[
          filled ? 'bg-panel2' : 'bg-panel',
          field?.edited ? 'border-accent' : filled ? 'border-transparent' : 'border-ctrl-line',
          field?.invalid ? 'text-loss' : 'text-text',
        ]"
        @focus="edit"
        @blur="leave"
        @beforeinput="typeSum"
        @input="type"
        @keydown.enter="settle"
        @keydown.esc="takeBack"
      />
    </span>
    <span
      v-if="sum"
      role="status"
      data-close-sum
      class="bg-panel2 border-ctrl-line rounded-field px-group py-item mt-item shadow-float absolute end-0 top-full z-10 border text-[14px] whitespace-nowrap"
      :class="sum.problem ? 'text-loss font-sans' : 'text-text'"
      >{{ sum.problem ?? `= ${formatMoney(sum.value)}` }}</span
    >
  </span>
</template>
