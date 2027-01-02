<script setup lang="ts">
import { previewOperationDate } from '../../providers/preview'
import type { IntegrationPreviewOperation } from '../../../domain/integrations/types'
import {
  formatDecimal,
  formatMoney,
  formatShortDate,
  formatTime,
  formatUnitPrice,
} from '../../../lib/format'

// One purchase or sale of an import preview; what will happen to it goes in
// the slot.
defineProps<{ operation: IntegrationPreviewOperation }>()
</script>

<template>
  <article class="border-line gap-sibling pbs-group grid border-t">
    <div class="gap-sibling flex items-center justify-between">
      <strong class="font-mono">{{ operation.symbol }}</strong>
      <span class="text-muted text-meta font-bold">{{
        operation.side === 'buy' ? 'Compra' : 'Venta'
      }}</span>
    </div>
    <p class="text-muted text-note">
      {{ formatShortDate(previewOperationDate(operation)) }},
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
    <slot />
  </article>
</template>
