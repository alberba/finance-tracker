<script setup lang="ts">
import { ISSUE_ATTACHMENT_TYPES } from '../../../domain/reports/issue-attachments'
import { ATTACHMENT_LIMITS } from './attachment-files'

// «Añadir capturas»: a pill that is a label around a visually hidden file
// input, so a click, the keyboard and a screen reader all reach the input. With `icon`,
// only the clip, for a row of its own controls.
defineProps<{ disabled?: boolean; icon?: boolean }>()
defineEmits<{ pick: [event: Event] }>()
</script>

<template>
  <label
    class="has-[:focus-visible]:outline-accent text-note relative inline-flex min-h-11 cursor-pointer items-center rounded-full has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50 has-[:focus-visible]:outline-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
    :class="
      icon
        ? 'text-soft pointer-fine:hover:bg-panel2 w-11 shrink-0 justify-center'
        : 'border-ctrl-line gap-item px-group self-start border font-extrabold has-[:focus-visible]:outline-offset-2'
    "
    :title="icon ? 'Añadir una imagen' : undefined"
  >
    <svg
      class="shrink-0"
      :class="icon ? 'size-5' : 'size-[18px]'"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path
        d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L10 17.5a2 2 0 0 1-3-3l7.5-7.5"
      />
    </svg>
    <template v-if="!icon">Añadir capturas</template>
    <input
      type="file"
      multiple
      :accept="ISSUE_ATTACHMENT_TYPES.join(',')"
      :disabled="disabled"
      class="sr-only"
      :aria-label="icon ? 'Añadir una imagen' : undefined"
      :aria-description="ATTACHMENT_LIMITS"
      @change="$emit('pick', $event)"
    />
  </label>
</template>
