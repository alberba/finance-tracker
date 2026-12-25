<script setup lang="ts">
import { nextTick, ref, useTemplateRef } from 'vue'

import type { CategoryTagViewModel } from '../../../domain/settings/view-model'
import { keepUntouched } from '../../../lib/changed-fields'
import type { BudgetType } from '../../../scripts/types'
import { useSettingsStore } from '../../../stores/settings'
import NeonButton from '../../ui/NeonButton.vue'
import { blockedDeletion, type PendingDeletion } from './deletion'
import NeonDeleteButton from './NeonDeleteButton.vue'
import NeonSettingsField from './NeonSettingsField.vue'

// One list of categories in the order the
// selects show them. A row unfolds to rename it, change its emoji, move it or
// remove it, and stays unfolded while it moves; a new one goes at the end.
const props = defineProps<{
  title: string
  /** «de ingresos», for the names of controls. */
  noun: string
  kind: BudgetType
  tags: CategoryTagViewModel[]
}>()
const emit = defineEmits<{ ask: [deletion: PendingDeletion] }>()

const settingsStore = useSettingsStore()
const name = ref('')
const editing = ref<string | null>(null)
const emoji = ref('')
const newName = ref('')
/** The category as its row was unfolded: what still matches it was not changed by the person. */
let opened = { name: '', emoji: '' }

const ICON_BUTTON =
  'bg-panel2 text-muted outline-accent grid size-9 pointer-coarse:size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40 pointer-fine:hover:text-text motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.96]'

type Field = InstanceType<typeof NeonSettingsField>
const newField = useTemplateRef<Field>('newField')
// Only the unfolded row has it, so the list holds one at most.
const renameField = useTemplateRef<Field[]>('renameField')

const adding = ref(false)

async function add(): Promise<void> {
  if (adding.value || !newField.value?.validate()) return
  adding.value = true
  const added = await settingsStore
    .addCategory(props.kind, name.value)
    .finally(() => (adding.value = false))
  if (added) name.value = ''
}

function edit(tag: CategoryTagViewModel): void {
  editing.value = editing.value === tag.id ? null : tag.id
  opened = { name: tag.name, emoji: tag.emoji }
  emoji.value = opened.emoji
  newName.value = opened.name
}

async function move(tag: CategoryTagViewModel, direction: 'up' | 'down', event: MouseEvent) {
  const button = event.currentTarget as HTMLButtonElement
  void settingsStore.reorderCategory(props.kind, tag.id, direction)
  await nextTick()
  // The row that goes up is put back in the page, which drops the focus. At the end of the
  // list this button is off: the focus goes to the other one.
  const other = direction === 'up' ? button.nextElementSibling : button.previousElementSibling
  ;(button.disabled ? (other as HTMLButtonElement) : button).focus()
}

const saving = ref(false)

async function save(tag: CategoryTagViewModel): Promise<void> {
  if (saving.value || !renameField.value?.[0]?.validate()) return
  saving.value = true
  if (await saveNameAndEmoji(tag).finally(() => (saving.value = false))) editing.value = null
}

async function saveNameAndEmoji(tag: CategoryTagViewModel): Promise<boolean> {
  const typed = { name: newName.value, emoji: emoji.value.trim() }
  const current = { name: tag.name, emoji: tag.emoji }
  const { name: edited, emoji: icon } = keepUntouched(typed, opened, current)
  if (!(await settingsStore.renameCategory(tag.id, edited))) return false
  if (icon === current.emoji) return true
  // An emptied emoji is not saved: the row closes with the one it had.
  return (await settingsStore.setCategoryEmoji(tag.id, icon)) || !icon
}

async function resetEmoji(tag: CategoryTagViewModel): Promise<void> {
  if (!(await settingsStore.resetCategoryEmoji(tag.id))) return
  editing.value = null
}

