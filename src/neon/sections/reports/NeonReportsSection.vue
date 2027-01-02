<script setup lang="ts">
import type { DiagnosticCode } from '../../../domain/reports/diagnostic'
import { lastReportOutcome } from '../../../lib/client/report-observations'
import { useScreenDiagnostic } from '../../reports/use-report-diagnostic'
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'

import { useReportsRoute } from '../../../composables/useReportsRoute'
import { useReportThread } from '../../../composables/useReportThread'
import type { NewReportCommentInput } from '../../../services/reports-api'
import { useReportsStore } from '../../../stores/reports'
import NeonButton from '../../ui/NeonButton.vue'
import NeonReportCard from './NeonReportCard.vue'
import NeonReportDetail from './NeonReportDetail.vue'
import NeonReportList from './NeonReportList.vue'
import { groupReports, noteArrivals, type ReportArrival } from './view-model'

// «Tus reportes» (DESIGN.md, Tus reportes): one column whose rows open in place.
// It is not a section of the menu: the shell mounts it at `/reportes` and the way
// in is the user menu, or «Más» on the mobile frame.
withDefaults(defineProps<{ isActive?: boolean }>(), { isActive: true })

const reportsStore = useReportsStore()
const { selectedNumber, select, backToList, focusEntry } = useReportsRoute()
const { detail, status, error, failure, pending, load, addComment, updateComment, removeComment } =
  useReportThread(selectedNumber)
useScreenDiagnostic('reports', () => {
  const checks: DiagnosticCode[] = []
  if (lastReportOutcome('reports') === 'reports-create-failed') checks.push('reports-create-failed')
  const report = detail.value?.report
  if (
    reportsStore.status === 'error' ||
    reportsStore.loadMoreError ||
    (report && !report.unavailable && report.duplicateLinkUnavailable)
  )
    checks.push('reports-follow-failed')
  if (failure.value || status.value === 'error' || status.value === 'unavailable') {
    checks.push('reports-thread-failed')
  }
  return {
    subview: selectedNumber.value === null ? 'list' : 'thread',
    checks: checks.length > 0 ? checks : ['insufficient'],
  }
})
const ready = computed(() => reportsStore.status === 'ready')
/** Reading or answering a report does not move its row until the page is left. */
const arrivals = shallowRef<ReadonlyMap<number, ReportArrival>>(new Map())
watch(
  () => reportsStore.reports,
  (reports) => {
    arrivals.value = noteArrivals(arrivals.value, reports)
  },
  { immediate: true },
)
const groups = computed(() => groupReports(reportsStore.reports, arrivals.value))
/** The open report's row: null also while its report is not among the loaded ones. */
const openRow = computed(() =>
  ready.value && reportsStore.reports.some((report) => report.number === selectedNumber.value)
    ? selectedNumber.value
    : null,
)
/** Opened by a link and not in the list: too old for the loaded pages, or not on the account. */
const standalone = computed(
  () => ready.value && selectedNumber.value !== null && openRow.value === null,
)
const moreNews = computed(
  () =>
    reportsStore.unseenCount - reportsStore.reports.filter((report) => report.hasUpdates).length,
)
/** The row that was pressed keeps the focus by itself. */
let pressed: number | null = null

watch(
  openRow,
  async (number) => {
    if (number === null) {
      pressed = null
      return
    }
    if (number !== pressed) await focusEntry(number)
  },
  { immediate: true, flush: 'post' },
)

async function toggle(number: number): Promise<void> {
  if (selectedNumber.value === number) {
    backToList()
    return
  }
  pressed = number
  select(number)
  // Folding the report above pulls this row up, maybe out of sight.
  await nextTick()
  document.querySelector(`[data-report-entry="${number}"]`)?.scrollIntoView?.({ block: 'nearest' })
}
const composerSavedSignal = ref(0)

watch(selectedNumber, (number) => {
  // A report created while this page is open is not in the list yet: opening it
  // («Ver reporte») reads the list again.
  if (number !== null && !reportsStore.reports.some((report) => report.number === number)) {
    void reportsStore.refresh()
  }
})

async function onAddComment(input: NewReportCommentInput): Promise<void> {
  if (await addComment(input)) composerSavedSignal.value += 1
}

