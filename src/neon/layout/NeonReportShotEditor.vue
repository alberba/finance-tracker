<script setup lang="ts">
import { onMounted, ref, useTemplateRef } from 'vue'

import NeonButton from '../ui/NeonButton.vue'
import type { ShotMark } from './capture-block'
import NeonReportMarks from './NeonReportMarks.vue'

// «Marcar»: the picture at its largest in the same card, to ring what fails and
// cover what should not be seen.
defineProps<{ src: string; alt: string; busy: boolean }>()
const emit = defineEmits<{ done: []; remove: []; retake: [] }>()
const marks = defineModel<ShotMark[]>('marks', { required: true })
const hideFigures = defineModel<boolean>('hideFigures', { required: true })

const TOOLS: ReadonlyArray<{ value: ShotMark['tool']; label: string }> = [
  { value: 'ring', label: 'Rodear' },
  { value: 'cover', label: 'Tapar' },
]
const tool = ref<ShotMark['tool']>('ring')
const tools = useTemplateRef<HTMLButtonElement[]>('tools')
onMounted(() => tools.value?.[0]?.focus())
</script>

<template>
  <!-- Escape goes back to the note, which is what closes the whole report. -->
  <div class="p-group gap-sibling grid" @keydown.esc.prevent.stop="emit('done')">
    <div class="bg-bg rounded-tile p-item grid place-items-center">
      <NeonReportMarks v-model="marks" :tool="tool">
        <img
          :src="src"
          :alt="alt"
          class="max-frame:max-h-90 block max-h-120 max-w-full rounded-xs"
          :class="busy ? 'opacity-50' : ''"
          draggable="false"
        />
      </NeonReportMarks>
    </div>
    <div class="gap-x-item flex flex-wrap items-center">
      <div class="bg-panel2 rounded-pill p-bond flex" role="group" aria-label="Herramienta">
        <button
          v-for="item in TOOLS"
          :key="item.value"
          ref="tools"
          type="button"
          class="rounded-pill outline-accent px-group text-note min-h-11 font-extrabold focus-visible:outline-2 focus-visible:-outline-offset-2"
          :class="tool === item.value ? 'bg-sel-bg text-sel-text' : 'text-soft'"
          :aria-pressed="tool === item.value"
          @click="tool = item.value"
        >
          {{ item.label }}
        </button>
      </div>
      <button
        type="button"
        class="outline-accent text-soft grid size-11 place-items-center rounded-full focus-visible:outline-2 disabled:opacity-40"
        aria-label="Deshacer la última marca"
        :disabled="marks.length === 0"
        @click="marks = marks.slice(0, -1)"
      >
        <svg
          class="size-5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M9 7L4 12l5 5M4 12h10a5 5 0 0 1 0 10h-2" />
        </svg>
      </button>
      <label class="text-soft text-note gap-item flex min-h-11 items-center font-bold">
        <input
          v-model="hideFigures"
          type="checkbox"
          class="accent-accent outline-accent size-4 focus-visible:outline-2"
          :aria-disabled="busy"
          @click="busy && $event.preventDefault()"
          @change="emit('retake')"
        />
        Tapar las cifras
      </label>
      <div class="ms-auto flex">
        <NeonButton @click="emit('remove')">Quitar</NeonButton>
        <NeonButton variant="primary" @click="emit('done')">Hecho</NeonButton>
      </div>
    </div>
  </div>
</template>
