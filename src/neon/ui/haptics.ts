/** A short tick under the finger, where the device and the browser allow it. */
export function hapticTick(): void {
  if (typeof navigator !== 'undefined') navigator.vibrate?.(8)
}
