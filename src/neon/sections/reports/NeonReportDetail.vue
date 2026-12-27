<script setup lang="ts">
import { computed, ref, nextTick, useTemplateRef, watch } from 'vue'

import type { ReportDetail } from '../../../domain/reports/report-entry'
import type { ReportThreadStatus, ThreadFailure } from '../../../composables/useReportThread'
import { runClientHttp } from '../../../lib/client/runtime'
import { formatLongDate } from '../../../lib/format'
import { withdrawReportDiagnostic } from '../../../services/reports-api'
import { isDemoMode } from '../../../scripts/demo-mode'
import type { NewReportCommentInput, ReportCommentUpdateInput } from '../../../services/reports-api'
import NeonButton from '../../ui/NeonButton.vue'
import NeonReportCard from './NeonReportCard.vue'
import NeonReportComposer from './NeonReportComposer.vue'
import NeonReportDot from './NeonReportDot.vue'
import NeonReportMarkdown from './NeonReportMarkdown.vue'
import NeonReportThread from './NeonReportThread.vue'
import { detailStatus, sentLine } from './view-model'

// The detail of one report (artboard «Mis reportes · 2560 px»): its title, its
// status, the thread and the reply form. Loading, a failed load, a report that
// is not on the account and one that is gone from GitHub each have their own
// block (artboard «· estados en escritorio»).
const props = defineProps<{
  issueNumber: number
  detail: ReportDetail | null
  status: ReportThreadStatus
  error: string
  failure: ThreadFailure | null
  pending: boolean
  editingCommentId: number | null
  composerSavedSignal: number
}>()

defineEmits<{
  back: []
  retry: []
  addComment: [input: NewReportCommentInput]
  updateComment: [commentId: number, input: ReportCommentUpdateInput]
  removeComment: [commentId: number]
  'update:editingCommentId': [commentId: number | null]
}>()

const withdrawn = ref<number | null>(null)
const withdrawError = ref('')
const withdrawing = ref(false)

async function withdrawDiagnostic(): Promise<void> {
  const number = props.issueNumber
  withdrawing.value = true
  withdrawError.value = ''
  try {
    await runClientHttp(withdrawReportDiagnostic(number))
    withdrawn.value = number
    await nextTick()
    heading.value?.focus()
  } catch {
    withdrawError.value = 'No se pudo retirar el diagnóstico. Inténtalo de nuevo.'
  } finally {
    withdrawing.value = false
  }
}

const demo = isDemoMode()
const heading = useTemplateRef<HTMLElement>('heading')

const shown = computed(() =>
  (props.status === 'ready' || props.status === 'unavailable') && props.detail
    ? props.detail
    : null,
)
const view = computed(() =>
  shown.value ? detailStatus(shown.value.report, shown.value.threadIssue) : null,
)
const title = computed(() => {
  const report = shown.value?.report
  return report && !report.unavailable ? report.title : `Reporte #${props.issueNumber}`
})
const available = computed(() => shown.value !== null && !shown.value.report.unavailable)
const diagnosticExpiresAt = computed(() =>
  withdrawn.value === props.issueNumber ? null : (shown.value?.diagnosticExpiresAt ?? null),
)
const hasSubmission = computed(() => {
  const value = shown.value
  return Boolean(
    value?.original ||
    value?.attachments?.length ||
    value?.issueDescription ||
    diagnosticExpiresAt.value,
  )
})
/** A closed thread takes no replies; the demo shows the form, disabled. */
const readOnly = computed(() => shown.value !== null && !shown.value.canComment && !demo)

watch(
  () => props.status,
  async (status) => {
    if (status !== 'ready') return
    await nextTick()
    heading.value?.focus()
  },
  // The detail can mount after its report loaded (the list was empty or still
  // loading when a link opened it): the heading takes the focus then too.
  { immediate: true },
)
</script>

