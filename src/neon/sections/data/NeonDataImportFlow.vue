<script setup lang="ts">
import { computed, defineAsyncComponent, useTemplateRef, watch, type Component } from 'vue'

import { recoverFocus } from '../../../lib/client/focus'
import { DATA_IMPORT_PROVIDERS } from '../../providers'
import NeonButton from '../../ui/NeonButton.vue'
import {
  importStepLabel,
  type ImportOrigin,
  type ImportResult,
  type ImportStep,
} from './view-model'

// The import flow that opens inside «Entrada y salida» (artboard «Datos ·
// 2560 px»): first where the data comes from, then a review before anything
// is replaced or added, then the result. A JSON copy replaces everything, so
// it waits for the queue to be empty; registry providers only add what is new.
const props = defineProps<{
  step: ImportStep
  origin: ImportOrigin | null
  /** The account's server provider imports need the server; the demo does not have it. */
  serverImport: boolean
  fileName: string | null
  /** Why the file just chosen is not a backup; empty when nothing is wrong. */
  fileError: string
  /** Changes still waiting to be sent: a restore would drop them. */
  blocked: boolean
  syncing: boolean
  canSync: boolean
  working: boolean
  done: ImportResult | null
}>()

defineEmits<{
  close: []
  pick: [origin: ImportOrigin]
  back: []
  chooseFile: []
  confirmJson: []
  sync: []
  reset: []
  providerDone: [result: { origin: string; imported: number; duplicates: number }]
}>()

const ORIGINS = [
  {
    origin: 'json' as const,
    label: 'Archivo JSON',
    description: 'Una copia completa. Sustituye todos tus datos actuales.',
    icon: 'M12 20V9M7 13l5-5 5 5M5 4h14',
  },
]
const origins = computed(() => [
  ...ORIGINS,
  ...(props.serverImport
    ? DATA_IMPORT_PROVIDERS.map((entry) => ({
        origin: entry.info.id,
        label: entry.info.name,
        description: entry.dataImport.description,
        icon: entry.dataImport.icon,
      }))
    : []),
])
const providerComponents = Object.fromEntries(
  DATA_IMPORT_PROVIDERS.map((entry) => [
    entry.info.id,
    defineAsyncComponent(entry.dataImport.load),
  ]),
) as Record<string, Component>
const activeProvider = computed(() =>
  props.origin && props.origin !== 'json' ? (providerComponents[props.origin] ?? null) : null,
)

// Each step takes away the control that led to it: the focus goes on to the new one.
const flow = useTemplateRef<HTMLElement>('flow')
watch(
  () => [props.step, props.origin, props.fileName, props.blocked],
  () =>
    recoverFocus(
      flow.value?.querySelector<HTMLElement>('[data-origin]') ??
        flow.value?.querySelector<HTMLElement>('#data-flow-title'),
    ),
  { flush: 'post' },
)
</script>

<template>
  <section
    id="data-import-flow"
    ref="flow"
    data-report-block="data-import"
    aria-labelledby="data-flow-title"
    class="bg-panel2 motion-safe:animate-sheet-in gap-group p-group flex min-w-0 flex-col rounded-[18px]"
    data-import-flow
  >
    <div class="gap-sibling flex items-center justify-between">
      <div class="gap-bond grid min-w-0">
        <h3
          id="data-flow-title"
          tabindex="-1"
          class="text-block-title font-sans font-extrabold outline-none"
        >
          Importar
        </h3>
        <p class="text-muted text-meta" data-import-step>{{ importStepLabel(step) }}</p>
      </div>
      <NeonButton @click="$emit('close')">Cerrar</NeonButton>
    </div>

    <ul v-if="step === 'origin'" class="gap-sibling grid list-none">
      <li v-for="item in origins" :key="item.origin">
        <button
          type="button"
          class="bg-panel text-text outline-accent gap-group px-group py-sibling flex min-h-18 w-full items-center rounded-[18px] text-start focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
          :data-origin="item.origin"
          @click="$emit('pick', item.origin)"
        >
          <span
            class="bg-panel2 text-accent-text grid size-10 shrink-0 place-items-center rounded-full"
            aria-hidden="true"
          >
            <svg
              class="size-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path :d="item.icon" />
            </svg>
          </span>
          <span class="gap-bond grid min-w-0 flex-1">
            <span class="text-[16px] font-bold">{{ item.label }}</span>
            <span class="text-muted text-meta">{{ item.description }}</span>
          </span>
          <svg
            class="text-muted size-[18px] shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
        </button>
      </li>
    </ul>

    <div v-else-if="step === 'review' && origin === 'json'" class="gap-group flex flex-col">
      <template v-if="fileName">
        <p class="text-soft text-[15px]">
          <span class="text-text font-bold [overflow-wrap:anywhere]">{{ fileName }}</span>
          sustituirá todos tus datos: lo que no esté en la copia se perderá.
        </p>
        <div
          v-if="blocked"
          class="bg-panel border-ctrl-line gap-sibling px-group py-sibling flex flex-col items-start rounded-[18px] border-s-2"
          data-import-blocked
        >
          <p class="text-[15px] font-bold">Envía tus cambios pendientes antes de importar.</p>
          <!-- Not `disabled`: that would drop the focus. -->
          <NeonButton
            class="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            variant="primary"
            :aria-disabled="!canSync"
            :aria-busy="syncing"
            @click="canSync && $emit('sync')"
          >
            {{ syncing ? 'Sincronizando…' : 'Sincronizar ahora' }}
          </NeonButton>
        </div>
        <div class="gap-sibling flex flex-wrap items-center">
          <NeonButton @click="$emit('back')">Cambiar origen</NeonButton>
          <NeonButton
            class="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            danger
            :aria-disabled="blocked || working"
            :aria-busy="working"
            @click="blocked || working || $emit('confirmJson')"
          >
            {{ working ? 'Restaurando…' : 'Sustituir mis datos' }}
          </NeonButton>
        </div>
      </template>
      <template v-else>
        <p v-if="fileError" class="text-loss text-[15px] font-bold" role="alert">{{ fileError }}</p>
        <p v-else class="text-soft text-[15px]">Elige una copia JSON exportada desde Datos.</p>
        <div class="gap-sibling flex flex-wrap items-center">
          <NeonButton @click="$emit('back')">Cambiar origen</NeonButton>
          <NeonButton variant="primary" @click="$emit('chooseFile')"
            >Elegir archivo JSON</NeonButton
          >
        </div>
      </template>
    </div>

    <component
      :is="activeProvider"
      v-else-if="step === 'review' && activeProvider"
      :key="origin ?? undefined"
      @done="
        $emit('providerDone', {
          origin: origin ?? '',
          imported: $event.imported,
          duplicates: $event.duplicates,
        })
      "
    >
      <template #back>
        <NeonButton @click="$emit('back')">Cambiar origen</NeonButton>
      </template>
    </component>

    <div
      v-else-if="step === 'done' && done"
      class="gap-sibling flex flex-col items-start"
      role="status"
    >
      <p class="text-[18px] font-extrabold" data-import-done>{{ done.title }}</p>
      <p class="text-soft text-[15px]">{{ done.text }}</p>
      <NeonButton @click="$emit('reset')">Hacer otra importación</NeonButton>
    </div>
  </section>
</template>
