import { defineStore } from 'pinia'
import { onBeforeUnmount, ref } from 'vue'

import { changedFields, keepUntouched } from '../../../lib/changed-fields'

type JsonRecord = Record<string, unknown>

/** What was typed in Configuración and not saved when it left the screen. Nothing here is persisted. */
const useFormDrafts = defineStore('neon-settings-drafts', () => ({
  drafts: new Map<string, { opened: object; typed: object }>(),
}))

/**
 * Keeps what is typed in a form that leaves the screen while still open (`read` gives it, or null
 * once closed), until a form with the same key opens again. Closing the form drops it.
 */
export function useFormDraft<Form extends object>(read: () => Form | null) {
  const { drafts } = useFormDrafts()
  /** Whether the open form came back with something typed. */
  const recovered = ref(false)
  let current: { key: string; opened: Form } | null = null

  /** What the form opens with: `saved`, under what had been left typed. */
  function open(key: string, saved: Form): Form {
    current = { key, opened: saved }
    const left = drafts.get(key) as { opened: Form; typed: Form } | undefined
    drafts.delete(key)
    recovered.value = left !== undefined
    return left ? keepUntouched(left.typed, left.opened, saved) : saved
  }

  onBeforeUnmount(() => {
    const typed = read()
    if (!typed || !current) return
    const { key, opened } = current
    const { patch } = changedFields(typed as JsonRecord, opened as JsonRecord)
    if (Object.keys(patch).length) drafts.set(key, { opened, typed: { ...typed } })
  })

  return { open, recovered, has: (key: string) => drafts.has(key) }
}
