<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'

import { getAttachmentError } from '../../../domain/reports/issue-attachments'
import type { ThreadFailure } from '../../../composables/useReportThread'
import type { ThreadItem } from '../../../domain/reports/report-entry'
import { REPORTER_COMMENT_MAX_LENGTH } from '../../../domain/reports/reporter-comment'
import type { ReportAttachment } from '../../../services/issue-report-api'
import type { ReportCommentUpdateInput } from '../../../services/reports-api'
import { useReportsStore } from '../../../stores/reports'
import NeonButton from '../../ui/NeonButton.vue'
import NeonPopover from '../../ui/NeonPopover.vue'
import { encodeAttachmentFile, readImageType, TEXTAREA_CLASS } from './attachment-files'
import NeonAttachmentChip from './NeonAttachmentChip.vue'
import NeonAttachmentPicker from './NeonAttachmentPicker.vue'
import NeonReportCard from './NeonReportCard.vue'
import NeonReportMarkdown from './NeonReportMarkdown.vue'
import { threadPerson } from './view-model'

// «Hilo» of a report (artboard «Mis reportes · 2560 px»): what the maintainer
// answered and what the person added, oldest first. Only the person's own
// replies can be edited (in place) or deleted (after an inline confirmation),
// from the «⋯» menu; its card rises over the next one while the menu is open.
const props = defineProps<{
  issueNumber: number
  items: readonly ThreadItem[]
  canComment: boolean
  /** The thread is closed to new replies (and the demo, which shows a disabled form instead). */
  readOnly: boolean
  pending: boolean
  failure: ThreadFailure | null
}>()

const emit = defineEmits<{
  /** The editor opened or closed. */
  editChange: []
  update: [commentId: number, input: ReportCommentUpdateInput]
  delete: [commentId: number]
}>()

const { edits } = useReportsStore()
/** It lives in the store: it is still open after visiting another report or section. */
const edit = computed(() => (props.canComment ? edits.get(props.issueNumber) : undefined))
const editingId = computed(() => edit.value?.commentId ?? null)
const localError = ref('')
const editError = computed(
  () => localError.value || (props.failure?.action === 'update' ? props.failure.message : ''),
)
const attachmentNotice = ref('')
const confirmingId = ref<number | null>(null)
const cancelDeleteButton = useTemplateRef<InstanceType<typeof NeonButton>[]>('cancelDelete')
let nextFileId = Math.max(-1, ...(edit.value?.files ?? []).map((item) => item.id)) + 1

const people = computed(() => new Map(props.items.map((item) => [item.id, threadPerson(item)])))
const editingItem = computed(() => props.items.find((item) => item.id === editingId.value) ?? null)
/** A kept attachment shows the name GitHub gave it. */
const keptRows = computed(
  () =>
    editingItem.value?.attachments
      .filter((attachment) => edit.value?.kept.includes(attachment.url))
      .map((attachment) => ({ key: attachment.url, name: attachment.name })) ?? [],
)

function resetNotices(): void {
  localError.value = ''
  attachmentNotice.value = ''
}

async function startEdit(item: ThreadItem): Promise<void> {
  confirmingId.value = null
  resetNotices()
  edits.set(props.issueNumber, {
    commentId: item.id,
    text: item.text,
    kept: item.attachments.map((attachment) => attachment.url),
    files: [],
  })
  emit('editChange')
  await nextTick()
  document.querySelector<HTMLElement>(`[data-thread-item="${item.id}"] textarea`)?.focus()
}

function cancelEdit(): void {
  edits.delete(props.issueNumber)
  emit('editChange')
}

// Cancelled, or saved: the store then drops the edit.
watch(editingId, async (value, edited) => {
  if (value !== null) return
  resetNotices()
  await nextTick()
  if (confirmingId.value === null && edited !== null) focusMenu(edited)
})

function removeKept(url: string): void {
  if (!edit.value) return
  edit.value.kept = edit.value.kept.filter((current) => current !== url)
  attachmentNotice.value = 'El adjunto se eliminará al guardar los cambios.'
}

async function onFilesPicked(event: Event): Promise<void> {
  const current = edit.value
  if (!current) return
  const input = event.target as HTMLInputElement
  const picked = Array.from(input.files ?? [])
  input.value = ''
  for (const file of picked) {
    const error = getAttachmentError(
      { name: file.name, size: file.size, type: await readImageType(file) },
      current.kept.length + current.files.length,
    )
    if (error) {
      localError.value = error
      return
    }
    current.files.push({ id: nextFileId++, file })
  }
  localError.value = ''
}

