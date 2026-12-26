<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef, type Component } from 'vue'

import { useFinancialStateStore } from '../../../stores/financial-state'
import { PROVIDERS } from '../../providers'
import { useFormDraft } from '../../sections/settings/form-draft'
import NeonButton from '../../ui/NeonButton.vue'
import SetupEntityList from './SetupEntityList.vue'

// «¿Inviertes?»: no; yes, kept by hand (the investments and what they are worth
// today); or through a service already holding them, whose panel opens over
// the wizard as it does in Configuración. The services and their panels come
// from the same provider registry as Conexiones.
type Choice = 'no' | 'manual' | 'service'
const financial = useFinancialStateStore()
// An investment typed and not added is on screen again when the step is.
const typed = useFormDraft(() => null).has('setup-investment')
const choice = ref<Choice | null>(
  financial.state.stockEvents.enabled
    ? 'service'
    : financial.investmentAccounts.length || typed
      ? 'manual'
      : null,
)
const activeId = shallowRef<string | null>(null)
const panelComponents = Object.fromEntries(
  PROVIDERS.map((entry) => [entry.info.id, defineAsyncComponent(entry.loadPanel)]),
) as Record<string, Component>
const activePanel = computed(() =>
  activeId.value ? (panelComponents[activeId.value] ?? null) : null,
)
const panelOpen = computed({
  get: () => activeId.value !== null,
  set: (open: boolean) => {
    if (!open) activeId.value = null
  },
})

const CHOICES: ReadonlyArray<{ value: Choice; label: string }> = [
  { value: 'no', label: 'No' },
  { value: 'manual', label: 'Sí, lo llevo a mano' },
  { value: 'service', label: 'Sí, con un servicio' },
]
</script>

<template>
  <div class="gap-card grid">
    <div
      class="bg-panel2 rounded-pill gap-bond p-bond flex flex-wrap justify-self-start"
      role="group"
      aria-label="¿Inviertes?"
    >
      <button
        v-for="item in CHOICES"
        :key="item.value"
        type="button"
        class="rounded-pill outline-accent text-soft aria-pressed:bg-sel-bg aria-pressed:text-sel-text px-group min-h-10 text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
        :aria-pressed="choice === item.value"
        @click="choice = item.value"
      >
        {{ item.label }}
      </button>
    </div>

    <p v-if="choice === 'no'" class="text-muted text-note">Podrás añadirlas en Configuración.</p>

    <template v-else-if="choice === 'manual'">
      <SetupEntityList kind="investment" />
      <p class="text-muted text-note max-w-[640px]">
        Para seguir la cotización, añade después tus títulos.
      </p>
    </template>

    <ul
      v-else-if="choice === 'service'"
      class="bg-panel border-line rounded-card divide-line grid divide-y border"
      aria-label="Servicios"
    >
      <li
        v-for="provider in PROVIDERS"
        :key="provider.info.id"
        class="frame:px-card gap-x-group gap-y-item px-group py-sibling flex min-h-[76px] flex-wrap items-center"
      >
        <div class="grid min-w-0 flex-1 basis-[260px]">
          <span class="text-[16px] font-bold">{{ provider.info.name }}</span>
          <span class="text-muted text-meta">{{
            provider.setupText ?? provider.info.description
          }}</span>
        </div>
        <NeonButton @click="activeId = provider.info.id">Conectar</NeonButton>
      </li>
    </ul>

    <component
      :is="activePanel"
      v-if="activePanel"
      :key="activeId ?? undefined"
      v-model:open="panelOpen"
    />
  </div>
</template>
