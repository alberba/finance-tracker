<script setup lang="ts">
import { nextTick, ref, useTemplateRef } from 'vue'

import { useStockEventsStore } from '../../../stores/stockevents'
import NeonButton from '../../ui/NeonButton.vue'
import type { PendingDeletion } from './deletion'
import NeonStockEventsKeyForm from './NeonStockEventsKeyForm.vue'

// The saved key, told by its last characters. «Cambiar» opens the field of
// another one; only «Quitar», once confirmed, removes it.
const emit = defineEmits<{ ask: [deletion: PendingDeletion]; removed: [] }>()

const store = useStockEventsStore()
const changing = ref(false)
const saved = useTemplateRef<HTMLElement>('saved')

function change(): void {
  changing.value = true
}

async function keep(): Promise<void> {
  changing.value = false
  await nextTick()
  saved.value?.querySelector('button')?.focus()
}

function askRemoval(): void {
  emit('ask', {
    title: '¿Quitar la clave?',
    message: 'Tus compras y ventas dejarán de enviarse. Las listas y los tickers se conservan.',
    confirmLabel: 'Quitar',
    run: async () => {
      if ((await store.removeApiKey()).ok) emit('removed')
    },
  })
}

defineExpose({ change })
</script>

<template>
  <div v-if="changing" class="py-sibling">
    <NeonStockEventsKeyForm
      label="Clave nueva"
      action="Guardar"
      replaces
      @saved="keep"
      @cancel="keep"
    />
  </div>
  <div v-else ref="saved" class="flex min-h-16 flex-wrap items-center justify-between">
    <span class="font-mono text-[15px] font-bold">{{ store.maskedApiKey || 'Guardada' }}</span>
    <span class="-me-group flex">
      <NeonButton @click="change">Cambiar</NeonButton>
      <NeonButton danger :disabled="store.isSavingCredential" @click="askRemoval"
        >Quitar</NeonButton
      >
    </span>
  </div>
</template>
