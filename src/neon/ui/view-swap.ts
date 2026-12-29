import { nextTick } from 'vue'

/** `sheet`: a panel between two views of itself. `next`: from one figure to the one after it. */
export type SwapKind = 'sheet' | 'next'

/**
 * Applies a change as one View Transition: what the page names
 * (`view-transition-name`) moves or crossfades to its new state, with the
 * snapshots' motion in neon.css. `kind` sits on the root (`data-view-swap`)
 * while it plays, for changes whose direction matters. Without the API or with
 * reduced motion the change is immediate. It settles with the new state on the page.
 */
export function swapView(update: () => void, kind?: SwapKind): Promise<void> {
  if (
    typeof document.startViewTransition !== 'function' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    update()
    return nextTick()
  }
  const root = document.documentElement
  if (kind) root.dataset.viewSwap = kind
  else delete root.dataset.viewSwap
  const transition = document.startViewTransition(async () => {
    update()
    await nextTick()
  })
  // Skipped (another one started, the tab is hidden): the change is made all the same.
  void transition.ready.catch(() => undefined)
  return transition.updateCallbackDone
}
