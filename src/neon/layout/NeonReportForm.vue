<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  useTemplateRef,
} from 'vue'

import { useCopyText } from '../../composables/useCopyText'
import {
  describeDiagnostic,
  publicReportSummary,
  type ReportDiagnostic,
} from '../../domain/reports/diagnostic'
import { getAttachmentError } from '../../domain/reports/issue-attachments'
import { getValidationError, normalizeText, reportTitle } from '../../domain/reports/issue-report'
import { reportPlace, type ReportBlock } from '../../domain/reports/report-blocks'
import { observeReportOutcome } from '../../lib/client/report-observations'
import { runClientHttp } from '../../lib/client/runtime'
import { submitIssueReport, type ReportType } from '../../services/issue-report-api'
import { useReportsStore } from '../../stores/reports'
import { encodeAttachmentFile, readImageType } from '../sections/reports/attachment-files'
import NeonAttachmentChip from '../sections/reports/NeonAttachmentChip.vue'
import NeonAttachmentPicker from '../sections/reports/NeonAttachmentPicker.vue'
import { createBackdropDismiss } from '../ui/dialog-backdrop'
import { useDiscardGuard } from '../ui/discard-guard'
import NeonButton from '../ui/NeonButton.vue'
import NeonDisclosure from '../ui/NeonDisclosure.vue'
import NeonDiscardDialog from '../ui/NeonDiscardDialog.vue'
import { FRAME_QUERY } from '../ui/sheet-drag'
import { captureBlock, drawMarks, type ShotMark } from './capture-block'
import NeonReportMarks from './NeonReportMarks.vue'
import NeonReportShotEditor from './NeonReportShotEditor.vue'
import { placeBeside, type PageBox } from './use-block-picker'

// The report itself: a note, with the picture of what was pointed at already in
// it. Where it happens is known and the title is its first sentence. Beside the chosen block on the desktop frame, a bottom
// sheet below it.
const props = defineProps<{
  diagnostic: ReportDiagnostic
  block: ReportBlock | null
  beside: PageBox | null
  target: () => HTMLElement | null
}>()
const emit = defineEmits<{ close: []; view: [issueNumber: number] }>()

const KINDS: ReadonlyArray<{ value: ReportType; label: string }> = [
  { value: 'bug', label: 'Algo falla' },
  { value: 'feature', label: 'Una mejora' },
]

const ICON_BUTTON =
  'outline-accent text-soft pointer-fine:hover:bg-panel2 grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2'
const ICON = {
  class: 'size-5 shrink-0',
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': 2,
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
  'aria-hidden': true,
} as const

const reportsStore = useReportsStore()
const { copyText, copyStatus } = useCopyText()
const draft = reactive({ type: 'bug' as ReportType, text: '' })
const files = shallowRef<{ id: number; file: File }[]>([])
const attachDiagnostic = ref(false)
const message = shallowRef('')
const submitting = ref(false)
const failed = ref(false)
/** GitHub has the issue but the app could not save it: sending again only saves it. */
const untracked = shallowRef<{ issueNumber: number; issueUrl: string; receipt?: string } | null>(
  null,
)
const sentNumber = ref<number | null>(null)
const place = reportPlace(props.diagnostic.screen, props.block ?? undefined)
const technicalSummary = computed(() => publicReportSummary(draft.type, props.diagnostic.screen))
let nextId = 0

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const done = useTemplateRef<InstanceType<typeof NeonButton>>('done')
const marks = shallowRef<ShotMark[]>([])
const guard = useDiscardGuard(
  dialog,
  () => emit('close'),
  () => marks.value.length > 0 && sentNumber.value === null,
)
const { asking } = guard
const backdrop = createBackdropDismiss(() => dialog.value, guard.dismiss)
const position = shallowRef<Record<string, string>>()
let sizeObserver: ResizeObserver | undefined
onBeforeUnmount(() => sizeObserver?.disconnect())

