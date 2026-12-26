<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'

import { useBitvavoImport } from '../../../composables/useBitvavoImport'
import { useFinancialStateStore } from '../../../stores/financial-state'
import {
  needsResolution,
  previewCandidateText,
  previewOperationDate,
  previewSuggestionText,
} from '../../providers/preview'
import { formatShortDate } from '../../../lib/format'
import NeonButton from '../../ui/NeonButton.vue'
import NeonConfirmDialog from '../../ui/NeonConfirmDialog.vue'
import NeonDisclosure from '../../ui/NeonDisclosure.vue'
import NeonPreviewOperation from './NeonPreviewOperation.vue'
import NeonConnectionState from './NeonConnectionState.vue'
import { connectionStatus } from './connection-status'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'

// Bitvavo: connects the account with a read-only key, prepares a preview of
// its purchases and sales in euros and imports them once every possible
// duplicate is resolved; only those are in sight, the rest unfolds. After that
// first import the panel synchronizes.
const open = defineModel<boolean>('open', { required: true })

const {
  form,
  destinations,
  configured,
  connection,
  busy,
  error,
  notice,
  preview,
  resolutions,
  canConfirm,
  load,
  connect,
  generatePreview,
  confirm,
  synchronize,
  retrySkipped,
  disconnect,
} = useBitvavoImport()

const financialStateStore = useFinancialStateStore()
const reviews = computed(
  () =>
    financialStateStore.state.connectionAttention.find(({ provider }) => provider === 'bitvavo')
      ?.reviews,
)
const imported = computed(() => Boolean(connection.value?.imported))
const connectedLabel = computed(() =>
  connection.value ? connectionStatus(connection.value).label : '',
)
const confirmingDisconnect = shallowRef(false)

const compatibleOperations = computed(
  () => preview.value?.operations.filter((op) => op.compatibility !== 'incompatible') ?? [],
)
const incompatibleOperations = computed(
  () => preview.value?.operations.filter((op) => op.compatibility === 'incompatible') ?? [],
)
const purchases = computed(
  () => compatibleOperations.value.filter((op) => op.side === 'buy').length,
)
const sales = computed(() => compatibleOperations.value.filter((op) => op.side === 'sell').length)
const toResolve = computed(() => preview.value?.operations.filter(needsResolution) ?? [])
const settled = computed(() => compatibleOperations.value.filter((op) => !needsResolution(op)))
const settledCount = computed(() => settled.value.length + incompatibleOperations.value.length)
const settledLabel = computed(() => {
  const total = settledCount.value
  return `Ver ${toResolve.value.length ? 'otras ' : ''}${total} ${total === 1 ? 'operación' : 'operaciones'}`
})
/** «12 compras · 3 ventas · 1 incompatible», without the kinds that have none. */
const previewHeadline = computed(
  () =>
    [
      { total: purchases.value, one: 'compra', many: 'compras' },
      { total: sales.value, one: 'venta', many: 'ventas' },
      { total: incompatibleOperations.value.length, one: 'incompatible', many: 'incompatibles' },
    ]
      .filter(({ total }) => total > 0)
      .map(({ total, one, many }) => `${total} ${total === 1 ? one : many}`)
      .join(' · ') || 'Sin operaciones',
)

const connectionForm = useTemplateRef('connection-form')
const panel = useTemplateRef('panel')

/** Saving disables the form and may fold it, which would drop the focus. */
async function save(): Promise<void> {
  await connect()
  if (!error.value) panel.value?.typedSaved()
  await nextTick()
  const element = connectionForm.value
  const active = document.activeElement
  if (!element || (active && !active.contains(element) && !element.contains(active))) return
  const unfolded = element.querySelector('details')?.open
  element.querySelector<HTMLElement>(unfolded ? '[type="submit"]' : 'summary')?.focus()
}

function unfold(event: Event): void {
  const details = (event.target as HTMLElement).closest('details')
  if (details) details.open = true
}

watch(
  open,
  (value) => {
    if (value) void load()
  },
  { immediate: true },
)

// Clear the secrets once the exit animation has finished, not while it slides.
function onClosed(): void {
  form.apiKey = ''
  form.apiSecret = ''
}

const FIELD =
  'border-ctrl-line bg-panel text-text rounded-field outline-accent box-border min-h-[46px] w-full min-w-0 border px-group text-[16px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
const LABEL = 'text-muted grid min-w-0 gap-item text-meta font-bold'
</script>

