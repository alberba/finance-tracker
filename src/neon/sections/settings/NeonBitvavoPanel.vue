<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'

import { useBitvavoImport } from '../../../composables/useBitvavoImport'
import { previewCandidateText, previewSuggestionText } from '../../providers/preview'
import type { IntegrationPreviewOperation } from '../../../lib/integration-types'
import {
  dateInZone,
  formatDecimal,
  formatMoney,
  formatShortDate,
  formatTime,
  formatUnitPrice,
} from '../../../lib/format'
import NeonButton from '../../ui/NeonButton.vue'
import NeonConfirmDialog from '../../ui/NeonConfirmDialog.vue'
import NeonConnectionState from './NeonConnectionState.vue'
import { connectionStatus } from './connection-status'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'

// Bitvavo: connects the account with a read-only key, prepares a preview of
// its purchases and sales in euros and imports them once every possible
// duplicate is resolved. After that first import the panel synchronizes:
// state of the last attempt, counters, skipped operations and disconnection.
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
function operationDate(operation: IntegrationPreviewOperation): string {
  return operation.executedAt && operation.timeZone
    ? dateInZone(operation.executedAt, operation.timeZone)
    : ''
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
    v-model:open="open"
    title="Bitvavo"
    kicker="Conexión · Historial de cuenta"
    @closed="onClosed"
  >
    <p class="text-muted text-note">
      Cuenta normal de Bitvavo. Crea una clave con exclusivamente permiso de lectura, sin
      negociación ni retiradas.
    </p>
    <form
      id="neon-bitvavo-form"
      class="gap-group grid"
      autocomplete="off"
      @submit.prevent="connect"
    >
      <details :open="!configured || connection?.needsAttention" class="gap-group grid">
        <summary class="cursor-pointer text-[16px] font-bold">
          {{
            !configured
              ? 'Conectar cuenta'
              : connection?.needsAttention
                ? 'Reemplazar la clave'
                : 'Actualizar conexión'
          }}
        </summary>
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
          <p v-if="imported" class="text-muted text-meta">
            La cuenta vinculada no cambia tras la primera importación. Adelantar la fecha inicial
            trae más historial; retrasarla no borra movimientos.
          </p>
          <label :class="LABEL">
            Zona horaria
            <input v-model="form.timeZone" required placeholder="Europe/Madrid" :class="FIELD" />
          </label>
          <NeonButton class="justify-self-start" type="submit">{{
            configured ? 'Guardar conexión' : 'Validar y guardar conexión'
          }}</NeonButton>
        </fieldset>
      </details>
    </form>

    <NeonConnectionState
      v-if="connection && imported"
      :connection="connection"
      :busy="busy"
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
    <p v-if="error" role="alert" class="text-loss text-note">{{ error }}</p>
    <p v-if="notice" role="status" class="text-note" data-bitvavo-notice>{{ notice }}</p>

    <section v-if="preview" class="gap-group grid" aria-label="Vista previa Bitvavo">
      <h3 class="font-display text-[20px] font-semibold">
        {{ purchases }} compras · {{ sales }} ventas
      </h3>
      <p class="text-muted text-note">
        {{ incompatibleOperations.length }} incompatibles. Se importarán todas las operaciones
        compatibles. Resuelve cada posible duplicado antes de confirmar.
      </p>
      <article
        v-for="operation in compatibleOperations"
        :key="operation.externalId"
        class="border-line gap-sibling pbs-group grid border-t"
      >
        <div class="gap-sibling flex items-center justify-between">
          <strong class="font-mono">{{ operation.symbol }}</strong>
          <span class="text-muted text-meta font-bold">{{
            operation.side === 'buy' ? 'Compra' : 'Venta'
          }}</span>
        </div>
        <p class="text-muted text-note">
          {{ formatShortDate(operationDate(operation)) }},
          {{ formatTime(operation.executedAt ?? '', operation.timeZone ?? '') }} ·
          {{ operation.timeZone }}
        </p>
        <dl class="text-note gap-item grid grid-cols-2">
          <dt>Cantidad</dt>
          <dd class="font-display text-end">{{ formatDecimal(operation.quantity) }}</dd>
          <dt>Precio unitario</dt>
          <dd class="font-display text-end">
            {{ formatUnitPrice(operation.unitPrice, operation.currency ?? 'EUR') }}
          </dd>
          <dt>Comisión</dt>
          <dd class="font-display text-end">
            {{ formatMoney(operation.fee, operation.currency ?? 'EUR') }}
          </dd>
          <dt>Total</dt>
          <dd class="font-display text-end">
            {{ formatMoney(operation.amount, operation.currency ?? 'EUR') }}
          </dd>
        </dl>
        <p
          v-if="operation.alreadyImported"
          class="text-muted text-note"
          data-preview-suggestion="linked"
        >
          Ya importado
        </p>
        <template v-else-if="operation.candidates.length">
          <p v-if="operation.reviewReason" class="text-muted text-note" data-preview-review-reason>
            {{ operation.reviewReason }}
          </p>
          <label :class="LABEL">
            {{ `Resolver ${operation.symbol} del ${formatShortDate(operationDate(operation))}` }}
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
        </template>
        <p
          v-else
          class="text-muted text-note"
          :data-preview-suggestion="operation.suggestion ?? 'create'"
        >
          {{ previewSuggestionText(operation, operation.currency ?? 'EUR') }}
        </p>
      </article>
      <ul v-if="incompatibleOperations.length" class="text-muted text-note">
        <li v-for="operation in incompatibleOperations" :key="operation.externalId">
          {{ operation.externalId }}: {{ operation.compatibilityReason }}
        </li>
      </ul>
    </section>

    <NeonButton
      v-if="configured"
      class="justify-self-start"
      danger
      :disabled="busy"
      @click="confirmingDisconnect = true"
    >
      Desconectar Bitvavo
    </NeonButton>
    <NeonConfirmDialog
      v-model:open="confirmingDisconnect"
      title="¿Desconectar Bitvavo?"
      confirm-label="Desconectar"
      @confirm="disconnect"
    >
      Se eliminan la configuración y la clave. Los movimientos importados se conservan y una
      reconexión los reconoce sin duplicarlos.
    </NeonConfirmDialog>

    <template #footer>
      <NeonButton @click="open = false">Cerrar</NeonButton>
      <NeonButton v-if="preview" variant="primary" :disabled="busy || !canConfirm" @click="confirm">
        Confirmar importación completa
      </NeonButton>
    </template>
  </NeonDetailPanel>
</template>