onMounted(() => {
  const element = dialog.value
  if (!element) return
  element.showModal?.()
  void takeShot()
  if (!window.matchMedia?.(FRAME_QUERY).matches) return
  // It grows with the picture and the text: it must still fit in the window.
  sizeObserver = new ResizeObserver(() => {
    const { left, top } = placeBeside(element, props.beside)
    position.value = { left: `${left}px`, top: `${top}px` }
  })
  sizeObserver.observe(element)
})

/** The picture of what was pointed at: added on opening and always in sight before sending. */
const shot = shallowRef<{ file: File; url: string } | null>(null)
const capturing = ref(false)
const hideFigures = ref(true)
const marking = ref(false)
const shotButton = useTemplateRef<HTMLButtonElement>('shotButton')
const markButton = useTemplateRef<HTMLButtonElement>('markButton')

function setShot(file: File | null): void {
  if (shot.value) URL.revokeObjectURL(shot.value.url)
  shot.value = file && { file, url: URL.createObjectURL(file) }
  if (file) return
  marks.value = []
  marking.value = false
}
onBeforeUnmount(() => setShot(null))

async function takeShot(): Promise<void> {
  const element = props.target()
  if (capturing.value || !element) return
  capturing.value = true
  message.value = ''
  try {
    const file = await captureBlock(element, `captura-${props.block ?? props.diagnostic.screen}`, {
      hideFigures: hideFigures.value,
    })
    const error = getAttachmentError(file, files.value.length)
    setShot(error ? null : file)
    message.value = error ?? ''
  } catch {
    // Never leave a picture that shows what was just asked to hide.
    setShot(null)
    message.value = 'No se pudo hacer la captura. Puedes añadir una imagen.'
  } finally {
    capturing.value = false
  }
}

async function retake(): Promise<void> {
  await takeShot()
  await nextTick()
  markButton.value?.focus()
}

async function stopMarking(): Promise<void> {
  marking.value = false
  await nextTick()
  markButton.value?.focus()
}

async function removeShot(): Promise<void> {
  setShot(null)
  hideFigures.value = true
  await nextTick()
  shotButton.value?.focus()
}

async function onFilesPicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const picked = Array.from(input.files ?? [])
  // Emptying the input lets the same file be picked again after removing it.
  input.value = ''
  for (const file of picked) {
    const error = getAttachmentError(
      { name: file.name, size: file.size, type: await readImageType(file) },
      files.value.length + (shot.value ? 1 : 0),
    )
    if (error) {
      message.value = error
      return
    }
    files.value = [...files.value, { id: nextId++, file }]
  }
  message.value = ''
}

function fail(text: string): void {
  failed.value = true
  message.value = text
  observeReportOutcome('reports', 'reports-create-failed')
}

