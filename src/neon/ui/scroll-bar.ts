// The thin bar drawn over a scroll area (DESIGN.md, «Barras de
// desplazamiento»). The browser keeps the scrolling; this only reads where it
// is and moves a thumb. Every bar on the page shares one animation frame, which
// stops as soon as nothing moves.

export type ScrollAxis = 'x' | 'y'

/** Where the thin bar replaces the browser's: a mouse or trackpad, without forced colours. */
export const THIN_BAR_QUERY = '(pointer: fine) and (forced-colors: none)'

/** Hides the browser's own bar, only where the thin one is drawn (`THIN_BAR_QUERY`). */
export const HIDE_NATIVE_BAR =
  'forced-colors:[scrollbar-width:auto] pointer-fine:not-forced-colors:[scrollbar-width:none] pointer-fine:not-forced-colors:[&::-webkit-scrollbar]:hidden'

const MIN_THUMB = 32
const MAX_THUMB_SHARE = 0.4
/** How long a bar stays after the last movement when the system hides them. */
const REST_DELAY = 800
const PAGE_SHARE = 0.9
const PAGE_DURATION = 260
const LENGTH_SPEED = 14

/** The thumb's length: the share in view, within a floor and 40 % of the track. */
export function thumbLength(track: number, view: number, content: number): number {
  const cap = Math.max(MIN_THUMB, track * MAX_THUMB_SHARE)
  return Math.min(track, cap, Math.max(MIN_THUMB, (view / content) * track))
}

export interface ScrollBarState {
  /** There is something to scroll. */
  overflows: boolean
  shown: boolean
  /** Held at the bottom of the window, over the content, instead of at its own end. */
  stuck: boolean
  /** The system hides its bars at rest, so this one does too, and is fainter. */
  overlay: boolean
}

export interface ScrollBarOptions {
  axis: ScrollAxis
  /** The element that scrolls; the page when it is left out. */
  scroller?: HTMLElement
  /** The hit zone along the edge, which holds the track. */
  zone: HTMLElement
  track: HTMLElement
  thumb: HTMLElement
  changed(state: ScrollBarState): void
  /** The thumb was drawn at a new place of a drag: where its middle is on the screen. */
  dragged?(middle: number): void
}

export interface ScrollBar {
  /** Measures again: the content changed. */
  refresh(): void
  hover(over: boolean): void
  /** Starts dragging the thumb from this point of the screen. */
  grab(point: number): void
  drag(point: number): void
  release(): void
  /** Moves by almost one view towards this point of the screen. */
  page(point: number): void
  /** Passes on a wheel that turned over the zone, which is outside the scroller. */
  wheel(event: WheelEvent): void
  destroy(): void
}

interface Participant {
  read(): void
  /** Draws what `read` saw; true while it needs another frame. */
  write(now: number, elapsed: number): boolean
}

const participants = new Set<Participant>()
let frame = 0
let lastFrame = 0
let classicBars = false

function tick(now: number): void {
  const elapsed = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 1 / 60
  lastFrame = now
  for (const participant of participants) participant.read()
  let moving = false
  for (const participant of participants) moving = participant.write(now, elapsed) || moving
  frame = moving ? requestAnimationFrame(tick) : 0
  if (!frame) lastFrame = 0
}

function wake(): void {
  frame ||= requestAnimationFrame(tick)
}

/**
 * Whether the browser draws bars that take room (the system's «Always») or
 * overlays them. The web cannot read the setting, so a box is measured, inside
 * a shadow root where the app's own scroll bar styles do not reach.
 */
function measureSystemBars(): void {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none'
  const probe = document.createElement('div')
  probe.style.cssText = 'width:100px;height:100px;overflow:scroll;scrollbar-width:auto'
  host.attachShadow({ mode: 'open' }).append(probe)
  document.body.append(host)
  classicBars = probe.offsetWidth > probe.clientWidth
  host.remove()
  wake()
}

function join(participant: Participant): void {
  if (!participants.size) {
    // Captured at the document, so one listener hears every scroll area.
    document.addEventListener('scroll', wake, { capture: true, passive: true })
    window.addEventListener('resize', measureSystemBars)
    window.addEventListener('focus', measureSystemBars)
    measureSystemBars()
  }
  participants.add(participant)
  wake()
}

function leave(participant: Participant): void {
  participants.delete(participant)
  if (participants.size) return
  document.removeEventListener('scroll', wake, { capture: true })
  window.removeEventListener('resize', measureSystemBars)
  window.removeEventListener('focus', measureSystemBars)
  cancelAnimationFrame(frame)
  frame = 0
  lastFrame = 0
}

/**
 * The group beside this height of the screen, in a list whose groups carry
 * their name in `data-scroll-group`: the last one that starts above it.
 */
export function groupAt(middle: number): string {
  let name = ''
  for (const group of document.querySelectorAll<HTMLElement>('[data-scroll-group]')) {
    if (group.getBoundingClientRect().top > middle) break
    name = group.dataset.scrollGroup ?? ''
  }
  return name
}

const easeOut = (progress: number) => 1 - (1 - progress) ** 3

