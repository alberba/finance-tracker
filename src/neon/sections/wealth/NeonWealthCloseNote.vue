<script setup lang="ts">
import type { CloseNote } from './view-model'

// How an investment's field in «Cerrar {mes}» was filled. What is left to
// write down carries the hollow dot of an open month.
defineProps<{ note: CloseNote | undefined }>()
</script>

<template>
  <span
    v-if="note"
    class="text-meta gap-item flex min-w-0 items-center"
    :class="note.pending ? 'text-text font-extrabold' : 'text-muted'"
    :data-close-pending="note.pending || undefined"
  >
    <span
      v-if="note.pending"
      class="border-text size-2 flex-none rounded-full border-[1.5px]"
      aria-hidden="true"
    ></span>
    <span class="truncate">{{ note.text }}</span>
  </span>
</template>