<template>
  <NeonDetailPanel
    ref="panel"
    v-model:open="open"
    title="Bitvavo"
    kicker="Conexión · Historial de cuenta"
    @closed="onClosed"
  >
    <p v-if="!configured || connection?.needsAttention" class="text-muted text-note">
      Usa una clave de solo lectura, sin permiso para operar ni retirar.
    </p>
    <form
      id="neon-bitvavo-form"
      ref="connection-form"
      class="gap-group grid"
      autocomplete="off"
      @submit.prevent="save"
    >
      <NeonDisclosure
        :open="!configured || connection?.needsAttention"
        :label="
          !configured
            ? 'Conectar cuenta'
            : connection?.needsAttention
              ? 'Reemplazar la clave'
              : 'Actualizar conexión'
        "
      >
        <fieldset :disabled="busy" class="gap-group pbs-group grid">
          <legend class="sr-only">Configuración Bitvavo</legend>
          <p v-if="configured" class="text-muted text-meta">
            Deja la clave y el secreto vacíos para conservar la clave guardada.
          </p>
          <label :class="LABEL">
            API key
            <input
              v-model="form.apiKey"
              type="password"
              :required="!configured || Boolean(form.apiSecret)"
              :class="FIELD"
            />
          </label>
          <label :class="LABEL">
            Secreto API
            <input
              v-model="form.apiSecret"
              type="password"
              :required="!configured || Boolean(form.apiKey)"
              :class="FIELD"
            />
          </label>
          <label :class="LABEL">
            Cuenta de destino
            <select v-model="form.accountId" required :disabled="imported" :class="FIELD">
              <option value="">Selecciona una cuenta EUR</option>
              <option v-for="account in destinations" :key="account.id" :value="account.id">
                {{ account.name }}
              </option>
            </select>
          </label>
          <label :class="LABEL">
            Fecha inicial
            <input v-model="form.startDate" type="date" required :class="FIELD" />
          </label>
          <p v-if="imported" class="text-muted text-meta">Una fecha anterior trae más historial.</p>
          <NeonDisclosure label="Opciones avanzadas">
            <label :class="LABEL">
              Zona horaria
              <!-- Folded, the browser could not point at it. -->
              <input
                v-model="form.timeZone"
                required
                placeholder="Europe/Madrid"
                :class="FIELD"
                @invalid="unfold"
              />
            </label>
          </NeonDisclosure>
          <div class="gap-sibling flex flex-wrap items-center">
            <NeonButton type="submit">{{
              configured ? 'Guardar conexión' : 'Validar y guardar conexión'
            }}</NeonButton>
            <NeonButton v-if="configured" danger @click="confirmingDisconnect = true">
              Desconectar Bitvavo
            </NeonButton>
          </div>
        </fieldset>
      </NeonDisclosure>
    </form>

    <NeonConnectionState
      v-if="connection && imported"
      :connection="connection"
      :busy="busy"
      :error="error"
      :reviews="reviews"
      data-bitvavo-status
      @sync="synchronize"
      @retry-skipped="retrySkipped"
    />
    <p
      v-else-if="connection"
      class="text-meta text-muted font-extrabold"
      data-connection-state-label
      data-bitvavo-status
    >
      {{ connectedLabel }}
    </p>

    <NeonButton
      v-if="configured && !imported"
      class="justify-self-start"
      :disabled="busy"
      @click="generatePreview"
    >
      Preparar vista previa
    </NeonButton>
    <p v-if="busy" role="status" class="text-muted text-note">Consultando Bitvavo…</p>
    <p v-if="error && !(connection && imported)" role="alert" class="text-loss text-note">
      {{ error }}
    </p>
    <p v-if="notice" role="status" class="text-note" data-bitvavo-notice>{{ notice }}</p>

    <section v-if="preview" class="gap-group grid" aria-label="Vista previa Bitvavo">
      <h3 class="font-display text-[20px] font-semibold">{{ previewHeadline }}</h3>
      <p v-if="toResolve.length" class="text-muted text-note">
        Resuelve cada posible duplicado antes de confirmar.
      </p>
      <NeonPreviewOperation
        v-for="operation in toResolve"
        :key="operation.externalId"
        :operation="operation"
      >
        <p v-if="operation.reviewReason" class="text-muted text-note" data-preview-review-reason>
          {{ operation.reviewReason }}
        </p>
        <label :class="LABEL">
          {{
            `Resolver ${operation.symbol} del ${formatShortDate(previewOperationDate(operation))}`
          }}
          <select v-model="resolutions[operation.externalId]" required :class="FIELD">
            <option :value="undefined" disabled>Elige una resolución</option>
            <option value="">Crear un movimiento nuevo</option>
            <option
              v-for="candidate in operation.candidates"
              :key="candidate.id"
              :value="candidate.id"
            >
              {{ previewCandidateText(candidate, operation.currency ?? 'EUR') }}
            </option>
          </select>
        </label>
      </NeonPreviewOperation>
      <NeonDisclosure v-if="settledCount" :label="settledLabel">
        <div class="gap-group grid">
          <NeonPreviewOperation
            v-for="operation in settled"
            :key="operation.externalId"
            :operation="operation"
          >
            <p
              class="text-muted text-note"
              :data-preview-suggestion="
                operation.alreadyImported ? 'linked' : (operation.suggestion ?? 'create')
              "
            >
              {{ previewSuggestionText(operation, operation.currency ?? 'EUR') }}
            </p>
          </NeonPreviewOperation>
          <ul v-if="incompatibleOperations.length" class="text-muted text-note">
            <li v-for="operation in incompatibleOperations" :key="operation.externalId">
              {{ operation.externalId }}: {{ operation.compatibilityReason }}
            </li>
          </ul>
        </div>
      </NeonDisclosure>
    </section>

    <NeonConfirmDialog
      v-model:open="confirmingDisconnect"
      title="¿Desconectar Bitvavo?"
      confirm-label="Desconectar"
      @confirm="disconnect"
    >
      Se borra la clave; los movimientos importados se conservan.
    </NeonConfirmDialog>

    <template v-if="preview" #footer>
      <NeonButton variant="primary" :disabled="busy || !canConfirm" @click="confirm">
        Confirmar importación completa
      </NeonButton>
    </template>
  </NeonDetailPanel>
</template>
