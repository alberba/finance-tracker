/**
 * Runs `callback` once the page has something to show (`data-finance-ready`).
 * An idle browser is no sign of that: while the startup waits for the network
 * it is idle too, and whatever starts then competes with the first render.
 */
export function whenShown(callback: () => void): void {
  const root = document.documentElement
  if (root.dataset.financeReady === 'true') {
    callback()
    return
  }
  const observer = new MutationObserver(() => {
    if (root.dataset.financeReady !== 'true') return
    observer.disconnect()
    callback()
  })
  observer.observe(root, { attributes: true, attributeFilter: ['data-finance-ready'] })
}
