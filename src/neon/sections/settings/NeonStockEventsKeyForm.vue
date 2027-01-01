<script setup lang="ts">
import { nextTick, onMounted, ref, useTemplateRef } from 'vue'

import { useStockEventsStore } from '../../../stores/stockevents'
import NeonButton from '../../ui/NeonButton.vue'
import NeonFieldError from '../../ui/NeonFieldError.vue'
import { useFieldError } from '../../ui/field-error'
import { MONO_FIELD } from './stock-events'

// The field of the Stock Events key: for the first one and, with «Cancelar»,
// for the one that takes its place. An empty one is refused, never a removal.
const props = defineProps<{ label: string; action: string; replaces?: boolean }>()
const emit = defineEmits<{ saved: []; cancel: [] }>()

const store = useStockEventsStore()
const key = ref('')
const field = useTemplateRef<HTMLInputElement>('field')
const fieldError = useFieldError({ key })

onMounted(() => {
  if (props.replaces) void nextTick(() => field.value?.focus())
})

async function save(): Promise<void> {
  const outcome = await store.saveApiKey(key.value)
  if (outcome.ok) {
    key.value = ''
    emit('saved')
  } else if (outcome.message) {
    fieldError.refuse('key', outcome.message)
  }
}
</script>

<template>
  <form class="gap-item grid" autocomplete="off" @submit.prevent="save">
    <div class="gap-sibling flex flex-wrap items-end">
      <label class="text-muted text-meta gap-item grid min-w-0 flex-[1_1_240px] font-bold">
        <span :class="!replaces && 'sr-only'">{{ label }}</span>
        <input
          ref="field"
          v-model="key"
          type="password"
          autocomplete="off"
          spellcheck="false"
          placeholder="se_live_…"
          v-bind="fieldError.attrs('key')"
          :class="MONO_FIELD"
        />
      </label>
      <span class="flex items-center">
        <NeonButton variant="primary" type="submit" :disabled="store.isSavingCredential">
          {{ store.isSavingCredential ? 'Guardando…' : action }}
        </NeonButton>
        <NeonButton v-if="replaces" @click="emit('cancel')">Cancelar</NeonButton>
      </span>
    </div>
    <NeonFieldError v-bind="fieldError.shown('key')" />
  </form>
</template>