function removeNewFile(id: number): void {
  if (!edit.value) return
  edit.value.files = edit.value.files.filter((file) => file.id !== id)
}

async function save(): Promise<void> {
  if (!edit.value) return
  const { commentId, kept, files } = edit.value
  const value = edit.value.text.trim()
  if (!value) {
    localError.value = 'Escribe una aclaración.'
    return
  }
  if (value.length > REPORTER_COMMENT_MAX_LENGTH) {
    localError.value = `La aclaración supera el límite de ${REPORTER_COMMENT_MAX_LENGTH} caracteres.`
    return
  }
  localError.value = ''
  let attachments: ReportAttachment[]
  try {
    attachments = await Promise.all(files.map(({ file }) => encodeAttachmentFile(file)))
  } catch {
    localError.value = 'No se pudieron leer los adjuntos. Inténtalo de nuevo.'
    return
  }
  emit('update', commentId, { text: value, keepAttachments: kept, attachments })
}

async function askDelete(item: ThreadItem): Promise<void> {
  if (editingId.value !== null) cancelEdit()
  confirmingId.value = item.id
  await nextTick()
  // The confirmation takes the focus, on the safe answer.
  const cancel = cancelDeleteButton.value?.[0]
  ;(cancel?.$el as HTMLElement | undefined)?.focus()
}

async function cancelDelete(item: ThreadItem): Promise<void> {
  confirmingId.value = null
  await nextTick()
  focusMenu(item.id)
}

function focusMenu(id: number): void {
  document.querySelector<HTMLElement>(`[data-thread-item="${id}"] [data-thread-menu]`)?.focus()
}

function confirmDelete(item: ThreadItem): void {
  confirmingId.value = null
  emit('delete', item.id)
}
</script>

