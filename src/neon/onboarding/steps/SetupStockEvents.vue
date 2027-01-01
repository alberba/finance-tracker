<script setup lang="ts">
import { onMounted } from 'vue'

import { useStockEventsStore } from '../../../stores/stockevents'
import NeonStockEventsConnect from '../../sections/settings/NeonStockEventsConnect.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'

// Stock Events in the setup wizard: only the key. There are no assets yet to
// send; that is the page of Configuración.
const open = defineModel<boolean>('open', { required: true })
const store = useStockEventsStore()

onMounted(() => void store.loadConnection())
</script>

<template>
  <NeonDetailPanel v-model:open="open" title="Stock Events">
    <NeonStockEventsConnect v-if="!store.credentialConfigured" />
    <p v-else role="status" class="text-soft text-[16px]">
      <strong class="text-text font-extrabold">Conectado.</strong>
      Elige qué activos se envían en Configuración › Conexiones.
    </p>
  </NeonDetailPanel>
</template>
