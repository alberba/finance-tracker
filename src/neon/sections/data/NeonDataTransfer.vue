<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, nextTick, ref, useTemplateRef } from 'vue'

import { recoverFocus } from '../../../lib/client/focus'
import { lastReportOutcome, observeReportOutcome } from '../../../lib/client/report-observations'
import { useScreenDiagnostic } from '../../reports/use-report-diagnostic'
import { canSyncNow } from '../../../lib/sync-status'
import { useDataStore } from '../../../stores/data'
import { useSyncStore } from '../../../stores/sync'
import NeonDataImportFlow from './NeonDataImportFlow.vue'
import NeonCard from '../../ui/NeonCard.vue'
import { DATA_IMPORT_PROVIDERS } from '../../providers'
import {
  integrationImported,
  jsonImported,
  lastImportNote,
  type ImportOrigin,
  type ImportResult,
  type ImportStep,
} from './view-model'

// «Entrada y salida»: three rows. Importar opens its flow under them; the other
// two export a file at once. The last import and export of this visit are noted
// at the foot.
const dataStore = useDataStore()
const syncStore = useSyncStore()
// A plain value of the store, not a ref: `storeToRefs` would leave it out.
const backsUpServerData = dataStore.backsUpServerData
const { restoring: working, restoreUnknown, exporting } = storeToRefs(dataStore)
const { pendingCount, syncStatus, connection } = storeToRefs(syncStore)

const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const rowList = useTemplateRef<HTMLElement>('rowList')

const importOpen = ref(false)
const origin = ref<ImportOrigin | null>(null)
const file = ref<File | null>(null)
const fileError = ref('')
const done = ref<ImportResult | null>(null)
const lastImport = ref('')
const lastExport = ref('')

const step = computed<ImportStep>(() => (done.value ? 'done' : origin.value ? 'review' : 'origin'))
const providerNames = computed(() => DATA_IMPORT_PROVIDERS.map((entry) => entry.info.name))
const importDescription = computed(() =>
  backsUpServerData && providerNames.value.length
    ? `Restaura una copia completa o trae las operaciones de ${providerNames.value.join(' o ')}`
    : 'Restaura una copia completa',
)
useScreenDiagnostic('data', () => ({
  subview: importOpen.value ? 'import' : 'home',
  checks: [lastReportOutcome('data') ?? 'insufficient'],
}))

function toggleImport(): void {
  if (importOpen.value) void closeImport()
  else importOpen.value = true
}

async function closeImport(): Promise<void> {
  importOpen.value = false
  reset()
  await nextTick()
  recoverFocus(rowList.value?.querySelector<HTMLElement>('[data-import-toggle]'))
}

function reset(): void {
  origin.value = null
  file.value = null
  fileError.value = ''
  done.value = null
}

function pick(next: ImportOrigin): void {
  origin.value = next
  if (next === 'json') fileInput.value?.click()
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) return
  const chosen = input.files?.[0]
  input.value = ''
  if (!chosen) return
  const problem = await dataStore.fileProblem(chosen)
  reset()
  if (problem) fileError.value = problem
  else file.value = chosen
  origin.value = 'json'
  importOpen.value = true
}

async function confirmJson(): Promise<void> {
  const chosen = file.value
  if (!chosen || working.value) return
  observeReportOutcome('data', 'import-running')
  try {
    if (await dataStore.importJson(chosen)) {
      done.value = jsonImported(backsUpServerData)
      lastImport.value = lastImportNote('json')
      observeReportOutcome('data', 'import-complete')
    } else {
      observeReportOutcome('data', 'import-failed')
    }
  } catch {
    observeReportOutcome('data', 'import-failed')
  }
}

function onProviderDone(counts: { origin: string; imported: number; duplicates: number }): void {
  done.value = integrationImported(counts.imported, counts.duplicates)
  lastImport.value = lastImportNote(counts.origin, counts.imported)
}

async function exportJson(): Promise<void> {
  if (await dataStore.exportJson()) lastExport.value = 'Último: JSON exportado.'
}

