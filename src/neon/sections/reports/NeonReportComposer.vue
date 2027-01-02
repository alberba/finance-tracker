<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { getAttachmentError } from '../../../domain/reports/issue-attachments'
import { REPORTER_COMMENT_MAX_LENGTH } from '../../../domain/reports/reporter-comment'
import { isDemoMode } from '../../../scripts/demo-mode'
import { newId } from '../../../lib/client/ids'
import type { ReportAttachment } from '../../../services/issue-report-api'
import type { NewReportCommentInput } from '../../../services/reports-api'
import { useReportsStore } from '../../../stores/reports'
import NeonButton from '../../ui/NeonButton.vue'
import { ATTACHMENT_LIMITS, encodeAttachmentFile, readImageType } from './attachment-files'
import NeonAttachmentChip from './NeonAttachmentChip.vue'
import NeonAttachmentPicker from './NeonAttachmentPicker.vue'

// The reply box of a report, with up to three screenshots. The draft lives in the
// store and
// is cleared when it went through; the parent then bumps `savedSignal`. In the
// demo it is disabled: nothing is sent.
const props = withDefaults(
  defineProps<{ issueNumber: number; pending: boolean; error: string; savedSignal?: number }>(),
  { savedSignal: 0 },
)
const emit = defineEmits<{ submit: [payload: NewReportCommentInput] }>()

const demo = isDemoMode()
/** The counter only shows near the limit. */
const COUNTER_FROM = REPORTER_COMMENT_MAX_LENGTH * 0.9

const draft = useReportsStore().draftFor(props.issueNumber)
const localError = ref('')
const announcement = ref('')
/** Covers the gap between the press and `props.pending`: encoding the files is async. */
const submitting = ref(false)
const busy = computed(() => demo || props.pending || submitting.value)
let nextId = Math.max(-1, ...draft.files.map((item) => item.id)) + 1

async function onFilesPicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const picked = Array.from(input.files ?? [])
  input.value = ''
  for (const file of picked) {
    const error = getAttachmentError(
      { name: file.name, size: file.size, type: await readImageType(file) },
      draft.files.length,
    )
    if (error) {
      localError.value = error
      return
    }
    draft.files.push({ id: nextId++, file })
  }
  localError.value = ''
}

function removeFile(id: number): void {
  // While it is being sent, the draft must stay the one that is cleared when it arrives.
  if (busy.value) return
  draft.files = draft.files.filter((item) => item.id !== id)
}

async function onSubmit(): Promise<void> {
  // The parent has not marked `pending` yet while the files are encoded: without
  // this guard two presses in a row would send the same reply twice.
  if (busy.value) return
  const value = draft.text.trim()
  if (!value) {
    localError.value = 'Escribe una respuesta.'
    return
  }
  if (value.length > REPORTER_COMMENT_MAX_LENGTH) {
    localError.value = `La respuesta supera el límite de ${REPORTER_COMMENT_MAX_LENGTH} caracteres.`
    return
  }
  localError.value = ''
  submitting.value = true
  const { requestId } = draft
  try {
    let attachments: ReportAttachment[]
    try {
      attachments = await Promise.all(draft.files.map(({ file }) => encodeAttachmentFile(file)))
    } catch {
      localError.value = 'No se pudieron leer los adjuntos. Inténtalo de nuevo.'
      return
    }
    emit('submit', { text: value, attachments, requestId })
  } finally {
    submitting.value = false
  }
}

watch(
  () => [draft.text, draft.files.length],
  () => {
    draft.requestId = newId()
  },
)

watch(
  () => props.savedSignal,
  () => {
    localError.value = ''
    announcement.value = 'Aclaración guardada.'
  },
)
</script>

<template>
  <form class="gap-item grid min-w-0" aria-label="Responder" novalidate @submit.prevent="onSubmit">
    <div
      class="border-ctrl-line rounded-field focus-within:outline-accent p-bond ps-group flex items-end border focus-within:outline-2"
    >
      <textarea
        v-model="draft.text"
        rows="1"
        class="placeholder:text-muted py-sibling field-sizing-content max-h-60 min-h-11 min-w-0 flex-1 resize-none bg-transparent text-[16px] outline-none"
        name="text"
        aria-label="Respuesta"
        aria-describedby="reports-composer-note"
        :maxlength="REPORTER_COMMENT_MAX_LENGTH"
        :disabled="busy"
        placeholder="Responder"
      ></textarea>
      <NeonAttachmentPicker icon :disabled="busy" @pick="onFilesPicked" />
      <NeonButton type="submit" :disabled="busy" :aria-busy="busy && !demo">
        {{ busy && !demo ? 'Enviando…' : 'Enviar' }}
      </NeonButton>
    </div>

    <ul
      v-if="draft.files.length > 0"
      class="gap-item flex flex-wrap"
      aria-label="Capturas adjuntas"
    >
      <NeonAttachmentChip
        v-for="item in draft.files"
        :key="item.id"
        :name="item.file.name"
        @remove="removeFile(item.id)"
      />
    </ul>

    <div class="gap-x-group flex flex-wrap items-center justify-between">
      <p id="reports-composer-note" class="text-muted text-meta">
        {{
          demo ? 'En la demo no se envían respuestas.' : 'Solo la ves tú y quien mantiene la app.'
        }}
        <template v-if="draft.files.length > 0">{{ ATTACHMENT_LIMITS }}</template>
      </p>
      <p
        v-if="draft.text.length >= COUNTER_FROM"
        class="font-display text-muted text-[12px] font-semibold"
        aria-hidden="true"
      >
        {{ draft.text.length }}/{{ REPORTER_COMMENT_MAX_LENGTH }}
      </p>
    </div>

    <p
      v-if="localError || error"
      class="bg-panel2 text-loss gap-sibling px-group py-sibling flex items-start rounded-[18px] text-[15px] font-bold"
      role="alert"
    >
      <svg
        class="mt-px size-5 shrink-0"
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
      {{ localError || error }}
    </p>

    <p class="sr-only" role="status">{{ busy && !demo ? 'Enviando…' : announcement }}</p>
  </form>
</template>
