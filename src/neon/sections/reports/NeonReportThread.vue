<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'

import { getAttachmentError } from '../../../domain/reports/issue-attachments'
import type { ThreadFailure } from '../../../composables/useReportThread'
import type { ThreadItem } from '../../../domain/reports/report-entry'
import { REPORTER_COMMENT_MAX_LENGTH } from '../../../domain/reports/reporter-comment'
import type { ReportAttachment } from '../../../services/issue-report-api'
import type { ReportCommentUpdateInput } from '../../../services/reports-api'
import { formatStamp } from '../../../lib/format'
import { useReportsStore } from '../../../stores/reports'
import NeonButton from '../../ui/NeonButton.vue'
import NeonPopover from '../../ui/NeonPopover.vue'
import { encodeAttachmentFile, readImageType, TEXTAREA_CLASS } from './attachment-files'
import NeonAttachmentChip from './NeonAttachmentChip.vue'
import NeonAttachmentPicker from './NeonAttachmentPicker.vue'
import NeonReportMarkdown from './NeonReportMarkdown.vue'

// The conversation of a report, oldest first: what the person sent, what was
// answered and what they added. A tile tells the maintainer's apart. Only the
// person's own replies can be edited (in place) or deleted (after an inline
// confirmation), from the «⋯» menu.
const props = defineProps<{
  issueNumber: number
  /** What the person sent, if it was kept. */
  opening: string | null
  openingDate: string
  items: readonly ThreadItem[]
  canComment: boolean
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
    localError.value = 'Escribe una respuesta.'
    return
  }
  if (value.length > REPORTER_COMMENT_MAX_LENGTH) {
    localError.value = `La respuesta supera el límite de ${REPORTER_COMMENT_MAX_LENGTH} caracteres.`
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
  <div class="gap-sibling grid min-w-0 grid-cols-[minmax(0,1fr)]">
    <p
      v-if="failure?.action === 'remove'"
      class="bg-panel2 text-loss text-note px-group py-sibling rounded-tile font-bold"
      role="alert"
    >
      {{ failure.message }}
    </p>

    <ol class="gap-card grid min-w-0 grid-cols-[minmax(0,1fr)]" aria-label="Conversación">
      <li v-if="opening" class="gap-item grid min-w-0" data-report-opening>
        <p class="gap-item flex items-baseline">
          <span class="text-[15px] font-extrabold">Tú</span>
          <time class="text-muted text-meta" :datetime="openingDate">{{
            formatStamp(openingDate)
          }}</time>
        </p>
        <NeonReportMarkdown :source="opening" />
      </li>
      <li
        v-for="item in items"
        :key="item.id"
        class="gap-item grid min-w-0 has-[[data-thread-menu][aria-expanded=true]]:z-10"
        :data-thread-item="item.id"
      >
        <div class="gap-sibling flex min-w-0 items-center justify-between">
          <p class="gap-x-item flex min-w-0 flex-wrap items-baseline">
            <span class="text-[15px] font-extrabold wrap-anywhere">{{ item.author }}</span>
            <span class="text-muted text-meta">
              <time :datetime="item.createdAt">{{ formatStamp(item.createdAt) }}</time><template
                v-if="item.editedAt"
              >
                (editado)</template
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
            label="Acciones de la respuesta"
          >
            <template #trigger="{ toggle, expanded, panelId }">
              <button
                type="button"
                class="text-soft outline-accent grid size-11 place-items-center rounded-full focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50"
                aria-label="Acciones de la respuesta"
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
          class="gap-sibling grid min-w-0"
          :class="item.kind === 'maintainer' ? 'bg-panel2 rounded-tile px-group py-sibling' : ''"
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
          class="bg-panel2 gap-sibling px-group py-sibling flex flex-col rounded-[18px]"
          role="alertdialog"
          :aria-labelledby="`reports-delete-${item.id}`"
        >
          <p :id="`reports-delete-${item.id}`" class="text-[16px] font-extrabold">
            ¿Borrar esta respuesta?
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
              item.deletable ? 'Borrar de GitHub' : 'Borrar respuesta'
            }}</NeonButton>
          </div>
        </div>

        <form
          v-if="edit?.commentId === item.id"
          class="gap-sibling flex min-w-0 flex-col"
          novalidate
          @submit.prevent="save"
        >
          <label class="gap-item flex flex-col">
            <span class="text-muted text-meta font-bold">Editar respuesta</span>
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
            aria-label="Capturas de la respuesta"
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
      v-if="canComment && !items.some((item) => item.kind === 'maintainer')"
      class="text-muted text-note"
    >
      Aún no hay respuesta.
    </p>
  </div>
</template>
