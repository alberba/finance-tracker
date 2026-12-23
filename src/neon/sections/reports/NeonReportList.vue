<script setup lang="ts">
import { computed } from 'vue'

import type { ReportEntry } from '../../../domain/reports/report-entry'
import NeonButton from '../../ui/NeonButton.vue'
import NeonReportDot from './NeonReportDot.vue'
import { countsLine, reportRow } from './view-model'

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
const counts = computed(() => countsLine(props.reports.length, props.unseenCount))

/** Lets Ctrl/Cmd/Shift/Alt and the middle button open the tab they mean to. */
function onSelect(event: MouseEvent, issueNumber: number): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
  event.preventDefault()
  emit('select', issueNumber)
}
</script>

<template>
  <section
    class="bg-panel border-line rounded-card motion-safe:animate-rise gap-sibling px-card pt-card pb-sibling @max-lg:px-sibling @max-lg:pt-sibling @max-lg:pb-item flex min-w-0 flex-col overflow-clip border [animation-delay:70ms]"
    aria-labelledby="reports-list-title"
    data-report-list
  >
    <div
      class="gap-sibling @max-lg:px-bond @max-lg:pt-bond @max-lg:pb-bond flex items-baseline justify-between"
    >
      <h2 id="reports-list-title" class="text-block-title font-extrabold">Tus reportes</h2>
      <p class="text-muted text-meta">
        <span class="font-display text-soft text-meta font-semibold">{{ counts.sent }}</span>
        enviados<template v-if="counts.news !== null">
          ·
          <span class="font-display text-accent-text text-meta font-semibold">{{
            counts.news
          }}</span>
          con novedades</template
        >
      </p>
    </div>

    <ul class="-mx-card @max-lg:-mx-sibling flex flex-col">
      <li v-for="row in rows" :key="row.number" class="border-line border-t">
        <a
          :href="`/reportes?reporte=${row.number}`"
          class="outline-accent gap-group px-card py-item @max-lg:px-group flex min-h-16 items-start focus-visible:outline-2 focus-visible:-outline-offset-2 active:brightness-90"
          :class="
            row.number === selectedNumber
              ? 'bg-panel2 shadow-[inset_3px_0_0_var(--color-accent)]'
              : ''
          "
          :aria-current="row.number === selectedNumber ? 'true' : undefined"
          :data-report-entry="row.number"
          @click="onSelect($event, row.number)"
        >
          <span class="gap-item flex min-w-0 flex-1 flex-col">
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
            </span>
            <span class="text-soft text-note gap-item flex min-w-0 items-center font-bold">
              <NeonReportDot :tone="row.dot" />
              <span class="min-w-0">{{ row.status }}</span>
            </span>
            <span class="text-muted text-meta">{{ row.meta }}</span>
          </span>
          <span
            class="font-display shrink-0 text-[15px] leading-[1.3] font-semibold"
            :class="row.title === null ? 'text-muted' : ''"
            >#{{ row.number }}</span
          >
        </a>
      </li>
    </ul>

    <div v-if="hasMore" class="gap-item pb-item grid justify-items-start">
      <NeonButton :disabled="loadingMore" @click="emit('loadMore')">
        {{ loadingMore ? 'Cargando…' : 'Cargar más reportes' }}
      </NeonButton>
      <p v-if="loadMoreError" class="text-loss text-note px-group font-bold" role="alert">
        {{ loadMoreError }}
      </p>
    </div>
  </section>
</template>
