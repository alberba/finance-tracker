<script setup lang="ts">
import { ref, useTemplateRef } from 'vue'

import type { BudgetType } from '../../../scripts/types'
import { useSettingsStore } from '../../../stores/settings'
import NeonButton from '../../ui/NeonButton.vue'
import { useFormDraft } from './form-draft'
import NeonSettingsField from './NeonSettingsField.vue'

// The field that adds a category at the end of the list of its type. Changing
// the type keeps the name typed and drops the error of the previous list.
const props = defineProps<{
  kind: BudgetType
  /** «de ingresos», for the name of the field. */
  noun: string
}>()

const settingsStore = useSettingsStore()
const name = ref('')
// What was typed and not added comes back with the list.
const draft = useFormDraft(() => ({ name: name.value }))
name.value = draft.open(`new-${props.kind}`, { name: '' }).name
const field = useTemplateRef<InstanceType<typeof NeonSettingsField>>('field')
const adding = ref(false)

async function add(): Promise<void> {
  if (adding.value || !field.value?.validate()) return
  adding.value = true
  const added = await settingsStore
    .addCategory(props.kind, name.value)
    .finally(() => (adding.value = false))
  if (added) name.value = ''
}
</script>

<template>
  <div class="gap-item grid grid-cols-[minmax(0,1fr)_auto] items-start">
    <NeonSettingsField
      :key="kind"
      ref="field"
      v-model="name"
      :check="(value) => settingsStore.categoryNameProblem(kind, value)"
      :label="`Nueva categoría ${noun}`"
      placeholder="Nueva categoría"
      @keydown.enter="add"
    />
    <NeonButton @click="add">Añadir</NeonButton>
  </div>
</template>
