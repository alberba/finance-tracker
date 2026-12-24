<script setup lang="ts">
import { computed } from 'vue'

import type { ReportEntry } from '../../../domain/reports/report-entry'
import NeonButton from '../../ui/NeonButton.vue'
import NeonReportDot from './NeonReportDot.vue'
import { reportRow } from './view-model'

// The list of «Mis reportes» (artboard «Mis reportes · 2560 px»): one row per
// report, a real link so it opens in a new tab, with its status, the date it
// was sent and «Nuevo» while it has news the person has not read.
const props = defineProps<{
  reports: readonly ReportEntry[]
  selectedNumber: number | null
  /** Reports with news, counted by the server over all of them. */
  unseenCount: number
  hasMore: boolean
  loadingMore: boolean
  loadMoreError: string
}>()

const emit = defineEmits<{ select: [issueNumber: number]; loadMore: [] }>()

const rows = computed(() => props.reports.map(reportRow))

/** Lets Ctrl/Cmd/Shift/Alt and the middle button open the tab they mean to. */
function onSelect(event: MouseEvent, issueNumber: number): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
  event.preventDefault()
  emit('select', issueNumber)
}
</script>

<template>
  <section
    class="bg-panel border-line rounded-card motion-safe:animate-rise flex min-w-0 flex-col overflow-clip border [animation-delay:70ms]"
    aria-labelledby="reports-list-title"
    data-report-list
  >
    <h2 id="reports-list-title" class="sr-only">Tus reportes</h2>
    <p
      v-if="unseenCount > 0"
      class="text-muted text-meta border-line px-card py-sibling @max-lg:px-group border-b"
    >
      <span class="font-display text-accent-text font-semibold">{{ unseenCount }}</span>
      con novedades
    </p>

    <ul class="flex flex-col">
      <li v-for="row in rows" :key="row.number" class="border-line not-first:border-t">
        <a
          :href="`/reportes?reporte=${row.number}`"
          class="outline-accent gap-item px-card py-sibling @max-lg:px-group flex min-h-16 flex-col justify-center focus-visible:outline-2 focus-visible:-outline-offset-2 active:brightness-90"
          :class="
            row.number === selectedNumber
              ? 'bg-panel2 shadow-[inset_3px_0_0_var(--color-accent)]'
              : ''
          "
          :aria-current="row.number === selectedNumber ? 'true' : undefined"
          :data-report-entry="row.number"
          @click="onSelect($event, row.number)"
        >
          <span class="gap-sibling flex min-w-0 items-baseline">
            <span class="line-clamp-2 min-w-0 flex-1 text-[16px] leading-[1.3] font-bold">{{
              row.title ?? 'Reporte no disponible'
            }}</span>
            <span
              v-if="row.isNew"
              data-report-new
              class="text-label tracking-label text-accent-text gap-item inline-flex shrink-0 items-center font-extrabold uppercase"
            >
              <span aria-hidden="true" class="bg-accent size-2 rounded-full"></span>
              Nuevo
            </span>
            <span
              class="font-display shrink-0 text-[15px] leading-[1.3] font-semibold"
              :class="row.title === null ? 'text-muted' : ''"
              >#{{ row.number }}</span
            >
          </span>
          <span class="text-soft text-note gap-item flex min-w-0 items-center font-bold">
            <NeonReportDot :tone="row.dot" />
            <span class="min-w-0"
              >{{ row.status }} <span class="text-muted font-normal">· {{ row.date }}</span></span
            >
          </span>
        </a>
      </li>
    </ul>

    <div v-if="hasMore" class="gap-item border-line p-item grid justify-items-start border-t">
      <NeonButton :disabled="loadingMore" @click="emit('loadMore')">
        {{ loadingMore ? 'Cargando…' : 'Cargar más reportes' }}
      </NeonButton>
      <p v-if="loadMoreError" class="text-loss text-note px-group font-bold" role="alert">
        {{ loadMoreError }}
      </p>
    </div>
  </section>
</template>
