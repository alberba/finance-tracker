<script setup lang="ts">
import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { useFieldError } from '../../ui/field-error'
import NeonFieldError from '../../ui/NeonFieldError.vue'
import { AMOUNT_ERROR } from './review-view-model'

// «Nuevo presupuesto» of one category in the desktop «Revisar {mes}»: each field says what is
// wrong with its own amount on leaving it.
const props = defineProps<{ draft: string; invalid: boolean }>()
const emit = defineEmits<{ 'update:draft': [value: string] }>()

const { currencySymbol } = useMoneyFormatter()
const error = useFieldError({ amount: () => props.draft })
</script>

<template>
  <label class="text-muted gap-item grid text-[13px] font-bold">
    <span>Nuevo presupuesto</span>
    <span class="gap-item flex items-center">
      <input
        type="text"
        inputmode="decimal"
        :value="draft"
        v-bind="error.attrs('amount')"
        class="border-ctrl-line aria-invalid:border-loss bg-panel text-text font-display outline-accent px-group min-h-[46px] w-full min-w-0 flex-1 rounded-[14px] border text-end text-base font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2"
        @input="emit('update:draft', ($event.target as HTMLInputElement).value)"
        @blur="invalid && error.mark('amount', AMOUNT_ERROR)"
      />
      <span aria-hidden="true" class="text-muted text-base">{{ currencySymbol }}</span>
    </span>
    <NeonFieldError v-bind="error.shown('amount')" />
  </label>
</template>
