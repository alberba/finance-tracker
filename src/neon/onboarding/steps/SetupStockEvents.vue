<script setup lang="ts">
import { nextTick, onMounted, useTemplateRef, watch } from 'vue'

import { recoverFocus } from '../../../lib/client/focus'
import { useStockEventsStore } from '../../../stores/stockevents'
import NeonStockEventsConnect from '../../sections/settings/NeonStockEventsConnect.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'

// Stock Events in the setup wizard: only the key. There are no assets yet to
// send; that is the page of Configuración.
const open = defineModel<boolean>('open', { required: true })
const store = useStockEventsStore()

const connected = useTemplateRef<HTMLElement>('connected')

onMounted(() => void store.loadConnection())
// The form leaves with the button that had the focus.
watch(
  () => store.credentialConfigured,
  async () => {
    await nextTick()
    if (connected.value) recoverFocus(connected.value)
  },
)
</script>

<template>
  <NeonDetailPanel v-model:open="open" title="Stock Events">
    <NeonStockEventsConnect v-if="!store.credentialConfigured" />
    <p
      v-else
      ref="connected"
      tabindex="-1"
      role="status"
      class="text-soft text-[16px] outline-none"
    >
      <strong class="text-text font-extrabold">Conectado.</strong>
      Elige qué activos se envían en Configuración › Conexiones.
    </p>
  </NeonDetailPanel>
</template>
