<script setup lang="ts">
import NeonButton from '../ui/NeonButton.vue'

// What takes the place of a section when its data or its code could not be
// downloaded: one sentence and «Reintentar».
defineProps<{ message: string; busy?: boolean }>()
defineEmits<{ retry: [] }>()
</script>

<template>
  <div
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
      {{ message }}
    </p>
    <NeonButton variant="primary" :disabled="busy" @click="$emit('retry')">Reintentar</NeonButton>
  </div>
</template>
