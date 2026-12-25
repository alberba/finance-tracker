/** Takes the focus to `target` or, without one, to the page's title. It never scrolls. */
export function moveFocus(target?: HTMLElement | null): void {
  const next = target ?? document.querySelector<HTMLElement>('#app-main h1:not(dialog *)')
  next?.focus({ preventScroll: true })
}

/**
 * When the control that had the focus leaves the page, the browser drops the
 * focus on `<body>` and the keyboard starts again from the top: this moves it on.
 * A focus that is somewhere else stays there. Returns whether it had to move it.
 */
export function recoverFocus(target?: HTMLElement | null): boolean {
  const active = document.activeElement
  const lost = !active || active === document.body
  if (lost) moveFocus(target)
  return lost
}
