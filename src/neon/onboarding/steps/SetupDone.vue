<script setup lang="ts">
import { computed } from 'vue'

import { useSetup } from '../../../composables/useSetup'
import { accountsOfKind } from '../../../domain/accounts/accounts'
import type { BudgetType } from '../../../domain/model'
import { useFinancialStateStore } from '../../../stores/financial-state'
import NeonButton from '../../ui/NeonButton.vue'

// «Listo»: what the wizard left ready. Without an account (a restored copy
// that had none) the app can't register anything yet, so it asks for one.
const financial = useFinancialStateStore()
const setup = useSetup()

/** The categories the setup counts: the income and expense ones it walks through. */
const SETUP_CATEGORY: Record<BudgetType, boolean> = {
  income: true,
  expense: true,
  saving: false,
  investment: false,
}

const lines = computed(() => {
  const { state } = financial
  const count = (n: number, one: string, many: string, none = 'Ninguno') =>
    n === 0 ? none : `${n} ${n === 1 ? one : many}`
  return [
    { label: 'Moneda', value: financial.currency || 'EUR' },
    {
      label: 'Cuentas',
      value: count(accountsOfKind(state.accounts, 'cash').length, 'cuenta', 'cuentas', 'Ninguna'),
    },
    { label: 'Fijos', value: count(state.recurringRules.length, 'fijo', 'fijos') },
    {
      label: 'Inversiones',
      value: state.stockEvents.enabled
        ? 'Stock Events'
        : count(
            accountsOfKind(state.accounts, 'investment').length,
            'inversión',
            'inversiones',
            'Ninguna',
          ),
    },
    {
      label: 'Categorías',
      value: count(
        state.categories.filter((category) => SETUP_CATEGORY[category.kind]).length,
        'categoría',
        'categorías',
        'Ninguna',
      ),
    },
  ]
})
</script>

<template>
  <div class="gap-group grid">
    <dl
      class="bg-panel border-line rounded-card frame:px-card divide-line px-group py-bond grid divide-y border"
    >
      <div
        v-for="line in lines"
        :key="line.label"
        class="gap-group flex min-h-15 items-center justify-between"
      >
        <dt class="text-soft text-[16px] font-bold">{{ line.label }}</dt>
        <dd class="font-display text-[16px] font-semibold tabular-nums">{{ line.value }}</dd>
      </div>
    </dl>
    <div v-if="financial.accounts.length === 0" class="gap-item grid justify-items-start">
      <p class="text-muted text-note">Para empezar a apuntar hace falta al menos una cuenta.</p>
      <NeonButton @click="setup.go(2)">Crear una cuenta</NeonButton>
    </div>
  </div>
</template>
