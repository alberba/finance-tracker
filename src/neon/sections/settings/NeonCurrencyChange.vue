<script setup lang="ts">
import { ref } from 'vue'

import { hasAmounts } from '../../../domain/settings/amounts'
import { currencySymbol, formatWholeMoney } from '../../../lib/format'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useSettingsStore } from '../../../stores/settings'
import NeonConfirmDialog from '../../ui/NeonConfirmDialog.vue'

// Changes the base currency for Preferencias and the setup wizard. Amounts are
// not converted, so with any saved it asks first.
const financial = useFinancialStateStore()
const settingsStore = useSettingsStore()

const open = ref(false)
// The dialog keeps what it says while it closes.
const from = ref('EUR')
const to = ref('EUR')
let confirmed = false
let origin: HTMLElement | null = null
let answer: ((accepted: boolean) => void) | null = null

function ask(currency: string): Promise<boolean> {
  from.value = financial.currency || 'EUR'
  to.value = currency
  confirmed = false
  open.value = true
  return new Promise((resolve) => (answer = resolve))
}

// Leaving a field with Tab opens the dialog with the focus on nothing, so the
// dialog cannot give it back.
function closed(): void {
  origin?.focus({ preventScroll: true })
  answer?.(confirmed)
}

/** `field` is where the currency was typed: the focus goes back to it. */
async function change(
  currency: string,
  field: HTMLElement | null = null,
): Promise<'saved' | 'cancelled' | 'failed'> {
  origin = field
  if (hasAmounts(financial.state) && !(await ask(currency))) return 'cancelled'
  return (await settingsStore.saveCurrency(currency)) ? 'saved' : 'failed'
}

defineExpose({ change })
</script>

<template>
  <NeonConfirmDialog
    v-model:open="open"
    :title="`¿Cambiar a ${currencySymbol(to)}?`"
    confirm-label="Cambiar moneda"
    @confirm="confirmed = true"
    @close="closed"
  >
    Tus importes no se convierten: {{ formatWholeMoney(1000, from) }} pasan a ser
    {{ formatWholeMoney(1000, to) }}.
  </NeonConfirmDialog>
</template>
