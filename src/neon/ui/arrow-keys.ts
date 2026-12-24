/** Where a key takes the focus in a menu (wrapping around), or null if it is not one of its keys. */
export function menuOption(event: KeyboardEvent, options: HTMLElement[]): HTMLElement | null {
  const current = options.indexOf(event.target as HTMLElement)
  const moves: Record<string, number> = {
    ArrowDown: (current + 1) % options.length,
    ArrowUp: (current - 1 + options.length) % options.length,
    Home: 0,
    End: options.length - 1,
  }
  return options[moves[event.key]] ?? null
}

/**
 * The point a key takes a slider over `last + 1` points to, or null if it is not
 * one of its keys: left/down step back, right/up forward, the page keys jump three.
 */
export function sliderStep(event: KeyboardEvent, current: number, last: number): number | null {
  const moves: Record<string, number> = {
    ArrowLeft: current - 1,
    ArrowDown: current - 1,
    ArrowRight: current + 1,
    ArrowUp: current + 1,
    PageDown: current - 3,
    PageUp: current + 3,
    Home: 0,
    End: last,
  }
  return event.key in moves ? Math.min(Math.max(moves[event.key], 0), last) : null
}
