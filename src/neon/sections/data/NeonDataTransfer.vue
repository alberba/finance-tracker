<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, ref, useTemplateRef } from 'vue'

import { lastReportOutcome, observeReportOutcome } from '../../../lib/client/report-observations'
import { useScreenDiagnostic } from '../../reports/use-report-diagnostic'
import { useDataStore } from '../../../stores/data'
import { useSyncStore } from '../../../stores/sync'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDataImportFlow from './NeonDataImportFlow.vue'
import NeonCard from '../../ui/NeonCard.vue'
import { DATA_IMPORT_PROVIDERS } from '../../providers'
import {
  integrationImported,
  canSyncNow,
  exportContents,
  jsonImported,
  lastImportNote,
  type ImportOrigin,
  type ImportResult,
  type ImportStep,
} from './view-model'

// «Entrada y salida» (artboard «Datos · 2560 px»): two tiles side by side.
// Importar opens the import flow under them; Exportar lists the two files the
// app can hand over and what a copy holds. The last import and export of this
// visit are noted at the foot of each tile. In the mobile frame (artboard
// «Datos · móvil · Pixel 10») the tiles become three rows: Importar, which
// opens the same flow, and one row per file, which exports it at once.
withDefaults(defineProps<{ mobile?: boolean }>(), { mobile: false })

const dataStore = useDataStore()
const syncStore = useSyncStore()
const { summary } = storeToRefs(dataStore)
// A plain value of the store, not a ref: `storeToRefs` would leave it out.
const backsUpServerData = dataStore.backsUpServerData
const { pendingCount, syncStatus, connection } = storeToRefs(syncStore)

const fileInput = useTemplateRef<HTMLInputElement>('fileInput')

const importOpen = ref(false)
const origin = ref<ImportOrigin | null>(null)
const file = ref<File | null>(null)
const working = ref(false)
const done = ref<ImportResult | null>(null)
const lastImport = ref('')
const lastExport = ref('')

const step = computed<ImportStep>(() => (done.value ? 'done' : origin.value ? 'review' : 'origin'))
const providerNames = computed(() => DATA_IMPORT_PROVIDERS.map((entry) => entry.info.name))
const importSources = computed(() =>
  backsUpServerData && providerNames.value.length
    ? ['Archivo JSON', ...providerNames.value]
    : ['Archivo JSON'],
)
const importDescription = computed(() =>
  backsUpServerData && providerNames.value.length
    ? `Restaura una copia completa o trae las operaciones de ${providerNames.value.join(' o ')}`
    : 'Restaura una copia completa',
)
useScreenDiagnostic('data', () => ({
  subview: importOpen.value ? 'import' : 'home',
  checks: [lastReportOutcome('data') ?? 'insufficient'],
}))
const contents = computed(() => exportContents(summary.value))

function toggleImport(): void {
  if (importOpen.value) closeImport()
  else importOpen.value = true
}

function closeImport(): void {
  importOpen.value = false
  reset()
}

function reset(): void {
  origin.value = null
  file.value = null
  done.value = null
}

function pick(next: ImportOrigin): void {
  origin.value = next
  if (next === 'json') fileInput.value?.click()
}

function onFileChange(event: Event): void {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) return
  const chosen = input.files?.[0]
  input.value = ''
  if (!chosen) return
  file.value = chosen
  origin.value = 'json'
  done.value = null
  importOpen.value = true
}