function exportCsv(): void {
  dataStore.exportTransactionsCsv()
  lastExport.value = 'Último: CSV exportado.'
}

const IMPORT_ICON = 'M12 20V9M7 13l5-5 5 5M5 4h14'
const EXPORT_ICON = 'M12 4v11M7 11l5 5 5-5M5 20h14'
const rows = computed(() => [
  {
    id: 'import-toggle',
    /** Opens the import flow under the rows instead of acting at once. */
    expands: true,
    label: 'Importar',
    description: importDescription.value,
    icon: IMPORT_ICON,
    action: toggleImport,
  },
  {
    id: 'export-json',
    expands: false,
    label: exporting.value ? 'Exportando…' : 'Exportar copia completa',
    busy: exporting.value,
    description: 'JSON, sirve para restaurar',
    icon: EXPORT_ICON,
    action: exportJson,
  },
  {
    id: 'export-transactions-csv',
    expands: false,
    label: 'Exportar movimientos',
    description: 'CSV para una hoja de cálculo',
    icon: EXPORT_ICON,
    action: exportCsv,
  },
])

function syncNow(): void {
  void syncStore.syncNow()
}
</script>

<template>
  <NeonCard
    data-report-block="data-transfer"
    title="Entrada y salida"
    title-id="data-transfer-title"
    class="motion-safe:animate-rise motion-safe:[animation-delay:70ms]"
  >
    <ul ref="rowList" class="flex list-none flex-col">
      <li v-for="row in rows" :key="row.id" class="border-line border-t last:border-b">
        <button
          :id="row.id"
          type="button"
          class="text-text outline-accent gap-sibling py-item flex min-h-16 w-full items-center text-start focus-visible:outline-2 focus-visible:outline-offset-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
          :aria-expanded="row.expands ? importOpen : undefined"
          :aria-controls="row.expands ? 'data-import-flow' : undefined"
          :data-import-toggle="row.expands ? '' : undefined"
          :aria-disabled="row.busy"
          :aria-busy="row.busy"
          @click="row.busy || row.action()"
        >
          <span
            class="bg-panel2 text-accent-text grid size-[40px] shrink-0 place-items-center rounded-full"
            aria-hidden="true"
          >
            <svg
              class="size-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path :d="row.icon" />
            </svg>
          </span>
          <span class="gap-bond flex min-w-0 flex-1 flex-col">
            <span class="text-[16px] font-bold">{{ row.label }}</span>
            <span class="text-muted text-meta">{{ row.description }}</span>
          </span>
          <svg
            v-if="row.expands"
            class="text-muted size-[18px] shrink-0 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out"
            :class="{ 'rotate-90': importOpen }"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
        </button>
      </li>
    </ul>
    <p v-if="restoreUnknown" class="text-note font-bold" data-restore-unknown>
      No sabemos si la copia se restauró. Mira tus datos antes de repetirlo.
    </p>
    <p v-if="lastImport" class="text-muted text-meta" data-last-import>{{ lastImport }}</p>
    <p v-if="lastExport" class="text-muted text-meta" data-last-export>{{ lastExport }}</p>

    <input
      id="import-json"
      ref="fileInput"
      name="importJson"
      type="file"
      accept="application/json"
      class="hidden"
      tabindex="-1"
      aria-label="Importar archivo JSON"
      @change="onFileChange"
    />

    <NeonDataImportFlow
      v-if="importOpen"
      :step="step"
      :origin="origin"
      :server-import="backsUpServerData"
      :file-name="file?.name ?? null"
      :file-error="fileError"
      :blocked="pendingCount > 0"
      :syncing="syncStatus === 'syncing'"
      :can-sync="canSyncNow(connection === 'online', syncStatus)"
      :working="working"
      :done="done"
      @close="closeImport"
      @pick="pick"
      @back="reset"
      @choose-file="fileInput?.click()"
      @confirm-json="confirmJson"
      @sync="syncNow"
      @reset="reset"
      @provider-done="onProviderDone"
    />
  </NeonCard>
</template>
