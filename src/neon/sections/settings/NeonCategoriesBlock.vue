<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, nextTick, ref, useId, useTemplateRef } from 'vue'

import type { BudgetType } from '../../../scripts/types'
import { useSettingsStore } from '../../../stores/settings'
import NeonButton from '../../ui/NeonButton.vue'
import NeonTonalRadios from '../../ui/NeonTonalRadios.vue'
import type { PendingDeletion } from './deletion'
import NeonCategoryAdd from './NeonCategoryAdd.vue'
import NeonCategoryList from './NeonCategoryList.vue'
import NeonSettingsBlock from './NeonSettingsBlock.vue'
import { CATEGORY_KINDS } from './view-model'

// Categorías: what movements are classified with, one list per type, and one
// «Nueva categoría» for them all. The order is the one the selects of the
// whole app show.
const emit = defineEmits<{ ask: [deletion: PendingDeletion] }>()
const { viewModel } = storeToRefs(useSettingsStore())

const KIND_OPTIONS = CATEGORY_KINDS.map(({ kind, label }) => ({ value: kind, label }))
const formId = useId()
const form = useTemplateRef<HTMLElement>('form')
const adding = ref(false)
const newKind = ref<BudgetType>('expense')
const newNoun = computed(() => CATEGORY_KINDS.find(({ kind }) => kind === newKind.value)!.noun)

async function toggleAdding(): Promise<void> {
  adding.value = !adding.value
  await nextTick()
  if (adding.value)
    form.value?.querySelector<HTMLInputElement>('input:not([type="radio"])')?.focus()
}
</script>

<template>
  <NeonSettingsBlock id="categorias" title="Categorías">
    <div class="@container">
      <div class="gap-card grid grid-cols-2 items-start @min-[60rem]:grid-cols-4">
        <NeonCategoryList
          v-for="{ kind, label, noun, tagsKey } in CATEGORY_KINDS"
          :key="kind"
          :title="label"
          :noun="noun"
          :kind="kind"
          :tags="viewModel[tagsKey]"
          :addable="false"
          @ask="emit('ask', $event)"
        />
      </div>
    </div>
    <NeonButton
      class="-ms-group justify-self-start"
      :aria-expanded="adding"
      :aria-controls="formId"
      @click="toggleAdding"
    >
      Nueva categoría
    </NeonButton>
    <!-- Closed, it keeps the name typed. -->
    <div v-show="adding" :id="formId" ref="form" class="gap-sibling grid max-w-[520px]">
      <NeonTonalRadios
        v-model="newKind"
        :options="KIND_OPTIONS"
        class="p-bond"
        aria-label="Tipo de la nueva categoría"
      />
      <NeonCategoryAdd :kind="newKind" :noun="newNoun" />
    </div>
  </NeonSettingsBlock>
</template>
