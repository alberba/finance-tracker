<script setup lang="ts" generic="Value extends string">
// A tonal track to choose one of a few options: a single tab stop, and the
// arrows move the choice. The caller names the group and sets its padding.
const props = defineProps<{ options: ReadonlyArray<{ value: Value; label: string }> }>()
const value = defineModel<Value>({ required: true })

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

function move(event: KeyboardEvent): void {
  const step = STEP[event.key]
  if (!step) return
  event.preventDefault()
  const current = props.options.findIndex((option) => option.value === value.value)
  const next = (current + step + props.options.length) % props.options.length
  value.value = props.options[next].value
  const group = event.currentTarget as HTMLElement
  group.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
}
</script>

<template>
  <div class="bg-bg rounded-field gap-bond flex" role="radiogroup" @keydown="move">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      role="radio"
      :aria-checked="value === option.value"
      :tabindex="value === option.value ? 0 : -1"
      class="px-item min-h-11 flex-1 rounded-lg text-[14px] font-extrabold underline-offset-4 focus-visible:underline focus-visible:outline-2 focus-visible:outline-transparent active:brightness-90 motion-safe:transition-colors motion-safe:duration-160"
      :class="value === option.value ? 'bg-accent/12 text-text' : 'text-soft'"
      @click="value = option.value"
    >
      {{ option.label }}
    </button>
  </div>
</template>