export function createScrollBar(options: ScrollBarOptions): ScrollBar {
  const { axis, zone, track, thumb } = options
  const scroller = options.scroller ?? document.documentElement
  const horizontal = axis === 'x'
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

  let view = 0
  let content = 0
  let position = 0
  let trackSize = 0
  let stuck = false
  let length = 0
  let drawnPosition: number | undefined
  let hovered = false
  let dragFrom: { point: number; position: number } | undefined
  let paging: { from: number; to: number; start: number; last: number } | undefined
  let restAt = 0
  let restTimer = 0
  let state: ScrollBarState = { overflows: false, shown: false, stuck: false, overlay: false }

  const range = () => Math.max(0, content - view)

  function scrollTo(value: number): void {
    scroller.scrollTo({ [horizontal ? 'left' : 'top']: value, behavior: 'instant' })
  }

  function keepShown(): void {
    restAt = performance.now() + REST_DELAY
    clearTimeout(restTimer)
    restTimer = window.setTimeout(wake, REST_DELAY + 20)
    wake()
  }

  function advancePaging(now: number): void {
    if (!paging) return
    // Something else moved it (the wheel, a key): that wins.
    if (Math.abs(position - paging.last) > 2) {
      paging = undefined
      return
    }
    const progress = Math.min(1, Math.max(0, (now - paging.start) / PAGE_DURATION))
    scrollTo(paging.from + (paging.to - paging.from) * easeOut(progress))
    paging.last = horizontal ? scroller.scrollLeft : scroller.scrollTop
    if (progress === 1) paging = undefined
  }

  const participant: Participant = {
    read() {
      view = horizontal ? scroller.clientWidth : scroller.clientHeight
      content = horizontal ? scroller.scrollWidth : scroller.scrollHeight
      position = horizontal ? scroller.scrollLeft : scroller.scrollTop
      trackSize = horizontal ? track.clientWidth : track.clientHeight
      stuck =
        horizontal &&
        scroller.getBoundingClientRect().bottom - zone.getBoundingClientRect().bottom > 3
    },
    write(now, elapsed) {
      const overflows = range() > 1
      if (drawnPosition !== undefined && Math.abs(drawnPosition - position) >= 1) keepShown()
      drawnPosition = position

      let easing = false
      if (overflows && trackSize) {
        const target = thumbLength(trackSize, view, content)
        easing = length > 0 && !reducedMotion.matches && Math.abs(target - length) > 0.5
        length = easing
          ? length + (target - length) * (1 - Math.exp(-LENGTH_SPEED * elapsed))
          : target
        const offset = Math.min(1, Math.max(0, position / range())) * (trackSize - length)
        thumb.style[horizontal ? 'width' : 'height'] = `${length}px`
        thumb.style.transform = horizontal ? `translateX(${offset}px)` : `translateY(${offset}px)`
      }

      const shown = overflows && (classicBars || hovered || !!dragFrom || now < restAt)
      const overlay = !classicBars
      if (
        overflows !== state.overflows ||
        shown !== state.shown ||
        stuck !== state.stuck ||
        overlay !== state.overlay
      ) {
        state = { overflows, shown, stuck, overlay }
        options.changed(state)
      }
      if (dragFrom && options.dragged) {
        const box = thumb.getBoundingClientRect()
        options.dragged(horizontal ? box.left + box.width / 2 : box.top + box.height / 2)
      }
      advancePaging(now)
      return easing || !!paging
    },
  }

  const sizes = new ResizeObserver(wake)
  function observeSizes(): void {
    sizes.disconnect()
    sizes.observe(scroller)
    sizes.observe(track)
    for (const child of scroller.children) sizes.observe(child)
  }
  observeSizes()
  join(participant)

  return {
    refresh() {
      observeSizes()
      wake()
    },
    hover(over) {
      hovered = over
      keepShown()
    },
    grab(point) {
      paging = undefined
      dragFrom = { point, position: horizontal ? scroller.scrollLeft : scroller.scrollTop }
      wake()
    },
    drag(point) {
      if (!dragFrom || trackSize <= length) return
      scrollTo(dragFrom.position + ((point - dragFrom.point) * range()) / (trackSize - length))
    },
    release() {
      if (!dragFrom) return
      dragFrom = undefined
      keepShown()
    },
    page(point) {
      const box = thumb.getBoundingClientRect()
      const forward = point > (horizontal ? box.left : box.top)
      const from = horizontal ? scroller.scrollLeft : scroller.scrollTop
      const to = Math.min(range(), Math.max(0, from + (forward ? 1 : -1) * view * PAGE_SHARE))
      if (reducedMotion.matches) scrollTo(to)
      else paging = { from, to, start: performance.now(), last: from }
      wake()
    },
    wheel(event) {
      // The page's bar sits inside the page: the browser already scrolls it.
      if (!options.scroller) return
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
      const delta = (horizontal ? event.deltaX : event.deltaY) * unit
      const before = horizontal ? scroller.scrollLeft : scroller.scrollTop
      if (!delta) return
      scrollTo(before + delta)
      if ((horizontal ? scroller.scrollLeft : scroller.scrollTop) !== before) event.preventDefault()
    },
    destroy() {
      clearTimeout(restTimer)
      sizes.disconnect()
      leave(participant)
    },
  }
}