<template>
  <NeonReportCard
    class="motion-safe:animate-rise gap-sibling relative [animation-delay:70ms] has-[[data-thread-menu][aria-expanded=true]]:z-10"
    aria-labelledby="reports-thread-title"
  >
    <h3 id="reports-thread-title" class="text-block-title font-extrabold">Hilo</h3>

    <p
      v-if="failure?.action === 'remove'"
      class="bg-panel2 text-loss text-note px-group py-sibling rounded-[14px] font-bold"
      role="alert"
    >
      {{ failure.message }}
    </p>

    <p v-if="items.length === 0" class="border-line text-muted text-note py-sibling border-t">
      Aún no hay respuestas.
    </p>

    <ol class="flex flex-col">
      <li
        v-for="item in items"
        :key="item.id"
        class="border-line gap-item py-group flex min-w-0 flex-col border-t"
        :data-thread-item="item.id"
      >
        <div class="gap-sibling flex min-w-0 items-center">
          <span
            aria-hidden="true"
            class="text-meta grid size-10 shrink-0 place-items-center rounded-full font-extrabold"
            :class="people.get(item.id)?.own ? 'bg-sel-bg text-sel-text' : 'bg-panel2 text-soft'"
            >{{ people.get(item.id)?.initial }}</span
          >
          <p class="flex min-w-0 flex-1 flex-col">
            <span class="text-[15px] font-extrabold wrap-anywhere">{{ item.author }}</span>
            <span class="text-muted text-meta">
              {{ people.get(item.id)?.role }} ·
              <time :datetime="item.createdAt">{{ people.get(item.id)?.when }}</time><template
                v-if="item.editedAt"
              >
                · editado</template
              >
            </span>
          </p>
          <NeonPopover
            v-if="
              (item.editable || item.deletable) &&
              canComment &&
              editingId !== item.id &&
              confirmingId !== item.id
            "
            class="[&>[role=dialog]]:p-item shrink-0 [&>[role=dialog]]:w-max"
            label="Acciones de la aclaración"
          >
            <template #trigger="{ toggle, expanded, panelId }">
              <button
                type="button"
                class="text-soft outline-accent grid size-11 place-items-center rounded-full focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50"
                aria-label="Acciones de la aclaración"
                aria-haspopup="dialog"
                :aria-expanded="expanded"
                :aria-controls="expanded ? panelId : undefined"
                :disabled="pending"
                data-thread-menu
                @click="toggle"
              >
                <svg class="size-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <circle cx="5" cy="12" r="1.8" />
                  <circle cx="12" cy="12" r="1.8" />
                  <circle cx="19" cy="12" r="1.8" />
                </svg>
              </button>
            </template>
            <div class="flex justify-end">
              <NeonButton v-if="item.editable" @click="startEdit(item)">Editar</NeonButton>
              <NeonButton danger @click="askDelete(item)">Borrar</NeonButton>
            </div>
          </NeonPopover>
        </div>

        <div
          v-if="editingId !== item.id"
          class="gap-sibling flex min-w-0 flex-col ps-13 @max-lg:ps-0"
        >
          <NeonReportMarkdown :source="item.text" />
          <ul
            v-if="item.attachments.length > 0"
            class="gap-sibling flex flex-wrap"
            aria-label="Capturas"
          >
            <li v-for="attachment in item.attachments" :key="attachment.url">
              <a
                :href="attachment.url"
                target="_blank"
                rel="noopener noreferrer"
                class="text-muted outline-accent gap-item flex w-28 flex-col focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                <img
                  :src="attachment.url"
                  :alt="attachment.name"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                  class="bg-panel2 border-line aspect-[4/3] w-full rounded-[14px] border object-cover"
                />
                <span class="truncate text-[12px]">{{ attachment.name }}</span>
              </a>
            </li>
          </ul>
        </div>

        <div
          v-if="confirmingId === item.id"
          class="bg-panel2 gap-sibling px-group py-sibling ms-13 flex flex-col rounded-[18px] @max-lg:ms-0"
          role="alertdialog"
          :aria-labelledby="`reports-delete-${item.id}`"
        >
          <p :id="`reports-delete-${item.id}`" class="text-[16px] font-extrabold">
            ¿Borrar esta aclaración?
          </p>
          <p class="text-soft text-note">
            {{
              item.deletable ? 'Se eliminará de GitHub para siempre.' : 'Se eliminará para siempre.'
            }}
            <!-- GitHub keeps the files of a comment after it is deleted. -->
            <template v-if="item.deletable && item.attachments.length">
              Sus capturas seguirán allí.
            </template>
          </p>
          <div class="gap-item flex flex-wrap justify-end">
            <NeonButton ref="cancelDelete" @click="cancelDelete(item)">Cancelar</NeonButton>
            <NeonButton danger :disabled="pending" @click="confirmDelete(item)">{{
              item.deletable ? 'Borrar de GitHub' : 'Borrar aclaración'
            }}</NeonButton>
          </div>
        </div>

        <form
          v-if="edit?.commentId === item.id"
          class="gap-sibling flex min-w-0 flex-col ps-13 @max-lg:ps-0"
          novalidate
          @submit.prevent="save"
        >
          <label class="gap-item flex flex-col">
            <span class="text-muted text-meta font-bold">Editar aclaración</span>
            <textarea
              v-model="edit.text"
              :class="TEXTAREA_CLASS"
              class="min-h-24"
              :maxlength="REPORTER_COMMENT_MAX_LENGTH"
              :disabled="pending"
            ></textarea>
          </label>
          <ul
            v-if="keptRows.length > 0 || edit.files.length > 0"
            class="gap-item flex flex-wrap"
            aria-label="Capturas de la aclaración"
          >
            <NeonAttachmentChip
              v-for="row in keptRows"
              :key="row.key"
              :name="row.name"
              @remove="removeKept(row.key)"
            />
            <NeonAttachmentChip
              v-for="file in edit.files"
              :key="file.id"
              :name="file.file.name"
              @remove="removeNewFile(file.id)"
            />
          </ul>
          <p
            v-if="attachmentNotice"
            class="text-soft text-note gap-item flex items-start font-bold"
            role="status"
          >
            <svg
              class="text-accent-text mt-px size-[18px] shrink-0"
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
            {{ attachmentNotice }}
          </p>
          <NeonAttachmentPicker :disabled="pending" @pick="onFilesPicked" />
          <p v-if="editError" class="text-loss text-note font-bold" role="alert">
            {{ editError }}
          </p>
          <div class="gap-item flex flex-wrap justify-end">
            <NeonButton :disabled="pending" @click="cancelEdit">Cancelar</NeonButton>
            <NeonButton type="submit" variant="primary" :disabled="pending">Guardar</NeonButton>
          </div>
        </form>
      </li>
    </ol>

    <p
      v-if="readOnly"
      class="bg-panel2 gap-sibling px-group py-sibling flex items-start rounded-[18px] text-[15px] font-bold"
      role="note"
    >
      <svg
        class="text-muted mt-px size-5 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
      </svg>
      Este reporte está cerrado: el hilo es de solo lectura.
    </p>
  </NeonReportCard>
</template>