async function confirmJson(): Promise<void> {
  const chosen = file.value
  if (!chosen || working.value) return
  working.value = true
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
  } finally {
    working.value = false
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
const mobileRows = computed(() => [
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
    label: 'Exportar copia completa',
    description: 'JSON. Es el archivo que puedes importar.',
    icon: EXPORT_ICON,
    action: exportJson,
  },
  {
    id: 'export-transactions-csv',
    expands: false,
    label: 'Exportar movimientos',
    description: 'CSV para una hoja de cálculo. No se puede importar.',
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
    title="Entrada y salida"
    title-id="data-transfer-title"
    class="motion-safe:animate-rise motion-safe:[animation-delay:70ms]"
  >
    <p class="text-muted text-note -mt-item">Lo que entra y sale de tu espacio.</p>

    <template v-if="mobile">
      <ul class="flex list-none flex-col">
        <li v-for="row in mobileRows" :key="row.id" class="border-line border-t last:border-b">
          <button
            :id="row.id"
            type="button"
            class="text-text outline-accent gap-sibling py-item flex min-h-16 w-full items-center text-start focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
            :aria-expanded="row.expands ? importOpen : undefined"
            :aria-controls="row.expands ? 'data-import-flow' : undefined"
            :data-import-toggle="row.expands ? '' : undefined"
            @click="row.action"
          >
            <span
              class="bg-panel2 text-accent-text grid size-10 shrink-0 place-items-center rounded-full"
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
      <p v-if="lastImport" class="text-muted text-meta" data-last-import>{{ lastImport }}</p>
      <p v-if="lastExport" class="text-muted text-meta" data-last-export>{{ lastExport }}</p>
    </template>

    <div v-else class="gap-group grid grid-cols-1 @min-[760px]:grid-cols-2">
      <button
        type="button"
        class="bg-panel2 text-text outline-accent gap-sibling p-card flex min-w-0 flex-col items-start rounded-[18px] text-start focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
        :aria-expanded="importOpen"
        aria-controls="data-import-flow"
        data-import-toggle
        @click="toggleImport"
      >
        <span
          class="bg-panel text-accent-text rounded-field grid size-11 place-items-center"
          aria-hidden="true"
        >
          <svg
            class="size-[22px]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M12 20V9M7 13l5-5 5 5M5 4h14" />
          </svg>
        </span>
        <span class="text-block-title font-sans font-extrabold">Importar</span>
        <span class="text-soft text-[15px]"> {{ importDescription }}. </span>
        <span class="gap-item flex flex-wrap">
          <span
            v-for="chip in importSources"
            :key="chip"
            class="border-ctrl-line text-soft rounded-pill text-meta px-sibling inline-flex min-h-7 items-center border font-extrabold"
          >
            {{ chip }}
          </span>
        </span>
        <span v-if="lastImport" class="text-muted text-meta mt-auto" data-last-import>
          {{ lastImport }}
        </span>
        <span class="text-accent-text text-note font-extrabold">
          {{ importOpen ? 'Cerrar importación' : 'Empezar importación' }}
        </span>
      </button>

      <div class="bg-panel2 gap-sibling p-card flex min-w-0 flex-col rounded-[18px]">
        <span
          class="bg-panel text-accent-text rounded-field grid size-11 place-items-center"
          aria-hidden="true"
        >
          <svg
            class="size-[22px]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
          </svg>
        </span>
        <h3 class="text-block-title font-sans font-extrabold">Exportar</h3>
        <p class="text-soft text-[15px]">
          Descarga un archivo con tus datos. Nada cambia en el tracker.
        </p>
        <p class="text-muted text-note" data-export-contents>
          <template v-for="(part, index) in contents" :key="index">
            <span v-if="part.figure" class="font-display text-soft text-meta font-semibold">{{
              part.text
            }}</span>
            <template v-else>{{ part.text }}</template>
          </template>
        </p>
        <div class="border-line gap-sibling pt-group mt-auto flex flex-col border-t">
          <div class="gap-sibling flex min-w-0 flex-wrap items-center justify-between">
            <p class="min-w-0 text-[16px] font-bold">
              Copia completa <span class="text-muted text-meta font-semibold">JSON</span>
            </p>
            <NeonButton id="export-json" @click="exportJson">Exportar JSON</NeonButton>
          </div>
          <div class="gap-sibling flex min-w-0 flex-wrap items-center justify-between">
            <p class="min-w-0 text-[16px] font-bold">
              Movimientos <span class="text-muted text-meta font-semibold">CSV</span>
            </p>
            <NeonButton id="export-transactions-csv" @click="exportCsv">Exportar CSV</NeonButton>
          </div>
          <p v-if="lastExport" class="text-muted text-meta" data-last-export>{{ lastExport }}</p>
        </div>
      </div>
    </div>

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