<template>
  <div class="gap-card flex min-w-0 flex-col" data-report-detail>
    <div class="@3xl:hidden">
      <NeonButton class="-ms-group" data-report-back @click="$emit('back')"
        >← Mis reportes</NeonButton
      >
    </div>

    <NeonReportCard
      v-if="status === 'loading' || status === 'idle'"
      class="gap-group"
      aria-busy="true"
    >
      <p class="text-muted text-note" role="status">Cargando el reporte…</p>
      <span aria-hidden="true" class="bg-panel2 block h-[22px] w-3/5 rounded-full"></span>
      <span aria-hidden="true" class="bg-panel2 block h-3 w-1/3 rounded-full"></span>
      <span aria-hidden="true" class="bg-panel2 block h-30 rounded-[18px]"></span>
    </NeonReportCard>

    <NeonReportCard v-else-if="status === 'error'" class="gap-group items-start" role="alert">
      <p class="text-muted text-label tracking-label font-extrabold uppercase">
        Reporte #{{ issueNumber }}
      </p>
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
        {{ error }}
      </p>
      <NeonButton variant="primary" @click="$emit('retry')">Reintentar</NeonButton>
    </NeonReportCard>

    <NeonReportCard v-else-if="status === 'notFound'" class="gap-group items-start">
      <p class="text-muted text-label tracking-label font-extrabold uppercase">
        Reporte #{{ issueNumber }}
      </p>
      <p class="text-[16px] font-bold">No encontramos este reporte en tu cuenta.</p>
      <NeonButton variant="primary" @click="$emit('back')">Volver a Mis reportes</NeonButton>
    </NeonReportCard>

    <template v-else-if="shown && view">
      <header class="gap-item flex min-w-0 flex-col">
        <p class="text-muted text-label tracking-label font-extrabold uppercase">
          Reporte #{{ issueNumber }}
        </p>
        <h2
          ref="heading"
          tabindex="-1"
          class="font-display max-w-[34ch] text-[24px] leading-[1.15] font-bold tracking-[-0.03em] text-pretty outline-none"
        >
          {{ title }}
        </h2>
        <div class="text-muted text-note gap-x-sibling flex flex-wrap items-center">
          <p class="gap-x-sibling flex flex-wrap items-center">
            <template v-if="view.dot">
              <span
                class="text-text gap-item inline-flex items-center font-extrabold"
                :data-report-status="issueNumber"
              >
                <NeonReportDot :tone="view.dot" size="md" />
                {{ view.headline }}
              </span>
            </template>
            {{ sentLine(shown.report) }}
          </p>
          <a
            v-if="view.link"
            :href="view.link.href"
            target="_blank"
            rel="noopener noreferrer"
            class="text-text outline-accent text-note -my-item gap-item inline-flex min-h-11 items-center rounded-full font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
          >
            <span
              >Ver <span class="sr-only">#{{ view.link.number }}</span> en GitHub</span
            >
            <svg
              class="size-4 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path
                d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"
              />
            </svg>
          </a>
        </div>
        <p v-if="view.duplicateOf" class="text-soft text-note">
          Cerrado como duplicado de «{{ view.duplicateOf }}».
        </p>
        <p
          v-if="view.warning"
          class="bg-panel2 gap-sibling px-group py-sibling flex items-start rounded-[18px] text-[15px] font-bold"
          role="note"
        >
          <svg
            class="text-accent-text mt-px size-5 shrink-0"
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
          {{ view.warning }}
        </p>
      </header>

      <NeonReportThread
        v-if="available"
        :items="shown.thread"
        :can-comment="shown.canComment"
        :read-only="readOnly"
        :pending="pending"
        :failure="failure"
        :editing-id="editingCommentId"
        @update:editing-id="$emit('update:editingCommentId', $event)"
        @update="(commentId, input) => $emit('updateComment', commentId, input)"
        @delete="(commentId) => $emit('removeComment', commentId)"
      />

      <NeonReportComposer
        v-if="shown.canComment || demo"
        :key="issueNumber"
        :issue-number="issueNumber"
        :pending="pending"
        :error="failure?.action === 'add' ? failure.message : ''"
        :saved-signal="composerSavedSignal"
        @submit="$emit('addComment', $event)"
      />

      <NeonReportCard
        v-if="hasSubmission"
        class="motion-safe:animate-rise [animation-delay:210ms]"
        aria-label="Lo que enviaste"
      >
        <details class="group">
          <summary
            class="text-block-title outline-accent gap-item -my-item flex min-h-11 cursor-pointer list-none items-center rounded-xs font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden"
          >
            Lo que enviaste
            <svg
              class="text-muted size-5 group-open:rotate-180 motion-safe:transition-transform motion-safe:duration-160"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </summary>
          <div class="gap-group pbs-group flex min-w-0 flex-col">
            <NeonReportMarkdown v-if="shown.original" :source="shown.original" />
            <ul v-if="shown.attachments?.length" aria-label="Capturas privadas">
              <li v-for="attachment in shown.attachments" :key="attachment.url">
                <a
                  :href="attachment.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-accent-text text-note underline"
                >
                  {{ attachment.name }}
                </a>
              </li>
            </ul>
            <div
              v-if="shown.issueDescription"
              class="gap-item border-line pbs-group flex min-w-0 flex-col not-first:border-t first:pbs-0"
            >
              <h3 class="text-muted text-note font-bold">Texto actual en GitHub</h3>
              <NeonReportMarkdown :source="shown.issueDescription" />
            </div>
            <div
              v-if="diagnosticExpiresAt"
              class="border-line gap-x-group pbs-item flex flex-wrap items-center justify-between not-first:border-t"
            >
              <p class="text-soft text-note">
                Diagnóstico disponible hasta el {{ formatLongDate(diagnosticExpiresAt) }}.
              </p>
              <NeonButton class="-mx-group" :disabled="withdrawing" @click="withdrawDiagnostic">
                Retirar diagnóstico
              </NeonButton>
              <p v-if="withdrawError" class="text-loss text-note basis-full" role="alert">
                {{ withdrawError }}
              </p>
            </div>
          </div>
        </details>
      </NeonReportCard>
    </template>
  </div>
</template>
