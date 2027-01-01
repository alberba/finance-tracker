<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useTemplateRef } from 'vue'

import { useToast } from '../../../composables/useToast'
import type { StockEventsAssetRow } from '../../../domain/stockevents/asset-rows'
import { useStockEventsStore, type StockEventsAssetConfig } from '../../../stores/stockevents'
import NeonFieldError from '../../ui/NeonFieldError.vue'
import { useFieldError } from '../../ui/field-error'
import { lostList, MONO_FIELD } from './stock-events'
import { PRESS } from './table-styles'

// Where an asset is sent: its list and its ticker, in a popover on the desktop
// and in a sheet on the phone. Each change is saved as it is made. Stock Events
// has to know the ticker: one it refuses stays written here, with why, and the
// asset keeps what it had. Escape drops what is being written; closing any
// other way saves it.
const props = defineProps<{
  asset: StockEventsAssetRow
  /** Its popover or sheet is open: a sheet on its way out no longer shows an error. */
  open: boolean
}>()

const store = useStockEventsStore()
const { showToast } = useToast()
const root = useTemplateRef<HTMLElement>('root')

const list = ref(props.asset.watchlistId)
const ticker = ref(props.asset.ticker)
const fieldError = useFieldError({ ticker, list })
const checking = ref(false)
/** What Stock Events has just said it knows. Nothing of it is kept. */
const known = shallowRef('')
const typed = computed(() => ticker.value.trim().toUpperCase())

const choices = computed(() => [
  ...(store.watchlistsLoaded || props.asset.watchlistId === null
    ? store.watchlists
    : [{ id: props.asset.watchlistId, name: 'Se envía' }]),
  { id: null, name: 'No se envía' },
])
const note = computed(() => {
  if (!store.watchlistsLoaded) {
    return store.connectionError ? 'No se han podido cargar tus listas.' : 'Cargando tus listas…'
  }
  if (!store.watchlists.length) return 'Crea antes una lista en Stock Events.'
  return lostList(list.value, { loaded: true, nameOf: store.watchlistName })
    ? 'La lista que tenía ya no está en Stock Events.'
    : ''
})

let saving = false
let again = false
let closed = false
let refused = ''

/** What is on screen; an asset that is not sent keeps the ticker it has. */
const draft = (saved: StockEventsAssetConfig): StockEventsAssetConfig => ({
  watchlistId: list.value,
  ticker: list.value === null ? saved.ticker : typed.value,
})

/** One at a time: what changes while one is being saved goes next. */
async function save(): Promise<void> {
  if (saving) {
    again = true
    return
  }
  const saved = store.assetConfig(props.asset.id)
  if (!saved) return
  const next = draft(saved)
  const sent = JSON.stringify(next)
  if (sent === JSON.stringify(saved) || (closed && (sent === refused || !next.ticker))) return

  saving = true
  checking.value = next.watchlistId !== null
  const outcome = await store.saveAssetConfig({ instrumentId: props.asset.id, ...next })
  saving = false
  checking.value = false
  refused = outcome.ok ? '' : sent
  const changed = again && JSON.stringify(draft(saved)) !== sent
  again = false
  if (changed) return save()
  if (outcome.ok) {
    const stored = store.assetConfig(props.asset.id)?.ticker ?? typed.value
    // Something may be half written since.
    if (next.watchlistId !== null && typed.value === next.ticker) {
      ticker.value = stored
      known.value = stored
    }
  } else if (!outcome.message) {
    list.value = store.assetConfig(props.asset.id)?.watchlistId ?? null
  } else if (closed || !props.open) {
    showToast(outcome.message)
  } else {
    fieldError.mark('ticker', outcome.message)
  }
}

function choose(id: string | null): void {
  list.value = id
  if (id === null) fieldError.clear()
  void save()
}

function useProposal(): void {
  ticker.value = props.asset.proposal
  root.value?.querySelector('input')?.focus()
  void save()
}

function discard(): void {
  ticker.value = store.assetConfig(props.asset.id)?.ticker ?? props.asset.ticker
}

// A press outside takes the field away before it says it changed.
onBeforeUnmount(() => {
  closed = true
  void save()
})

function focusChosen(): void {
  const chosen =
    root.value?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
    root.value?.querySelector<HTMLElement>('[aria-pressed]')
  chosen?.focus({ preventScroll: true })
}

defineExpose({ focusChosen })
</script>

<template>
  <form
    ref="root"
    class="gap-group grid min-w-0"
    autocomplete="off"
    data-keeps-typed
    @submit.prevent="save"
    @keydown.esc="discard"
  >
    <div class="gap-item grid">
      <p :id="`lista-${asset.id}`" class="text-muted text-meta font-bold">Lista de Stock Events</p>
      <div role="group" :aria-labelledby="`lista-${asset.id}`" class="grid">
        <button
          v-for="choice in choices"
          :key="choice.id ?? ''"
          type="button"
          class="rounded-field gap-sibling px-sibling text-row before:bg-accent flex min-h-[46px] min-w-0 items-center text-start font-bold before:size-2 before:shrink-0 before:rounded-full"
          :class="[
            PRESS,
            choice.id === list
              ? 'bg-panel2 text-text'
              : 'text-soft pointer-fine:hover:bg-panel2 before:invisible',
          ]"
          :aria-pressed="choice.id === list"
          @click="choose(choice.id)"
        >
          <span class="min-w-0 wrap-anywhere">{{ choice.name }}</span>
        </button>
      </div>
      <p v-if="note" class="text-muted text-note">{{ note }}</p>
    </div>

    <div v-if="list !== null" class="gap-item grid">
      <label class="text-muted text-meta gap-item grid font-bold">
        Ticker en Stock Events
        <input
          v-model="ticker"
          type="text"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
          enterkeyhint="done"
          v-bind="fieldError.attrs('ticker')"
          :class="[MONO_FIELD, 'uppercase']"
          @change="save"
        />
      </label>
      <NeonFieldError v-bind="fieldError.shown('ticker')" />
      <button
        v-if="fieldError.error.value && asset.proposal !== typed"
        type="button"
        class="text-accent-text text-note min-h-11 justify-self-start rounded-xs font-extrabold underline underline-offset-4"
        :class="PRESS"
        @click="useProposal"
      >
        Usar {{ asset.proposal }}
      </button>
      <p
        role="status"
        class="text-soft text-note gap-item flex items-center"
        :class="!fieldError.error.value && 'min-h-6'"
      >
        <template v-if="checking">Comprobando…</template>
        <template v-else-if="known && known === typed">
          <svg
            class="size-4 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12.5 9.5 17 19 7.5" />
          </svg>
          Stock Events lo reconoce
        </template>
      </p>
    </div>
  </form>
</template>
