<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, shallowRef, type Component } from 'vue'

import { isDemoMode } from '../../../scripts/demo-mode'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { PROVIDERS } from '../../providers'
import { attentionText } from '../../providers/attention'
import type { ProviderRegistryEntry } from '../../providers'
import NeonSettingsBlock from './NeonSettingsBlock.vue'
import type { SettingsPageId } from './view-model'

// Conexiones: the services linked to the tracker, each card and panel coming
// from the explicit provider registry. This block never knows a provider by
// name; adding one is adding its registry entry. One with a page of its own
// opens that instead of a panel.
const emit = defineEmits<{ open: [page: SettingsPageId] }>()

const financialStateStore = useFinancialStateStore()
const demo = isDemoMode()
/** What each connection needs, by provider; nothing for one in order. */
const attention = computed(
  () =>
    new Map(
      financialStateStore.state.connectionAttention.map((item) => [
        item.provider,
        attentionText(item),
      ]),
    ),
)

const activeId = shallowRef<string | null>(null)
const launcher = shallowRef<HTMLElement | null>(null)
// The panel stays mounted while its exit animation runs; `closed` unmounts it.
const panelOpen = shallowRef(false)

const panelComponents = Object.fromEntries(
  PROVIDERS.map((entry) => [entry.info.id, defineAsyncComponent(entry.loadPanel)]),
) as Record<string, Component>

const activePanel = computed(() =>
  activeId.value ? (panelComponents[activeId.value] ?? null) : null,
)

function launch(event: MouseEvent, { info, page }: ProviderRegistryEntry): void {
  if (page) return emit('open', page)
  // WebKit does not focus a button on a pointer click, and the panel hands the
  // focus back to what had it.
  launcher.value = event.currentTarget as HTMLButtonElement
  launcher.value.focus()
  activeId.value = info.id
  panelOpen.value = true
}

function onClosed(): void {
  activeId.value = null
  panelOpen.value = false
  // The panel is mounted on demand: if it never handed the focus back (it was
  // unmounted or failed to load), the launcher gets it from here.
  void nextTick(() => launcher.value?.focus())
}
</script>

<template>
  <NeonSettingsBlock id="conexiones" title="Conexiones">
    <p v-if="demo" class="text-muted text-note">En la demo no se pueden cambiar las conexiones.</p>
    <ul
      class="gap-group grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))]"
      aria-label="Servicios conectados"
    >
      <li v-for="provider in PROVIDERS" :key="provider.info.id" class="flex">
        <article
          class="bg-panel border-line rounded-card gap-sibling p-group @lg:gap-group @lg:p-card flex min-w-0 flex-1 flex-col border"
          :data-provider-card="provider.info.id"
        >
          <div class="gap-group flex items-center">
            <span
              class="bg-panel2 text-accent-text font-display grid size-[46px] shrink-0 place-items-center rounded-full text-[14px] font-bold"
              aria-hidden="true"
            >
              {{ provider.info.initials }}
            </span>
            <h3 class="text-block-title font-sans font-extrabold">{{ provider.info.name }}</h3>
          </div>
          <p class="text-muted text-note">{{ provider.info.description }}</p>
          <p
            v-if="attention.has(provider.info.id)"
            class="text-loss text-note font-bold"
            data-provider-attention
          >
            {{ attention.get(provider.info.id) }}
          </p>
          <button
            type="button"
            class="text-text outline-accent -mx-group gap-item px-group inline-flex min-h-11 items-center self-start text-[15px] font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="demo"
            :aria-label="provider.info.name"
            :aria-haspopup="provider.page ? undefined : 'dialog'"
            :data-provider-open="provider.info.id"
            @click="launch($event, provider)"
          >
            {{ provider.info.action }}
            <span aria-hidden="true">→</span>
          </button>
        </article>
      </li>
    </ul>
    <component
      :is="activePanel"
      v-if="activePanel"
      :key="activeId ?? undefined"
      v-model:open="panelOpen"
      @closed="onClosed"
    />
  </NeonSettingsBlock>
</template>
