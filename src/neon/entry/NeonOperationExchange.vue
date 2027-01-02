<script setup lang="ts">
import { computed } from 'vue'

import type { OperationExchange } from '../../domain/transactions/operation'
import NeonTonalRadios from '../ui/NeonTonalRadios.vue'
import type { RateStatus } from './use-operation-money'

// The exchange of an operation made in another currency: its rate, proposed or
// typed, and which of its two amounts is shown as the main one.
const props = defineProps<{
  currency: string
  base: string
  status: RateStatus
  fieldClass: string
  labelClass: string
}>()

const rate = defineModel<string>('rate', { required: true })
const shownIn = defineModel<OperationExchange['shownIn']>('shownIn', { required: true })

const options = computed(() => [
  { value: 'base' as const, label: props.base },
  { value: 'operation' as const, label: props.currency },
])
const asking = computed(() => props.status === 'missing' && rate.value.trim() === '')
</script>

<template>
  <div class="gap-item grid grid-cols-2 items-start" data-operation-exchange>
    <div>
      <label :class="labelClass">
        Cambio de {{ currency }} a {{ base }}
        <input
          v-model="rate"
          name="exchangeRate"
          inputmode="decimal"
          autocomplete="off"
          :placeholder="status === 'loading' ? 'Buscando…' : 'Escríbelo'"
          :class="[
            fieldClass,
            'font-display placeholder:text-faint text-end tabular-nums placeholder:font-sans',
          ]"
        />
      </label>
      <p class="text-muted text-[12px]" :class="{ 'pbs-item': asking }" role="status">
        {{ asking ? 'No se ha encontrado el cambio.' : '' }}
      </p>
    </div>
    <div :class="labelClass">
      <span aria-hidden="true">Guardar en</span>
      <NeonTonalRadios
        v-model="shownIn"
        :options="options"
        class="p-bond"
        aria-label="Guardar en"
      />
    </div>
  </div>
</template>
