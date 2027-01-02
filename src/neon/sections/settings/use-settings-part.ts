import { computed, nextTick, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

import { recoverFocus } from '../../../lib/client/focus'
import { getSectionFromPath } from '../../../scripts/app/dashboard-section-routing'

const inSettings = (): boolean => getSectionFromPath(window.location.pathname) === 'settings'
const readHash = (): string => window.location.hash.slice(1)
/** Marks in the history state what was opened from its parent, which is the entry under it. */
const FROM_PARENT = 'neon-settings-parent'
const titleOf = (id: string): HTMLElement | null => document.getElementById(`cfg-${id}-title`)
const dialogOpen = (): boolean => document.querySelector('#settings dialog[open]') !== null

/**
 * The apartado the URL names (`/configuracion#categorias`): `named`, null without one, is
 * the mobile frame's, where that is the index; `part`, the desktop's, falls back to the first.
 * The links of the index, «Atrás» and «Adelante» move it, and the focus goes to the new title.
 */
export function useSettingsPart<Id extends string>(
  parts: Readonly<Ref<readonly { readonly id: Id }[]>>,
) {
  const hash = ref(readHash())
  const named = computed(() => parts.value.find(({ id }) => id === hash.value)?.id ?? null)
  const part = computed(() => named.value ?? parts.value[0].id)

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

  /** Opens an apartado from the mobile index, or a page from its apartado, as an entry of its own. */
  async function open(id: Id): Promise<void> {
    window.history.pushState({ [FROM_PARENT]: true }, '', `#${id}`)
    hash.value = id
    await nextTick()
    // The mobile frame takes the focus to its own title.
    const title = titleOf(id)
    if (!title) return
    window.scrollTo({ top: 0, behavior: 'instant' })
    title.focus({ preventScroll: true })
  }

  /**
   * Back to what it was opened from, the mobile index or the apartado `to`: the entry under this
   * one or, if a link led here, in its place.
   */
  function close(to: Id | '' = ''): void {
    // At once: a second tap before the browser goes back would leave Configuración.
    hash.value = to
    if (window.history.state?.[FROM_PARENT]) return window.history.back()
    window.history.replaceState(null, '', window.location.pathname + (to && `#${to}`))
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

  return { part, named, open, close }
}
