/**
 * While something the person already sees as done is not stored on this device, closing or
 * reloading the page would lose it: the browser asks first. Returns how to stop asking. Nothing
 * listens the rest of the time, because a page that does may be left out of the back/forward cache.
 */
export function warnBeforeLeaving(): () => void {
  if (typeof window === 'undefined') return () => {}
  const ask = (event: BeforeUnloadEvent) => event.preventDefault()
  window.addEventListener('beforeunload', ask)
  return () => window.removeEventListener('beforeunload', ask)
}
