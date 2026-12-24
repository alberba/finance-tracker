<script setup lang="ts">
import { storeToRefs } from 'pinia'

import { useSettingsStore } from '../../../stores/settings'
import type { PendingDeletion } from './deletion'
import NeonCategoryList from './NeonCategoryList.vue'
import NeonSettingsBlock from './NeonSettingsBlock.vue'

// Categorías: what movements are classified with, one list per type.
// The order is the one the selects of the whole app show.
const emit = defineEmits<{ ask: [deletion: PendingDeletion] }>()
const { viewModel } = storeToRefs(useSettingsStore())
</script>

<template>
  <NeonSettingsBlock id="categorias" title="Categorías">
    <div class="@container">
      <div class="gap-card grid grid-cols-2 items-start @min-[60rem]:grid-cols-4">
        <NeonCategoryList
          title="Ingresos"
          noun="de ingresos"
          kind="income"
          :tags="viewModel.incomeCategories"
          @ask="emit('ask', $event)"
        />
        <NeonCategoryList
          title="Gastos"
          noun="de gastos"
          kind="expense"
          :tags="viewModel.expenseCategories"
          @ask="emit('ask', $event)"
        />
        <NeonCategoryList
          title="Ahorro"
          noun="de ahorro"
          kind="saving"
          :tags="viewModel.savingCategories"
          @ask="emit('ask', $event)"
        />
        <NeonCategoryList
          title="Inversión"
          noun="de inversión"
          kind="investment"
          :tags="viewModel.investmentCategories"
          @ask="emit('ask', $event)"
        />
      </div>
    </div>
  </NeonSettingsBlock>
</template>
