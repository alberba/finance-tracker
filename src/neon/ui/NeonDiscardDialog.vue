<script setup lang="ts">
import { ref, watch } from 'vue'

import NeonConfirmDialog from './NeonConfirmDialog.vue'

// The question of `useDiscardGuard`, the same in every sheet.
const open = defineModel<boolean>('open', { required: true })
defineEmits<{ discard: [] }>()

// Every sheet has one: it is not on the page until it first asks.
const asked = ref(false)
watch(open, () => (asked.value = true))
</script>

<template>
  <NeonConfirmDialog
    v-if="asked"
    v-model:open="open"
    title="¿Descartar lo escrito?"
    cancel-label="Seguir escribiendo"
    confirm-label="Descartar"
    @confirm="$emit('discard')"
  >
    No se ha guardado.
  </NeonConfirmDialog>
</template>
