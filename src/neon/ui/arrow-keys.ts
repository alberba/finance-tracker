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
