<script setup lang="ts">
import { computed, ref } from 'vue'

import { useDataStore } from '../../../stores/data'
import NeonButton from '../../ui/NeonButton.vue'
import NeonConfirmDialog from '../../ui/NeonConfirmDialog.vue'
import NeonHoldButton from '../../ui/NeonHoldButton.vue'

// «Zona peligrosa» (artboard «Datos · 2560 px»): a dashed line, the only one
// that can delete everything. «Empezar de cero» asks in two steps, in the same
// dialog: download a copy, and hold to delete once the user has it.
const dataStore = useDataStore()
const confirming = ref(false)
const working = ref(false)
/** The revision of the downloaded copy: with it, the second step. */
const backupRevision = ref<number | null>(null)
const outdated = ref(false)
const unanswered = ref(false)

const step = computed(() => {
  if (unanswered.value)
    return {
      title: 'Sin respuesta',
      message: 'No sabemos si tus datos se borraron. Puedes repetirlo.',
    }
  if (backupRevision.value !== null)
    return { title: 'Copia descargada', message: 'Compruébala antes de borrar.' }
  return {
    title: '¿Empezar de cero?',
    message: outdated.value
      ? 'Algo ha cambiado desde la copia: consérvala y descarga otra.'
      : 'Se borran tus datos y tus conexiones.',
  }
})

function open(): void {
  backupRevision.value = null
  outdated.value = false
  unanswered.value = false
  confirming.value = true
}

async function advance(): Promise<void> {
  working.value = true
  const revision = backupRevision.value
  if (revision === null) {
    backupRevision.value = await dataStore.downloadFreshBackup()
  } else {
    const outcome = await dataStore.startFresh(revision)
    if (outcome === 'unknown') unanswered.value = true
    if (outcome === 'stale') {
      backupRevision.value = null
      outdated.value = true
      unanswered.value = false
    }
  }
  working.value = false
}
</script>

<template>
  <section
    data-report-block="data-danger"
    aria-labelledby="data-danger-title"
    class="border-line rounded-card motion-safe:animate-rise gap-group px-card py-sibling @max-lg:px-group flex min-w-0 items-center justify-between border border-dashed motion-safe:[animation-delay:210ms] @max-[16rem]:flex-wrap"
    data-data-danger
  >
    <h2 id="data-danger-title" class="text-block-title font-sans font-extrabold">Zona peligrosa</h2>
    <NeonButton id="start-fresh" danger class="-me-group" @click="open">Empezar de cero</NeonButton>

    <NeonConfirmDialog v-model:open="confirming" :title="step.title" :busy="working">
      {{ step.message }}
      <template #actions="{ cancel }">
        <div class="gap-bond pbs-bond grid">
          <NeonButton
            v-if="backupRevision === null"
            variant="primary"
            :disabled="working"
            :aria-busy="working"
            @click="advance"
          >
            Descargar copia
          </NeonButton>
          <NeonHoldButton v-else :disabled="working" :aria-busy="working" @confirm="advance">
            Mantén pulsado para borrar
          </NeonHoldButton>
          <NeonButton :disabled="working" @click="cancel">Cancelar</NeonButton>
        </div>
      </template>
    </NeonConfirmDialog>
  </section>
</template>
