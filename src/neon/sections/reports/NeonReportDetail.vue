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
import NeonDisclosure from '../../ui/NeonDisclosure.vue'
import NeonReportComposer from './NeonReportComposer.vue'
import NeonReportSign from './NeonReportSign.vue'
import NeonReportMarkdown from './NeonReportMarkdown.vue'
import NeonReportThread from './NeonReportThread.vue'
import { detailStatus, sentLine } from './view-model'

// One report open in its row: its status line, the conversation, which starts with
// what the person sent, and the reply box. `standalone` when there is no row above
// it to say its title and status.
const props = defineProps<{
  issueNumber: number
  detail: ReportDetail | null
  status: ReportThreadStatus
  error: string
  failure: ThreadFailure | null
  pending: boolean
  composerSavedSignal: number
  standalone?: boolean
}>()

defineEmits<{
  back: []
  retry: []
  addComment: [input: NewReportCommentInput]
  updateComment: [commentId: number, input: ReportCommentUpdateInput]
  removeComment: [commentId: number]
  editChange: []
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
    root.value?.focus()
  } catch {
    withdrawError.value = 'No se pudo retirar el diagnóstico. Inténtalo de nuevo.'
  } finally {
    withdrawing.value = false
  }
}

const demo = isDemoMode()
const heading = useTemplateRef<HTMLElement>('heading')
const root = useTemplateRef<HTMLElement>('root')

const shown = computed(() =>
  (props.status === 'ready' || props.status === 'unavailable') && props.detail
    ? props.detail
    : null,
)
const view = computed(() =>
  shown.value ? detailStatus(shown.value.report, shown.value.threadIssue) : null,
)
const title = computed(() => shown.value?.report.title ?? `Reporte #${props.issueNumber}`)
const available = computed(() => shown.value !== null && !shown.value.report.unavailable)
const diagnosticExpiresAt = computed(() =>
  withdrawn.value === props.issueNumber ? null : (shown.value?.diagnosticExpiresAt ?? null),
)
/** What was sent with the report: the picture of what was pointed at comes first. */
const pictures = computed(() => shown.value?.attachments ?? [])
/** What opens the conversation; old reports only keep the text GitHub has. */
const opening = computed(() => shown.value?.original ?? shown.value?.issueDescription ?? null)
const currentText = computed(() => (shown.value?.original ? shown.value.issueDescription : null))
/** A closed thread takes no replies; the demo shows the form, disabled. */
const readOnly = computed(() => available.value && !shown.value?.canComment && !demo)

watch(
  () => props.status,
  async (status) => {
    if (status !== 'ready' && status !== 'unavailable') return
    await nextTick()
    heading.value?.focus()
  },
  // The detail can mount after its report loaded (the list was empty or still
  // loading when a link opened it): the heading takes the focus then too.
  { immediate: true },
)
</script>

<template>
  <div
    ref="root"
    class="gap-group grid min-w-0 grid-cols-[minmax(0,1fr)] outline-none"
    tabindex="-1"
    data-report-detail
  >
    <div v-if="status === 'loading' || status === 'idle'" class="gap-sibling grid" aria-busy="true">
      <p class="text-muted text-note" role="status">Cargando el reporte…</p>
      <span aria-hidden="true" class="bg-panel2 block h-3 w-1/3 rounded-full"></span>
      <span aria-hidden="true" class="bg-panel2 rounded-tile block h-20"></span>
    </div>

    <div v-else-if="status === 'error'" class="gap-sibling grid justify-items-start" role="alert">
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
    </div>

    <div v-else-if="status === 'notFound'" class="gap-sibling grid justify-items-start">
      <p class="text-[16px] font-bold">
        No encontramos el reporte #{{ issueNumber }} en tu cuenta.
      </p>
      <NeonButton variant="primary" @click="$emit('back')">Ver tus reportes</NeonButton>
    </div>

    <template v-else-if="shown && view">
      <h2
        v-if="standalone"
        ref="heading"
        tabindex="-1"
        class="font-display max-w-[34ch] text-[24px] leading-[1.15] font-bold tracking-[-0.03em] text-pretty outline-none"
      >
        {{ title }}
      </h2>
      <div
        class="gap-group grid grid-cols-[minmax(0,1fr)]"
        :class="pictures.length ? 'frame:grid-cols-[minmax(0,1fr)_17rem] frame:gap-x-card' : ''"
      >
        <figure
          v-if="pictures.length"
          class="gap-item frame:col-start-2 grid content-start justify-items-start"
          data-report-pictures
        >
          <a
            v-for="picture in pictures"
            :key="picture.url"
            :href="picture.url"
            target="_blank"
            rel="noopener noreferrer"
            class="outline-accent rounded-tile focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <img
              :src="picture.url"
              :alt="picture.name"
              class="border-line bg-panel2 rounded-tile max-h-64 max-w-full border"
            />
          </a>
          <figcaption v-if="shown.place" class="text-muted text-meta">{{ shown.place }}</figcaption>
        </figure>

        <div
          class="gap-group frame:col-start-1 frame:row-start-1 grid min-w-0 grid-cols-[minmax(0,1fr)] content-start"
        >
          <p v-if="standalone" class="text-muted text-note gap-x-item flex flex-wrap items-center">
            <NeonReportSign :sign="view.sign" :label="view.headline" />
            {{ sentLine(shown.report) }}
          </p>
          <p v-if="view.duplicateOf" class="text-soft text-note">
            Se sigue en «{{ view.duplicateOf }}».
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
          <NeonReportThread
            :issue-number="issueNumber"
            :opening="opening"
            :opening-date="shown.report.submittedAt"
            :items="shown.thread"
            :can-comment="shown.canComment"
            :pending="pending"
            :failure="failure"
            @edit-change="$emit('editChange')"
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
          <p v-else-if="readOnly" class="text-muted text-note" role="note">
            {{ view.headline }}. Ya no admite respuestas.
          </p>

          <div class="gap-x-group flex flex-wrap items-start">
            <a
              v-if="view.link"
              :href="view.link.href"
              target="_blank"
              rel="noopener noreferrer"
              class="outline-accent text-muted text-note gap-bond inline-flex min-h-11 items-center rounded-full font-bold underline underline-offset-4 focus-visible:outline-2"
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
            <NeonDisclosure
              v-if="currentText || diagnosticExpiresAt"
              label="Detalles"
              class="flex-1"
            >
              <div class="gap-group grid min-w-0 grid-cols-[minmax(0,1fr)]">
                <div v-if="currentText" class="gap-item grid min-w-0">
                  <h3 class="text-muted text-note font-bold">Texto actual en GitHub</h3>
                  <NeonReportMarkdown :source="currentText" />
                </div>
                <div
                  v-if="diagnosticExpiresAt"
                  class="gap-x-group flex flex-wrap items-center justify-between"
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
            </NeonDisclosure>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
