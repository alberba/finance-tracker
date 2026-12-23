<script setup lang="ts">
import { computed } from 'vue'

import type { OperationExchange } from '../../lib/operation'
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
  <div class="grid grid-cols-2 items-start gap-2" data-operation-exchange>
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
    <div :class="labelClass">
      <span aria-hidden="true">Guardar en</span>
      <div class="bg-bg rounded-field flex gap-1 p-0.5" role="radiogroup" aria-label="Guardar en">
        <button
          v-for="option in options"
          :key="option.value"
          type="button"
          role="radio"
          :aria-checked="shownIn === option.value"
          class="min-h-11 flex-1 rounded-lg px-2 text-[14px] font-extrabold underline-offset-4 focus-visible:underline focus-visible:outline-2 focus-visible:outline-transparent active:brightness-90 motion-safe:transition-colors motion-safe:duration-160"
          :class="shownIn === option.value ? 'bg-accent/12 text-text' : 'text-soft'"
          @click="shownIn = option.value"
        >
          {{ option.label }}
        </button>
      </div>
    </div>
    <span class="sr-only" role="status">{{
      asking ? `No se ha encontrado el cambio de ${currency} a ${base}. Escríbelo a mano.` : ''
    }}</span>
  </div>
</template>
