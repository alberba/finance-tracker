<script setup lang="ts">
import { computed, ref } from 'vue'

import { useDataStore } from '../../../stores/data'
import NeonButton from '../../ui/NeonButton.vue'
import NeonConfirmDialog from '../../ui/NeonConfirmDialog.vue'

// «Zona peligrosa» (artboard «Datos · 2560 px»): a dashed line, the only one
// that can delete everything. «Empezar de cero» asks in two steps, in the same
// dialog: download a copy, and delete once the user has it.
const dataStore = useDataStore()
const confirming = ref(false)
const working = ref(false)
/** The revision of the downloaded copy: with it, the second step. */
const backupRevision = ref<number | null>(null)
const outdated = ref(false)

const step = computed(() => {
  if (backupRevision.value !== null) {
    return {
      title: '¿Borrar todos tus datos?',
      message: 'Comprueba que la copia se ha descargado: sin ella no podrás recuperarlos.',
      confirmLabel: 'Borrar todo',
      danger: true,
    }
  }
  return {
    title: '¿Empezar de cero?',
    message: outdated.value
      ? 'Algo ha cambiado desde la copia: consérvala y descarga otra.'
      : 'Se borrarán todos tus datos y las claves de tus conexiones. Antes, descarga una copia.',
    confirmLabel: 'Descargar copia',
    danger: false,
  }
})

function open(): void {
  backupRevision.value = null
  outdated.value = false
  confirming.value = true
}

async function advance(): Promise<void> {
  working.value = true
  const revision = backupRevision.value
  if (revision === null) {
    backupRevision.value = await dataStore.downloadFreshBackup()
  } else if ((await dataStore.startFresh(revision)) === 'stale') {
    backupRevision.value = null
    outdated.value = true
  }
  working.value = false
}
</script>

<template>
  <section
    aria-labelledby="data-danger-title"
    class="border-line rounded-card motion-safe:animate-rise gap-group px-card py-sibling @max-lg:px-group flex min-w-0 items-center justify-between border border-dashed motion-safe:[animation-delay:210ms]"
    data-data-danger
  >
    <h2 id="data-danger-title" class="text-block-title font-sans font-extrabold">Zona peligrosa</h2>
    <NeonButton id="start-fresh" danger class="-me-group" @click="open">Empezar de cero</NeonButton>

    <NeonConfirmDialog
      v-model:open="confirming"
      :title="step.title"
      :confirm-label="step.confirmLabel"
      :danger="step.danger"
      :busy="working"
      stays-open
      @confirm="advance"
    >
      {{ step.message }}
    </NeonConfirmDialog>
  </section>
</template>
