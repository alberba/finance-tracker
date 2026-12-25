<script setup lang="ts">
import { computed, ref } from 'vue'

import type { SnapshotField } from '../../../composables/useSnapshotEdit'
import { formatNumber } from '../../../lib/format'

// The balance of one row of «Cerrar {mes}». At rest it reads like any other
// amount («8.611,86»); while it is being edited it is the plain text, so no
// thousands dot gets in the way of the keyboard, and a price that arrives
// meanwhile waits for the field to be left.
defineOptions({ inheritAttrs: false })

const props = defineProps<{
  field: SnapshotField | undefined
  label: string
  placeholder: string
  /** It shows a price the user has not touched. */
  filled: boolean
  describedBy?: string
}>()
const emit = defineEmits<{ input: [text: string] }>()

/** The text being edited; null at rest. */
const draft = ref<string | null>(null)
const shown = computed(() => {
  if (draft.value !== null) return draft.value
  const { text = '', parsed = null, invalid = false } = props.field ?? {}
  return invalid || parsed === null ? text : formatNumber(parsed, 2)
})

function edit(event: FocusEvent): void {
  const input = event.target as HTMLInputElement
  draft.value = props.field?.text ?? ''
  // Swapped here, not on the next render, which would drop the selection.
  input.value = draft.value
  input.select()
}

function type(event: Event): void {
  draft.value = (event.target as HTMLInputElement).value
  emit('input', draft.value)
}
</script>

<template>
  <!-- The text behind the input gives the field its width, so it grows with a long balance. -->
  <span
    :class="$attrs.class"
    class="font-display inline-grid text-[16px] font-semibold tabular-nums"
  >
    <span class="px-group invisible border whitespace-pre [grid-area:1/1]" aria-hidden="true">{{
      shown || placeholder
    }}</span>
    <input
      v-bind="{ ...$attrs, class: undefined }"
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
      @blur="draft = null"
      @input="type"
    />
  </span>
</template>
