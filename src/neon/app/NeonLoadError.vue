<script setup lang="ts">
import { onMounted, useTemplateRef } from 'vue'

import { recoverFocus } from '../../lib/client/focus'
import NeonButton from '../ui/NeonButton.vue'

// What takes the place of a section when its data or its code could not be
// downloaded: one sentence and «Reintentar».
// `retried`: it is back after a «Reintentar» that failed, whose button took the focus with it.
const props = defineProps<{ message: string; busy?: boolean; retried?: boolean }>()
defineEmits<{ retry: [] }>()

const root = useTemplateRef<HTMLElement>('root')
onMounted(() => {
  if (props.retried) recoverFocus(root.value?.querySelector('button'))
})
</script>

<template>
  <div
    ref="root"
    class="bg-panel border-line rounded-card gap-group p-card flex w-full max-w-180 flex-col items-start border"
    role="alert"
    data-load-error
  >
    <p class="gap-sibling flex items-start text-[16px] font-bold">
      <svg
        class="text-loss mt-px size-5 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3l9.5 17h-19zM12 10v4M12 17h.01" />
      </svg>
      {{ busy ? 'Reintentando…' : message }}
    </p>
    <!-- Not `disabled`: that would drop the focus. -->
    <NeonButton
      class="aria-disabled:opacity-50"
      variant="primary"
      :aria-disabled="busy"
      @click="busy || $emit('retry')"
    >
      Reintentar
    </NeonButton>
  </div>
</template>