async function submit(): Promise<void> {
  if (submitting.value) return
  const text = normalizeText(draft.text)
  const error = getValidationError(text)
  if (error) {
    message.value = error
    return
  }
  // A picture nobody has seen yet must not be published.
  if (capturing.value) {
    message.value = 'Espera a que termine la captura.'
    return
  }

  submitting.value = true
  copyStatus.value = ''
  message.value = 'Enviando…'
  try {
    const pictures = files.value.map(({ file }) => file)
    if (shot.value) {
      const marked = await drawMarks(shot.value.file, marks.value)
      const tooBig = getAttachmentError(marked, pictures.length)
      if (tooBig) {
        message.value = tooBig
        return
      }
      pictures.unshift(marked)
    }
    const result = await runClientHttp(
      submitIssueReport({
        type: draft.type,
        summary: reportTitle(text),
        description: text,
        publishText: true,
        section: props.diagnostic.screen,
        block: props.block ?? undefined,
        receipt: untracked.value?.receipt,
        diagnostic: attachDiagnostic.value ? props.diagnostic : undefined,
        attachments: pictures.length
          ? await Promise.all(pictures.map(encodeAttachmentFile))
          : undefined,
      }),
    )
    if (!result.ok) return fail(result.error)
    if (!result.tracked) {
      const { issueNumber, issueUrl } = result
      untracked.value = {
        issueNumber,
        issueUrl,
        receipt: result.receipt ?? untracked.value?.receipt,
      }
      return fail('')
    }
    observeReportOutcome('reports', 'reports-create-complete')
    guard.reset()
    void reportsStore.refresh({ force: true })
    sentNumber.value = result.issueNumber
    await nextTick()
    ;(done.value?.$el as HTMLElement | undefined)?.focus()
  } catch {
    fail('No se pudo enviar. Lo que has escrito sigue aquí; inténtalo de nuevo.')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <dialog
    ref="dialog"
    class="bg-panel text-text max-frame:mbs-auto max-frame:mbe-0 max-frame:mx-auto max-frame:max-w-140 max-frame:rounded-t-sheet max-frame:shadow-sheet max-frame:pbe-[env(safe-area-inset-bottom,0px)] motion-safe:max-frame:open:animate-sheet-in frame:border-line frame:rounded-popover frame:shadow-float frame:m-0 frame:border motion-safe:frame:open:animate-fade-in max-h-[88%] w-full overflow-y-auto overscroll-contain"
    :class="[
      beside ? 'backdrop:bg-transparent' : 'backdrop:bg-[oklch(0%_none_none/0.55)]',
      marking ? 'frame:w-150' : 'frame:w-105',
    ]"
    :style="position"
    aria-label="Reportar"
    data-report-tool
    @pointerdown="backdrop.pointerdown"
    @pointercancel="backdrop.pointercancel"
    @click="backdrop.click"
  >
    <div v-if="sentNumber !== null" class="p-card gap-sibling grid" role="status">
      <h2 class="text-block-title font-extrabold">Reporte enviado</h2>
      <p class="text-soft text-note">Verás la respuesta en Tus reportes.</p>
      <div class="flex justify-end">
        <NeonButton @click="emit('view', sentNumber)">Ver reporte</NeonButton>
        <NeonButton ref="done" variant="primary" @click="emit('close')">Listo</NeonButton>
      </div>
    </div>

    <template v-else>
      <NeonReportShotEditor
        v-if="marking && shot"
        v-model:marks="marks"
        v-model:hide-figures="hideFigures"
        :src="shot.url"
        :alt="`Captura de ${place}`"
        :busy="capturing"
        @retake="takeShot"
        @remove="removeShot"
        @done="stopMarking"
      />

      <!-- Hidden, not gone, while marking: what was typed still counts as unsaved. -->
      <form
        v-show="!marking"
        class="px-card pbs-item pbe-group gap-sibling grid grid-cols-[minmax(0,1fr)]"
        autocomplete="off"
        novalidate
        @submit.prevent="submit"
      >
        <header class="flex items-center justify-between">
          <div class="gap-group flex" role="group" aria-label="Tipo" data-form-kind>
            <button
              v-for="kind in KINDS"
              :key="kind.value"
              type="button"
              class="outline-accent min-h-11 border-b-2 text-[15px] font-extrabold focus-visible:outline-2"
              :class="
                draft.type === kind.value
                  ? 'border-accent text-text'
                  : 'text-muted border-transparent'
              "
              :aria-pressed="draft.type === kind.value"
              @click="draft.type = kind.value"
            >
              {{ kind.label }}
            </button>
          </div>
          <button
            type="button"
            :class="ICON_BUTTON"
            class="-me-sibling"
            aria-label="Cerrar"
            @click="emit('close')"
          >
            <svg v-bind="ICON"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </header>
        <p class="sr-only">En {{ place }}</p>

        <div class="gap-group flex items-start">
          <!-- `autofocus`: showModal() focuses it when the form opens. -->
          <textarea
            v-model="draft.text"
            autofocus
            maxlength="8000"
            :aria-label="draft.type === 'bug' ? '¿Qué ha pasado?' : '¿Qué cambiarías?'"
            :placeholder="draft.type === 'bug' ? '¿Qué ha pasado?' : '¿Qué cambiarías?'"
            class="placeholder:text-muted field-sizing-content max-h-80 min-h-32 min-w-0 flex-1 resize-none bg-transparent text-[17px] leading-normal outline-none"
          ></textarea>
          <button
            v-if="shot"
            ref="markButton"
            type="button"
            class="border-ctrl-line outline-accent bg-bg rounded-tile w-32 shrink-0 overflow-hidden border focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
            aria-label="Marcar la captura"
            @click="marking = true"
          >
            <NeonReportMarks :model-value="marks" class="mx-auto">
              <img :src="shot.url" alt="" class="block max-h-28 max-w-full" />
            </NeonReportMarks>
            <span
              class="bg-panel2 text-meta gap-item p-item flex items-center justify-center font-extrabold"
            >
              <svg v-bind="ICON" class="size-4"><path d="M4 20l4-1L19 8l-3-3L5 16z" /></svg>
              Marcar
            </span>
          </button>
          <div
            v-else-if="capturing"
            class="bg-panel2 rounded-tile h-36 w-32 shrink-0"
            aria-hidden="true"
          ></div>
        </div>

        <ul v-if="files.length" class="gap-item flex flex-wrap" aria-label="Imágenes adjuntas">
          <NeonAttachmentChip
            v-for="item in files"
            :key="item.id"
            :name="item.file.name"
            @remove="files = files.filter(({ id }) => id !== item.id)"
          />
        </ul>

        <p
          class="bg-panel2 text-soft px-group py-sibling text-note rounded-tile font-bold empty:hidden"
          role="status"
        >
          <template v-if="untracked && !submitting"
            >Se publicó como
            <a
              :href="untracked.issueUrl"
              target="_blank"
              rel="noreferrer"
              class="text-accent-text underline"
              >#{{ untracked.issueNumber }}</a
            >, pero no se guardó en Tus reportes.</template
          ><template v-else>{{ message }}</template>
        </p>
        <div v-if="failed && !submitting" class="text-muted text-meta">
          <NeonButton class="-ms-group" @click="copyText(technicalSummary)">
            Copiar resumen técnico
          </NeonButton>
          <p v-if="copyStatus" role="status">{{ copyStatus }}</p>
        </div>

        <footer class="flex items-start">
          <button
            v-if="!shot && !capturing"
            ref="shotButton"
            type="button"
            :class="ICON_BUTTON"
            class="-ms-sibling"
            :aria-label="block ? 'Capturar la zona' : 'Capturar la pantalla'"
            :title="block ? 'Capturar la zona' : 'Capturar la pantalla'"
            @click="retake"
          >
            <svg v-bind="ICON">
              <path
                d="M4 8h3.5L9 5.5h6L16.5 8H20v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z"
              />
            </svg>
          </button>
          <NeonAttachmentPicker
            icon
            :class="shot || capturing ? '-ms-sibling' : ''"
            @pick="onFilesPicked"
          />
          <NeonDisclosure label="Se publica en GitHub" class="ms-item flex-1">
            <p class="text-soft text-note">
              Cualquiera puede leer el texto y ver las imágenes: no pongas importes ni datos
              personales.
            </p>
            <label class="text-soft text-note gap-item flex min-h-11 items-center font-bold">
              <input
                v-model="attachDiagnostic"
                type="checkbox"
                class="accent-accent outline-accent size-4 focus-visible:outline-2"
              />
              Adjuntar diagnóstico privado (30 días)
            </label>
            <pre
              v-if="attachDiagnostic"
              class="text-muted text-meta font-sans break-words whitespace-pre-wrap"
              >{{ describeDiagnostic(diagnostic) }}</pre>
          </NeonDisclosure>
          <NeonButton
            variant="primary"
            type="submit"
            :disabled="submitting || (untracked !== null && !untracked.receipt)"
          >
            {{ untracked ? 'Guardar' : 'Enviar' }}
          </NeonButton>
        </footer>
      </form>
    </template>
    <NeonDiscardDialog v-model:open="asking" @discard="emit('close')" />
  </dialog>
</template>
