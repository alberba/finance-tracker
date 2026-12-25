<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'

import { useFieldError } from '../../ui/field-error'
import NeonFieldError from '../../ui/NeonFieldError.vue'
import { useFormDraft } from './form-draft'

// Field of the ledger tables of Configuración (DESIGN.md, Campo): it shows the
// saved value and sends it up with `commit` when the user leaves it or presses
// Enter. What `check` refuses is not sent up: it stays as typed with the reason
// under it. If the parent does not accept the change, the field goes back to the
// value it was given. With `save` it waits to know whether the change was saved:
// if not, what was typed comes back, and Enter tries again. With v-model it also
// follows each keystroke, which is how a new item keeps what is typed before «Añadir».
// With `draftKey`, what was refused comes back with its reason after leaving Configuración,
// unless the saved value has changed meanwhile.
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
    /** Saves the value instead of `commit`; false when it was not saved. */
    save?: (value: string) => Promise<boolean>
    /** Names the field in all of Configuración. */
    draftKey?: string
  }>(),
  {
    kind: 'text',
    placeholder: undefined,
    type: 'text',
    check: undefined,
    save: undefined,
    draftKey: undefined,
  },
)
const emit = defineEmits<{ commit: [value: string]; 'update:modelValue': [value: string] }>()

const text = ref(props.modelValue)
watch(
  () => props.modelValue,
  (value) => (text.value = value),
)

const fieldError = useFieldError({ value: text })

const NOT_SAVED = 'No se ha guardado.'

if (props.draftKey) {
  // `over` is the saved value it was typed over.
  const draft = useFormDraft(() =>
    text.value !== props.modelValue && (fieldError.error.value || props.check?.(text.value))
      ? { value: text.value, over: props.modelValue }
      : null,
  )
  const left = draft.open(props.draftKey, { value: props.modelValue, over: '' })
  if (left.over === props.modelValue && left.value !== props.modelValue) {
    text.value = left.value
    fieldError.mark('value', props.check?.(text.value) ?? NOT_SAVED)
  }
}

async function commit(): Promise<void> {
  if (text.value === props.modelValue || fieldError.error.value) return
  const problem = props.check?.(text.value)
  if (problem) return fieldError.mark('value', problem)
  const typed = text.value
  const saving = props.save?.(typed)
  if (!saving) emit('commit', typed)
  void nextTick(() => (text.value = props.modelValue))
  if ((await saving) !== false) return
  await nextTick()
  // Something else typed meanwhile stays.
  if (text.value !== props.modelValue) return
  text.value = typed
  fieldError.mark('value', NOT_SAVED)
}

/** Enter is prevented: its keypress would press the button of a dialog that `save` opens. */
function retry(): void {
  if (fieldError.error.value?.message === NOT_SAVED) fieldError.clear()
  void commit()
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
      @keydown.enter.prevent="retry"
    />
    <NeonFieldError v-bind="fieldError.shown('value')" />
  </div>
</template>
