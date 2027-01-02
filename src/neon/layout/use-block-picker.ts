import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'

import { isReportBlock, type ReportBlock } from '../../domain/reports/report-blocks'

/** A box in the page's own px: the frame's zoom is already taken out of it. */
export interface PageBox {
  left: number
  top: number
  width: number
  height: number
}

function zoomOf(element: Element): number {
  return Number(getComputedStyle(element).getPropertyValue('--ui-zoom')) || 1
}

function measure(element: Element): PageBox {
  const zoom = zoomOf(element)
  const { left, top, width, height } = element.getBoundingClientRect()
  return { left: left / zoom, top: top / zoom, width: width / zoom, height: height / zoom }
}

const EDGE = 16

/** Beside the block where there is room, else over its end; always whole in the window. */
export function placeBeside(card: Element, block: PageBox | null): { left: number; top: number } {
  const zoom = zoomOf(card)
  const windowWidth = window.innerWidth / zoom
  const windowHeight = window.innerHeight / zoom
  const { width, height } = measure(card)
  if (!block) return { left: (windowWidth - width) / 2, top: (windowHeight - height) / 2 }
  const end = block.left + block.width
  const after = end + EDGE
  const before = block.left - EDGE - width
  const left =
    after + width <= windowWidth - EDGE ? after : before >= EDGE ? before : end - width - EDGE
  return {
    left: Math.max(EDGE, left),
    top: Math.max(EDGE, Math.min(block.top, windowHeight - height - EDGE)),
  }
}

/**
 * Pointing at the block a report is about. The pointer, or the keyboard focus,
 * marks the block under it; pressing chooses it instead of using the page, and
 * pressing the page between two blocks chooses the whole screen. What is outside
 * the page (the menu) keeps working, to go and point at another section.
 */
export function useBlockPicker(onChoose: () => void, onCancel: () => void) {
  const block = ref<ReportBlock | null>(null)
  const box = shallowRef<PageBox | null>(null)
  let element: HTMLElement | null = null
  let picking = true

  function mark(next: HTMLElement | null): void {
    element = next
    const id = next?.dataset.reportBlock
    block.value = isReportBlock(id) ? id : null
    box.value = next && block.value ? measure(next) : null
  }

  function onPage(event: Event): event is Event & { target: Element } {
    return event.target instanceof Element && event.target.closest('#app-main') !== null
  }

  function ownControl(event: Event): boolean {
    return event.target instanceof Element && event.target.closest('[data-report-tool]') !== null
  }

  function onPoint(event: Event): void {
    if (!picking || ownControl(event)) return
    const next = onPage(event) ? event.target.closest<HTMLElement>('[data-report-block]') : null
    if (next !== element) mark(next)
  }

  /** The page must not act on the press that chooses: no menu, drag or focus. */
  function onPress(event: Event): void {
    if (!picking || ownControl(event) || !onPage(event)) return
    event.stopPropagation()
    if (event.type === 'mousedown') event.preventDefault()
  }

  function onClick(event: Event): void {
    if (!picking || ownControl(event) || !onPage(event)) return
    event.preventDefault()
    event.stopPropagation()
    mark(event.target.closest<HTMLElement>('[data-report-block]'))
    choose()
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!picking || event.key !== 'Escape') return
    event.preventDefault()
    onCancel()
  }

  function refresh(): void {
    if (element?.isConnected) mark(element)
  }

  function choose(): void {
    picking = false
    onChoose()
  }

  function chooseScreen(): void {
    mark(null)
    choose()
  }

  onMounted(() => {
    document.addEventListener('pointermove', onPoint, true)
    document.addEventListener('focusin', onPoint, true)
    document.addEventListener('pointerdown', onPress, true)
    document.addEventListener('mousedown', onPress, true)
    document.addEventListener('click', onClick, true)
    document.addEventListener('keydown', onKeydown, true)
    window.addEventListener('scroll', refresh, { capture: true, passive: true })
    window.addEventListener('resize', refresh)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('pointermove', onPoint, true)
    document.removeEventListener('focusin', onPoint, true)
    document.removeEventListener('pointerdown', onPress, true)
    document.removeEventListener('mousedown', onPress, true)
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('keydown', onKeydown, true)
    window.removeEventListener('scroll', refresh, true)
    window.removeEventListener('resize', refresh)
  })

  /** What was chosen on the page: the block, or the whole section. */
  function chosenElement(): HTMLElement | null {
    return block.value && element?.isConnected ? element : document.getElementById('app-main')
  }

  return { block, box, chooseScreen, chosenElement }
}
