<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'

import { useDataStore } from '../../../stores/data'
import NeonButton from '../../ui/NeonButton.vue'

// «Zona peligrosa» (artboard «Datos · 2560 px»): a dashed block, the only one
// that can delete everything. «Empezar de cero» goes in two steps, in place:
// download a copy, and delete once the user says they have it.
const dataStore = useDataStore()
const confirming = ref(false)
const working = ref(false)
/** The revision of the downloaded copy: with it, the second step. */
const backupRevision = ref<number | null>(null)
const outdated = ref(false)
const panel = ref<HTMLElement | null>(null)

const consequence = computed(() => {
  if (backupRevision.value !== null) {
    return 'Comprueba que tienes la copia: se borrarán todos tus datos y las claves de tus conexiones.'
  }
  return outdated.value
    ? 'Algo ha cambiado desde la copia y no se ha borrado nada: descarga otra.'
    : 'Se descargará una copia y se borrarán todos tus datos y las claves de tus conexiones.'
})

/** The panel is taller than the button it replaces: on a phone it opens under the bottom bar. */
async function open(): Promise<void> {
  confirming.value = true
  await nextTick()
  panel.value?.scrollIntoView({ block: 'center' })
  focusPanel()
}

/** Each step replaces the button that had the focus. */
function focusPanel(): void {
  panel.value?.focus({ preventScroll: true })
}

function close(): void {
  confirming.value = false
  backupRevision.value = null
  outdated.value = false
}

async function downloadBackup(): Promise<void> {
  working.value = true
  backupRevision.value = await dataStore.downloadFreshBackup()
  working.value = false
  focusPanel()
}

async function deleteAll(revision: number): Promise<void> {
  working.value = true
  const result = await dataStore.startFresh(revision)
  working.value = false
  if (result !== 'stale') return
  backupRevision.value = null
  outdated.value = true
  focusPanel()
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

    <NeonButton v-if="!confirming" id="start-fresh" danger class="@max-lg:w-full" @click="open">
      Empezar de cero
    </NeonButton>

    <div
      v-else
      ref="panel"
      tabindex="-1"
      class="gap-sibling flex min-w-0 flex-[1_1_360px] flex-col outline-none"
      role="alertdialog"
      aria-labelledby="data-fresh-title"
    >
      <p id="data-fresh-title" class="text-[16px] font-extrabold">¿Empezar de cero?</p>
      <p class="text-soft text-[15px]" aria-live="polite">{{ consequence }}</p>
      <div class="gap-sibling flex flex-wrap">
        <NeonButton class="flex-[1_1_140px]" :disabled="working" @click="close">
          Cancelar
        </NeonButton>
        <NeonButton
          v-if="backupRevision === null"
          key="download"
          class="flex-[1_1_180px]"
          :disabled="working"
          :aria-busy="working"
          @click="downloadBackup"
        >
          Descargar copia
        </NeonButton>
        <NeonButton
          v-else
          key="delete"
          danger
          class="flex-[1_1_180px]"
          :disabled="working"
          :aria-busy="working"
          @click="deleteAll(backupRevision)"
        >
          Ya la tengo, borrar
        </NeonButton>
      </div>
    </div>
  </section>
</template>
