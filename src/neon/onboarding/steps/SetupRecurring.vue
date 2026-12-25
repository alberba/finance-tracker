<script setup lang="ts">
import { computed, ref } from 'vue'

import { baseCurrencyOf } from '../../../domain/investment/exchange-rates'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useRecurringStore } from '../../../stores/recurring'
import NeonRuleFormPanel from '../../sections/settings/NeonRuleFormPanel.vue'
import { rulesTable } from '../../sections/settings/view-model'
import NeonFigure from '../../ui/NeonFigure.vue'

// «Ingresos y gastos fijos»: the recurring rules, created with the same panel
// as in Configuración, which opens over the wizard.
const financial = useFinancialStateStore()
const recurringStore = useRecurringStore()
const table = computed(() =>
  rulesTable(
    recurringStore.rules,
    financial.state.accounts,
    financial.state.categories,
    baseCurrencyOf(financial.state),
  ),
)
const panelOpen = ref(false)
</script>

<template>
  <div class="gap-sibling grid">
    <div v-if="table.rows.length" class="bg-panel border-line rounded-card border">
      <ul
        class="frame:px-card divide-line px-group py-bond grid divide-y"
        aria-label="Fijos creados"
      >
        <li
          v-for="row in table.rows"
          :key="row.id"
          class="gap-group flex min-h-[68px] items-center"
        >
          <div class="grid min-w-0 flex-1">
            <span class="truncate text-[16px] font-bold">{{ row.name }}</span>
            <span class="text-muted text-meta truncate"
              >{{ row.frequency }} · {{ row.detail }}</span
            >
          </div>
          <NeonFigure
            :value="row.amount"
            class="text-end text-[16px] font-semibold"
            :class="row.income ? 'text-gain' : ''"
          />
        </li>
      </ul>
      <p class="border-line text-muted text-meta frame:px-card px-group py-sibling border-t">
        Al mes: {{ table.netText }}
      </p>
    </div>

    <button
      type="button"
      class="border-line rounded-card text-text outline-accent gap-sibling px-group flex min-h-15 items-center border border-dashed text-[15px] font-extrabold focus-visible:outline-2"
      @click="panelOpen = true"
    >
      <svg
        viewBox="0 0 24 24"
        class="size-5"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="M12 5v14M5 12h14" />
      </svg>
      Añadir un fijo
    </button>

    <NeonRuleFormPanel v-model:open="panelOpen" />
  </div>
</template>
