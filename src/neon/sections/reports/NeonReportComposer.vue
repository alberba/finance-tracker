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
import {
  ATTACHMENT_LIMITS,
  encodeAttachmentFile,
  readImageType,
  TEXTAREA_CLASS,
} from './attachment-files'
import NeonAttachmentChip from './NeonAttachmentChip.vue'
import NeonAttachmentPicker from './NeonAttachmentPicker.vue'
import NeonReportCard from './NeonReportCard.vue'

// «Nueva aclaración» (artboard «Mis reportes · 2560 px»): a reply on the
// report's thread, with up to three screenshots. The draft lives in the store and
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
    localError.value = 'Escribe una aclaración.'
    return
  }
  if (value.length > REPORTER_COMMENT_MAX_LENGTH) {
    localError.value = `La aclaración supera el límite de ${REPORTER_COMMENT_MAX_LENGTH} caracteres.`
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
  <NeonReportCard
    class="motion-safe:animate-rise gap-group [animation-delay:140ms]"
    aria-labelledby="reports-composer-title"
  >
    <div class="gap-bond flex flex-col">
      <h3 id="reports-composer-title" class="text-block-title font-extrabold">Nueva aclaración</h3>
      <p id="reports-composer-note" class="text-muted text-note">
        {{
          demo ? 'En la demo no se envían comentarios.' : 'Solo la ves tú y quien mantiene la app.'
        }}
      </p>
    </div>

    <form class="gap-group flex flex-col" novalidate @submit.prevent="onSubmit">
      <div class="gap-item flex flex-col">
        <textarea
          v-model="draft.text"
          :class="TEXTAREA_CLASS"
          class="min-h-30"
          name="text"
          aria-labelledby="reports-composer-title"
          aria-describedby="reports-composer-note"
          :maxlength="REPORTER_COMMENT_MAX_LENGTH"
          :disabled="busy"
          placeholder="Amplía, corrige o detalla lo que enviaste."
        ></textarea>
        <p
          v-if="draft.text.length >= COUNTER_FROM"
          class="font-display text-muted self-end text-[12px] font-semibold"
          aria-hidden="true"
        >
          {{ draft.text.length }}/{{ REPORTER_COMMENT_MAX_LENGTH }}
        </p>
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

      <div class="gap-x-group gap-y-item flex flex-wrap items-center">
        <NeonAttachmentPicker :disabled="busy" @pick="onFilesPicked" />
        <p v-if="draft.files.length > 0" class="text-muted text-meta min-w-55 flex-1">
          {{ ATTACHMENT_LIMITS }}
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

      <div class="flex justify-end @max-lg:*:w-full">
        <NeonButton type="submit" variant="primary" :disabled="busy" :aria-busy="busy && !demo">
          {{ busy && !demo ? 'Enviando…' : 'Enviar aclaración' }}
        </NeonButton>
      </div>
    </form>
  </NeonReportCard>
</template>
