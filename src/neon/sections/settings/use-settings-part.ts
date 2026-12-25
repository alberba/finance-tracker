import { computed, nextTick, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

import { recoverFocus } from '../../../lib/client/focus'
import { getSectionFromPath } from '../../../scripts/app/dashboard-section-routing'

const inSettings = (): boolean => getSectionFromPath(window.location.pathname) === 'settings'
const readHash = (): string => window.location.hash.slice(1)
const titleOf = (id: string): HTMLElement | null => document.getElementById(`cfg-${id}-title`)
const dialogOpen = (): boolean => document.querySelector('#settings dialog[open]') !== null

/**
 * The apartado the page shows: the one its URL names (`/configuracion#categorias`),
 * or the first. The links of the index, «Atrás» and «Adelante» move it, and the focus
 * goes to the new title.
 */
export function useSettingsPart<Id extends string>(
  parts: Readonly<Ref<readonly { readonly id: Id }[]>>,
) {
  const hash = ref(readHash())
  const part = computed(
    () => (parts.value.find(({ id }) => id === hash.value) ?? parts.value[0]).id,
  )

  /** Any other anchor, like the one of «Saltar al contenido», changes nothing. */
  const namesPart = (): boolean => !readHash() || parts.value.some(({ id }) => id === readHash())

  /** An open dialog belongs to the apartado on screen: the move waits for it to close. */
  async function follow(): Promise<void> {
    if (!inSettings() || !namesPart() || readHash() === hash.value || dialogOpen()) return
    // What is being written is saved as when leaving its field, and that may open a question.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    await new Promise((resolve) => setTimeout(resolve))
    if (!inSettings() || dialogOpen()) return
    hash.value = readHash()
    await nextTick()
    window.scrollTo({ top: 0, behavior: 'instant' })
    titleOf(part.value)?.focus({ preventScroll: true })
  }

  onMounted(() => {
    window.addEventListener('popstate', follow)
    // `close` does not bubble.
    window.addEventListener('close', follow, true)
    const title = titleOf(hash.value)
    if (title) recoverFocus(title)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('popstate', follow)
    window.removeEventListener('close', follow, true)
  })

  return part
}
