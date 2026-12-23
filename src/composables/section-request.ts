import { shallowRef } from 'vue'

/**
 * Something a view asks of the section it is about to open: set before
 * navigating, taken once by that section when it is on screen. Created at
 * module level, so both share it whatever Vue app each is mounted in.
 */
export function createSectionRequest<T>() {
  const requested = shallowRef<T | null>(null)
  return {
    requested,
    request(value: T): void {
      requested.value = value
    },
    /** Hands over what was asked for once, and clears it. */
    take(): T | null {
      const value = requested.value
      requested.value = null
      return value
    },
  }
}
