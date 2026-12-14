/**
 * How many leading rows of a list fit in `room` pixels: `bottoms` are the
 * bottom edge of each row measured from the list's top. A row that is cut off
 * is not shown, and neither is anything after it, so the list never has a gap.
 * Half a pixel of slack absorbs the rounding of the browser's layout.
 */
export function fitCount(bottoms: readonly number[], room: number): number {
  const index = bottoms.findIndex((edge) => edge > room + 0.5)
  return index === -1 ? bottoms.length : index
}

/** One list that fits its rows: `NeonFitList` registers it while mounted. */
export interface FitTarget {
  readonly list: HTMLElement
  /** Receives the number of rows in view after each fit. */
  fitted(count: number): void
}

const pending = new Set<FitTarget>()
let flushQueued = false
// One observer for every list and its rows: a resize reaches the lists in a
// single callback, so they are all refitted with one layout instead of one
// forced layout per list (the home has five, measured several times each).
let sharedObserver: ResizeObserver | undefined
const observedBy = new WeakMap<Element, FitTarget>()
const observedOf = new Map<FitTarget, Set<Element>>()

/**
 * Fits every pending list at once: shows all their rows, measures them all
 * with a single layout and then hides the overflow. The whole pass runs in one
 * task (a microtask, or the observer's callback), so the browser never paints
 * the in-between.
 */
function flush(): void {
  flushQueued = false
  const targets = [...pending].filter((target) => target.list.isConnected)
  pending.clear()
  const measured = targets.map((target) => {
    const rows = Array.from(target.list.children) as HTMLElement[]
    for (const row of rows) row.hidden = false
    return { target, rows }
  })
  const counts = measured.map(({ target, rows }) =>
    fitCount(
      rows.map((row) => row.offsetTop + row.offsetHeight),
      target.list.clientHeight,
    ),
  )
  measured.forEach(({ target, rows }, index) => {
    const count = counts[index]
    rows.forEach((row, rowIndex) => (row.hidden = rowIndex >= count))
    // A row that opens or folds (row-motion.ts) changes height over several
    // frames: the list refits as it goes, so a row pushed out hides in time.
    for (const row of rows) observe(target, row)
    target.fitted(count)
  })
}

/** Asks for a fit of `target` in the next batch, before the next paint. */
export function scheduleFit(target: FitTarget): void {
  pending.add(target)
  if (flushQueued) return
  flushQueued = true
  queueMicrotask(flush)
}

function observe(target: FitTarget, element: Element): void {
  if (!sharedObserver) return
  let elements = observedOf.get(target)
  if (!elements) {
    elements = new Set()
    observedOf.set(target, elements)
  }
  if (elements.has(element)) return
  elements.add(element)
  observedBy.set(element, target)
  sharedObserver.observe(element)
}

/** Refits `target` whenever the list or one of its rows changes size. */
export function observeFitTarget(target: FitTarget): void {
  if (typeof ResizeObserver === 'undefined') return
  sharedObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      const owner = observedBy.get(entry.target)
      if (owner && observedOf.has(owner)) pending.add(owner)
    }
    flush()
  })
  observe(target, target.list)
}

export function unobserveFitTarget(target: FitTarget): void {
  pending.delete(target)
  for (const element of observedOf.get(target) ?? []) {
    sharedObserver?.unobserve(element)
    observedBy.delete(element)
  }
  observedOf.delete(target)
}
