<script setup lang="ts">
import type { DiagnosticCode } from '../../../domain/reports/diagnostic'
import { lastReportOutcome } from '../../../lib/client/report-observations'
import { useScreenDiagnostic } from '../../reports/use-report-diagnostic'
import { computed, onMounted, ref, watch } from 'vue'

import { useReportsRoute } from '../../../composables/useReportsRoute'
import { useReportThread } from '../../../composables/useReportThread'
import { requestReportDialogOpen } from '../../../scripts/report-dialog'
import type { NewReportCommentInput, ReportCommentUpdateInput } from '../../../services/reports-api'
import { useReportsStore } from '../../../stores/reports'
import NeonButton from '../../ui/NeonButton.vue'
import NeonReportCard from './NeonReportCard.vue'
import NeonReportDetail from './NeonReportDetail.vue'
import NeonReportList from './NeonReportList.vue'

// «Mis reportes» (artboards «Mis reportes · 2560 px» and
// «· estados en escritorio», #448): the list and the open report's thread side
// by side. It is not a section of the menu: the shell mounts it at `/reportes`
// and no entry is marked as current.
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
/** In a narrow page the open report takes the place of the list and its header. */
const detailOpen = computed(
  () =>
    selectedNumber.value !== null &&
    reportsStore.status === 'ready' &&
    reportsStore.reports.length > 0,
)
const editingCommentId = ref<number | null>(null)
const composerSavedSignal = ref(0)

watch(selectedNumber, (number) => {
  editingCommentId.value = null
  // A report created from the panel while this page is open is not in the list
  // yet: opening it (the «Ver en Mis reportes» link) reads the list again.
  if (number !== null && !reportsStore.reports.some((report) => report.number === number)) {
    void reportsStore.refresh()
  }
})

async function onAddComment(input: NewReportCommentInput): Promise<void> {
  if (await addComment(input)) composerSavedSignal.value += 1
}

/** El error de una edición es de ese editor: no pasa al siguiente. */
function setEditing(commentId: number | null): void {
  editingCommentId.value = commentId
  if (failure.value?.action === 'update') failure.value = null
}

async function onUpdateComment(commentId: number, input: ReportCommentUpdateInput): Promise<void> {
  if (await updateComment(commentId, input)) editingCommentId.value = null
}

onMounted(() => void reportsStore.refresh({ force: true }))

async function back(): Promise<void> {
  const previous = selectedNumber.value
  backToList()
  if (previous === null) return
  await focusEntry(previous)
}
</script>

<template>
  <section
    id="reports"
    class="gap-card @container mx-auto grid w-full max-w-[1640px] min-w-0 content-start"
    aria-labelledby="reports-title"
  >
    <div
      class="gap-x-card gap-y-sibling flex flex-wrap items-center justify-between"
      :class="detailOpen ? '@max-3xl:sr-only' : ''"
    >
      <h1
        id="reports-title"
        tabindex="-1"
        class="font-display motion-safe:animate-rise text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
      >
        Mis reportes
      </h1>
      <NeonButton
        v-if="reportsStore.status !== 'ready' || reportsStore.reports.length > 0"
        :class="detailOpen ? '@max-3xl:hidden' : '@max-lg:-ms-group'"
        @click="requestReportDialogOpen()"
      >
        <svg
          class="size-[18px] shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
        Crear reporte
      </NeonButton>
    </div>

    <NeonReportCard
      v-if="reportsStore.status === 'loading' || reportsStore.status === 'idle'"
      class="gap-group w-full max-w-180"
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
      class="gap-group w-full max-w-180 items-start"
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

    <section
      v-else-if="reportsStore.reports.length === 0"
      class="border-line rounded-card gap-group p-card flex w-full max-w-180 min-w-0 flex-col items-start border border-dashed"
      aria-labelledby="reports-empty-title"
      data-empty-state
    >
      <h2 id="reports-empty-title" class="text-block-title font-extrabold">
        Aún no has enviado ningún reporte.
      </h2>
      <NeonButton variant="primary" @click="requestReportDialogOpen()">Crear reporte</NeonButton>
    </section>

    <div v-else class="gap-card flex min-w-0 flex-wrap items-start">
      <div
        class="@3xl:top-card min-w-0 grow basis-105 self-start @3xl:sticky"
        :class="selectedNumber !== null ? '@max-3xl:hidden' : ''"
      >
        <NeonReportList
          :reports="reportsStore.reports"
          :selected-number="selectedNumber"
          :unseen-count="reportsStore.unseenCount"
          :has-more="reportsStore.hasMore"
          :loading-more="reportsStore.loadingMore"
          :load-more-error="reportsStore.loadMoreError"
          @select="select"
          @load-more="reportsStore.loadMore()"
        />
      </div>

      <div v-if="selectedNumber !== null" class="min-w-1/2 grow-999 basis-0 @max-3xl:min-w-full">
        <NeonReportDetail
          :issue-number="selectedNumber"
          :detail="detail"
          :status="status"
          :error="error"
          :failure="failure"
          :pending="pending"
          :editing-comment-id="editingCommentId"
          :composer-saved-signal="composerSavedSignal"
          @retry="load"
          @add-comment="onAddComment"
          @update-comment="onUpdateComment"
          @remove-comment="removeComment"
          @update:editing-comment-id="setEditing"
          @back="back"
        />
      </div>
      <div
        v-else
        class="border-line rounded-card p-card min-w-1/2 grow-999 basis-0 border border-dashed @max-3xl:hidden"
      >
        <p class="text-muted text-note">Selecciona un reporte para ver su estado y su hilo.</p>
      </div>
    </div>
  </section>
</template>
