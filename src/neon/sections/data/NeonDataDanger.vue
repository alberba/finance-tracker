<script setup lang="ts">
import { ref } from 'vue'

import { useDataStore } from '../../../stores/data'
import NeonButton from '../../ui/NeonButton.vue'

// «Zona peligrosa» (artboard «Datos · 2560 px»): a dashed block, the only one
// that can delete everything. «Empezar de cero» asks once more, in place, before
// it downloads a copy and deletes the data.
const dataStore = useDataStore()
const confirming = ref(false)
const working = ref(false)

async function startFresh(): Promise<void> {
  working.value = true
  await dataStore.startFresh()
  working.value = false
  confirming.value = false
}
</script>

<template>
  <section
    aria-labelledby="data-danger-title"
    class="border-line rounded-card motion-safe:animate-rise gap-x-card gap-y-group p-card @max-lg:p-group flex min-w-0 flex-wrap items-center justify-between border border-dashed motion-safe:[animation-delay:210ms]"
    data-data-danger
  >
    <div class="gap-item grid min-w-0 flex-[1_1_360px]">
      <h2 id="data-danger-title" class="text-block-title font-sans font-extrabold">
        Zona peligrosa
      </h2>
      <p v-if="!confirming" class="text-muted text-note">
        Empezar de cero descarga una copia y borra todos tus datos.
      </p>
    </div>

    <NeonButton
      v-if="!confirming"
      id="start-fresh"
      danger
      class="@max-lg:w-full"
      @click="confirming = true"
    >
      Empezar de cero
    </NeonButton>

    <div
      v-else
      class="gap-sibling flex min-w-0 flex-[1_1_360px] flex-col"
      role="alertdialog"
      aria-labelledby="data-fresh-title"
    >
      <p id="data-fresh-title" class="text-[16px] font-extrabold">¿Empezar de cero?</p>
      <p class="text-soft text-[15px]">Se descargará una copia y se borrarán todos tus datos.</p>
      <div class="gap-sibling flex flex-wrap">
        <NeonButton class="flex-[1_1_140px]" :disabled="working" @click="confirming = false">
          Cancelar
        </NeonButton>
        <NeonButton
          danger
          class="flex-[1_1_180px]"
          :disabled="working"
          :aria-busy="working"
          @click="startFresh"
        >
          Descargar copia y borrar
        </NeonButton>
      </div>
    </div>
  </section>
</template>
