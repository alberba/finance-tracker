import { shallowRef } from 'vue'
import { NO_CONNECTION } from '../lib/client/access-errors'
export function useAuthenticationAction() {
  const busy = shallowRef(false)
  const error = shallowRef('')
  const message = shallowRef('')
  const reference = shallowRef('')
  async function run(action: () => Promise<void>) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    reference.value = ''
    message.value = ''
    try {
      await action()
    } catch (cause) {
      if (cause instanceof TypeError) {
        // `fetch` fails with it when there is no network, and so does a bug of ours: the console
        // keeps which one it was.
        console.error('[auth] La acción no terminó', cause)
        error.value = NO_CONNECTION
        return
      }
      error.value = cause instanceof Error ? cause.message : 'Inténtalo de nuevo.'
      if (
        cause instanceof Error &&
        typeof cause.cause === 'string' &&
        /^[a-f0-9]{32}$/.test(cause.cause)
      ) {
        reference.value = cause.cause
      }
    } finally {
      busy.value = false
    }
  }
  return { busy, error, message, reference, run }
}
