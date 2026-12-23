<script setup lang="ts">
import { computed, ref } from 'vue'

import type { SnapshotField } from '../../../composables/useSnapshotEdit'
import { formatNumber } from '../../../lib/format'

// The balance of one row of «Cerrar {mes}». At rest it reads like any other
// amount («8.611,86»); while it is being edited it is the plain text, so no
// thousands dot gets in the way of the keyboard.
const props = defineProps<{
  field: SnapshotField | undefined
  label: string
  placeholder: string
  /** It shows a price the user has not touched. */
  filled: boolean
  describedBy?: string
}>()
const emit = defineEmits<{ input: [text: string] }>()

const focused = ref(false)
const shown = computed(() => {
  const { text = '', parsed = null, invalid = false } = props.field ?? {}
  return focused.value || invalid || parsed === null ? text : formatNumber(parsed, 2)
})

function edit(event: FocusEvent): void {
  focused.value = true
  const input = event.target as HTMLInputElement
  // Swapped here, not on the next render, which would drop the selection.
  input.value = props.field?.text ?? ''
  input.select()
}
</script>

<template>
  <input
    type="text"
    inputmode="decimal"
    autocomplete="off"
    :aria-label="label"
    :placeholder="placeholder"
    :value="shown"
    :aria-describedby="describedBy"
    :aria-invalid="field?.invalid ?? false"
    class="rounded-field font-display placeholder:text-muted outline-accent min-h-[46px] border px-3.5 text-end text-[16px] font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-[border-color] motion-safe:duration-160"
    :class="[
      filled ? 'bg-panel2' : 'bg-panel',
      field?.edited ? 'border-accent' : filled ? 'border-transparent' : 'border-ctrl-line',
      field?.invalid ? 'text-loss' : 'text-text',
    ]"
    @focus="edit"
    @blur="focused = false"
    @input="emit('input', ($event.target as HTMLInputElement).value)"
  />
</template>