function askDelete(tag: CategoryTagViewModel): void {
  const block = settingsStore.categoryBlock(tag.id)
  if (block) {
    emit('ask', blockedDeletion(tag.name, block))
    return
  }
  emit('ask', {
    title: `¿Eliminar ${tag.name}?`,
    confirmLabel: 'Eliminar categoría',
    message: 'No se puede deshacer.',
    run: () => settingsStore.removeCategory(tag.id),
  })
}
</script>

<template>
  <div class="gap-bond grid min-w-0 content-start" :data-category-list="`${kind}Categories`">
    <h3
      class="text-muted text-label tracking-label mbe-item gap-sibling flex items-baseline font-sans font-extrabold uppercase"
    >
      {{ title }}
      <span class="text-meta font-bold tracking-normal normal-case">{{ tags.length }}</span>
    </h3>
    <ol :aria-label="`Categorías ${noun}`" class="grid">
      <li
        v-for="(tag, index) in tags"
        :key="tag.id"
        class="border-line min-w-0 border-t"
        :data-category="tag.name"
      >
        <button
          type="button"
          class="outline-accent rounded-field gap-sibling py-item pointer-fine:hover:bg-panel2 flex min-h-16 w-full min-w-0 items-center text-start focus-visible:outline-2 focus-visible:-outline-offset-2"
          :aria-expanded="editing === tag.id"
          @click="edit(tag)"
        >
          <span
            class="bg-panel2 grid size-10 shrink-0 place-items-center rounded-full text-[18px]"
            aria-hidden="true"
          >
            {{ tag.emoji }}
          </span>
          <span class="min-w-0 flex-1 truncate text-[16px] font-bold">{{ tag.name }}</span>
          <svg
            class="text-muted size-[18px] shrink-0 motion-safe:transition-transform motion-safe:duration-160"
            :class="editing === tag.id ? 'rotate-180' : ''"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
        <div v-if="editing === tag.id" class="gap-item pbs-bond pbe-sibling grid">
          <div class="gap-item grid grid-cols-[minmax(0,1fr)_64px]">
            <NeonSettingsField
              ref="renameField"
              v-model="newName"
              :check="(value) => settingsStore.categoryNameProblem(kind, value, tag.id)"
              :label="`Nombre de ${tag.name}`"
              @keydown.enter="save(tag)"
            />
            <NeonSettingsField
              v-model="emoji"
              :label="`Emoji de ${tag.name}`"
              @keydown.enter="save(tag)"
            />
          </div>
          <div class="gap-bond flex flex-wrap items-center">
            <button
              type="button"
              :class="ICON_BUTTON"
              :aria-label="`Subir ${tag.name}`"
              :disabled="index === 0"
              @click="move(tag, 'up', $event)"
            >
              <svg
                class="size-[18px]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M12 19V5M6 11l6-6 6 6" />
              </svg>
            </button>
            <button
              type="button"
              :class="ICON_BUTTON"
              :aria-label="`Bajar ${tag.name}`"
              :disabled="index === tags.length - 1"
              @click="move(tag, 'down', $event)"
            >
              <svg
                class="size-[18px]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M12 5v14M6 13l6 6 6-6" />
              </svg>
            </button>
            <NeonDeleteButton :label="`Eliminar categoría ${tag.name}`" @click="askDelete(tag)" />
            <NeonButton v-if="tag.isCustomEmoji" @click="resetEmoji(tag)">
              Restablecer icono
            </NeonButton>
            <NeonButton class="ms-auto" @click="save(tag)">Guardar</NeonButton>
          </div>
        </div>
      </li>
    </ol>
    <div
      class="border-line gap-item pbs-sibling grid grid-cols-[minmax(0,1fr)_auto] items-start border-t"
    >
      <NeonSettingsField
        ref="newField"
        v-model="name"
        :check="(value) => settingsStore.categoryNameProblem(kind, value)"
        :label="`Nueva categoría ${noun}`"
        placeholder="Nueva categoría"
        @keydown.enter="add"
      />
      <NeonButton @click="add">Añadir</NeonButton>
    </div>
  </div>
</template>
