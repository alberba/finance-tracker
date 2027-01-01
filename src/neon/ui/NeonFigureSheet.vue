<script setup lang="ts" generic="Key extends string">
import { computed, shallowRef, useTemplateRef, watch } from 'vue'

import NeonButton from './NeonButton.vue'
import NeonDetailPanel from './NeonDetailPanel.vue'
import type { FigureStep } from './figure-step'
import NeonFigureField from './NeonFigureField.vue'
import { swapView } from './view-swap'

// Figures of a form typed large and one after another, over the screen they
// belong to (DESIGN.md, «Cifra grande»). What is typed is in the form at once:
// closing loses nothing. `next` says which one follows, if any.
const props = defineProps<{
  steps: readonly FigureStep<Key>[]
  /** `seen`: those already shown since it opened. */
  next: (key: Key, seen: ReadonlySet<Key>) => Key | null
}>()
/** The figure on screen; null closes the sheet. */
const current = defineModel<Key | null>({ required: true })
const emit = defineEmits<{ input: [key: Key, text: string] }>()
defineSlots<{
  details?: (scope: { step: FigureStep<Key> }) => unknown
  hint?: (scope: { step: FigureStep<Key> }) => unknown
}>()

const body = useTemplateRef<HTMLElement>('body')
// The last one stays while the sheet slides out.
const shown = shallowRef<Key | null>(null)
const seen = shallowRef<ReadonlySet<Key>>(new Set())
watch(
  current,
  (key, before) => {
    if (key === null) return
    shown.value = key
    seen.value = new Set([...(before ? seen.value : []), key])
  },
  { immediate: true },
)
const step = computed(() => props.steps.find(({ key }) => key === shown.value))
const following = computed(() =>
  shown.value === null ? null : props.next(shown.value, seen.value),
)
const open = computed({
  get: () => current.value !== null,
  set: (value) => {
    if (!value) current.value = null
  },
})

function focusFigure(): void {
  body.value?.querySelector('input')?.focus({ preventScroll: true })
}

async function advance(): Promise<void> {
  const key = following.value
  if (key === null) {
    current.value = null
    return
  }
  await swapView(() => (current.value = key), 'next')
  focusFigure()
}
</script>

<template>
  <NeonDetailPanel
    v-model:open="open"
    :title="step?.title ?? ''"
    :kicker="step?.kicker"
    @opened="focusFigure"
  >
    <div v-if="step" ref="body" class="gap-item grid grid-cols-[minmax(0,1fr)]">
      <slot name="details" :step="step" />
      <NeonFigureField
        :key="step.key"
        :text="step.text"
        :label="step.label"
        :caption="step.caption"
        :placeholder="step.placeholder"
        :currency="step.currency"
        :decimals="step.decimals"
        :signed="step.signed"
        :sums="step.sums"
        :invalid="step.invalid"
        :described-by="step.describedBy"
        @input="emit('input', step.key, $event)"
        @submit="advance"
      >
        <slot name="hint" :step="step" />
      </NeonFigureField>
    </div>
    <template #footer>
      <NeonButton variant="primary" class="min-h-13.5 w-full" data-figure-next @click="advance">
        {{ following === null ? 'Listo' : 'Siguiente' }}
      </NeonButton>
    </template>
  </NeonDetailPanel>
</template>
