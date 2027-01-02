<script setup lang="ts">
import NeonReportSign from './NeonReportSign.vue'
import type { ReportGroup } from './view-model'

// One group of «Tus reportes» (DESIGN.md, Tus reportes): its rows open in place, with the
// conversation in the slot. A real link, so it also opens in a new tab.
defineProps<{ group: ReportGroup; selectedNumber: number | null }>()
const emit = defineEmits<{ toggle: [issueNumber: number] }>()

/** Lets Ctrl/Cmd/Shift/Alt and the middle button open the tab they mean to. */
function onPress(event: MouseEvent, issueNumber: number): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
  event.preventDefault()
  emit('toggle', issueNumber)
}
</script>

<template>
  <section class="gap-item pbs-item grid min-w-0" :aria-label="group.title">
    <h2 class="text-muted text-note font-bold">{{ group.title }}</h2>
    <ul class="border-line border-b">
      <li v-for="row in group.rows" :key="row.number" class="border-line border-t">
        <h3>
          <a
            :href="`/reportes?reporte=${row.number}`"
            class="outline-accent gap-x-sibling py-sibling grid min-w-0 scroll-mbs-20 grid-cols-[auto_minmax(0,1fr)_auto] rounded-xs focus-visible:outline-2 focus-visible:outline-offset-4"
            :aria-expanded="row.number === selectedNumber"
            :data-report-entry="row.number"
            @click="onPress($event, row.number)"
          >
            <NeonReportSign :sign="row.sign" :label="row.status" />
            <span class="gap-bond grid min-w-0">
              <span
                class="text-[16px] leading-snug text-pretty wrap-anywhere"
                :class="row.isNew ? 'text-text font-extrabold' : 'text-soft font-bold'"
                >{{ row.title ?? `Reporte #${row.number}`
                }}<span v-if="row.isNew" class="sr-only" data-report-new> (nuevo)</span></span
              >
              <span
                v-if="row.line && row.number !== selectedNumber"
                class="text-note truncate font-normal"
                :class="row.isNew ? 'text-text' : 'text-muted'"
                >{{ row.line }}</span
              >
            </span>
            <span class="text-muted text-meta font-normal">{{ row.date }}</span>
          </a>
        </h3>
        <div
          v-if="row.number === selectedNumber"
          class="pbs-item pbe-card motion-safe:animate-fade-in ps-[calc(--spacing(6)+var(--spacing-sibling))]"
        >
          <slot />
        </div>
      </li>
    </ul>
  </section>
</template>