/** El error de una edición es de ese editor: no pasa al siguiente. */
function onEditChange(): void {
  if (failure.value?.action === 'update') failure.value = null
}

onMounted(() => void reportsStore.refresh({ force: true }))

const detailProps = computed(() => ({
  issueNumber: selectedNumber.value ?? 0,
  detail: detail.value,
  status: status.value,
  error: error.value,
  failure: failure.value,
  pending: pending.value,
  composerSavedSignal: composerSavedSignal.value,
}))
const detailEvents = {
  retry: load,
  addComment: onAddComment,
  updateComment,
  removeComment,
  editChange: onEditChange,
  back: backToList,
}
</script>

<template>
  <section
    id="reports"
    class="gap-card @container mx-auto grid w-full max-w-220 min-w-0 grid-cols-[minmax(0,1fr)] content-start"
    aria-labelledby="reports-title"
  >
    <h1
      id="reports-title"
      tabindex="-1"
      class="font-display motion-safe:animate-rise text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
    >
      Tus reportes
    </h1>

    <NeonReportCard
      v-if="reportsStore.status === 'loading' || reportsStore.status === 'idle'"
      class="gap-group w-full"
      aria-busy="true"
      aria-labelledby="reports-loading"
    >
      <p id="reports-loading" class="text-muted text-note" role="status">Cargando tus reportes…</p>
      <ul class="flex flex-col" aria-hidden="true">
        <li
          v-for="width in ['72%', '54%', '64%', '46%']"
          :key="width"
          class="border-line gap-sibling py-item flex min-h-16 items-center border-t"
        >
          <span class="gap-item flex min-w-0 flex-1 flex-col">
            <span
              class="bg-panel2 motion-safe:animate-fade-in block h-3.5 rounded-full"
              :style="{ width }"
            ></span>
            <span class="bg-panel2 block h-2.5 w-[38%] rounded-full"></span>
          </span>
          <span class="bg-panel2 block h-3.5 w-11 shrink-0 rounded-full"></span>
        </li>
      </ul>
    </NeonReportCard>

    <NeonReportCard
      v-else-if="reportsStore.status === 'error'"
      class="gap-group w-full items-start"
      role="alert"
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
        {{ reportsStore.error }}
      </p>
      <p class="text-muted text-note">Tus reportes siguen guardados; solo falta leer su estado.</p>
      <NeonButton variant="primary" @click="reportsStore.refresh({ force: true })"
        >Reintentar</NeonButton
      >
    </NeonReportCard>

    <template v-else>
      <NeonReportDetail v-if="standalone" standalone v-bind="detailProps" v-on="detailEvents" />

      <section
        v-if="reportsStore.reports.length === 0 && !standalone"
        class="border-line rounded-card gap-item p-card grid min-w-0 border border-dashed"
        aria-labelledby="reports-empty-title"
        data-empty-state
      >
        <h2 id="reports-empty-title" class="text-block-title font-extrabold">
          Aún no has enviado ningún reporte.
        </h2>
        <p class="text-soft text-note">
          Ve a la pantalla que falla o que mejorarías,
          <span class="max-frame:hidden">pulsa «Reportar»</span
          ><span class="frame:hidden">abre «Más»</span> y señálalo.
        </p>
      </section>

      <NeonReportList
        v-for="group in groups"
        :key="group.title"
        :group="group"
        :selected-number="openRow"
        @toggle="toggle"
      >
        <NeonReportDetail v-bind="detailProps" v-on="detailEvents" />
      </NeonReportList>

      <div v-if="reportsStore.hasMore" class="gap-item grid justify-items-start">
        <p v-if="moreNews > 0" class="text-soft text-note">
          {{ moreNews }} con novedades entre los anteriores.
        </p>
        <NeonButton
          class="-ms-group"
          :disabled="reportsStore.loadingMore"
          @click="reportsStore.loadMore()"
        >
          {{ reportsStore.loadingMore ? 'Cargando…' : 'Cargar más reportes' }}
        </NeonButton>
        <p v-if="reportsStore.loadMoreError" class="text-loss text-note font-bold" role="alert">
          {{ reportsStore.loadMoreError }}
        </p>
      </div>
    </template>
  </section>
</template>
