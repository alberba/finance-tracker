<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'

import { useFieldError } from '../../ui/field-error'
import NeonFieldError from '../../ui/NeonFieldError.vue'

// Field of the ledger tables of Configuración (DESIGN.md, Campo): it shows the
// saved value and sends it up with `commit` when the user leaves it or presses
// Enter. What `check` refuses is not sent up: it stays as typed with the reason
// under it. If the parent does not accept the change, the field goes back to the
// value it was given. With v-model it also follows each keystroke, which is
// how a new item keeps what is typed before «Añadir».
defineOptions({ inheritAttrs: false })
const props = withDefaults(
  defineProps<{
    modelValue: string
    label: string
    /** `figure` paints an amount (Unbounded) and `value` a short setting, both flush to the end. */
    kind?: 'text' | 'figure' | 'value'
    placeholder?: string
    type?: 'text' | 'password' | 'number'
    /** What is wrong with a value, or null when it can be saved. */
    check?: (value: string) => string | null
  }>(),
  { kind: 'text', placeholder: undefined, type: 'text', check: undefined },
)
const emit = defineEmits<{ commit: [value: string]; 'update:modelValue': [value: string] }>()

const text = ref(props.modelValue)
watch(
  () => props.modelValue,
  (value) => (text.value = value),
)

const fieldError = useFieldError({ value: text })

function commit(): void {
  if (text.value === props.modelValue || fieldError.error.value) return
  const problem = props.check?.(text.value)
  if (problem) return fieldError.mark('value', problem)
  emit('commit', text.value)
  void nextTick(() => (text.value = props.modelValue))
}

/** Checks what is typed; when it is refused, takes the focus to it and returns false. */
function validate(): boolean {
  const problem = props.check?.(text.value)
  if (problem) fieldError.refuse('value', problem)
  return !problem
}

defineExpose({ validate })
</script>

<template>
  <div class="gap-bond grid min-w-0">
    <input
      v-model="text"
      v-bind="{ ...$attrs, ...fieldError.attrs('value') }"
      :type="type"
      :inputmode="kind === 'figure' ? 'decimal' : undefined"
      :aria-label="label"
      :placeholder="placeholder"
      autocomplete="off"
      class="border-ctrl-line bg-panel text-text rounded-field outline-accent aria-invalid:border-loss placeholder:text-faint px-group box-border min-h-[46px] w-full min-w-0 border focus-visible:outline-2 focus-visible:outline-offset-2"
      :class="[
        kind === 'figure'
          ? 'font-display text-end text-[16px] font-semibold'
          : 'font-sans text-[16px] font-bold',
        kind === 'value' ? 'text-end' : '',
      ]"
      @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
      @change="commit"
      @keydown.enter="commit"
    />
    <NeonFieldError v-bind="fieldError.shown('value')" />
  </div>
</template>
