import { readonly, shallowRef, type ShallowRef } from 'vue'

import { watchPageReturn } from '../lib/client/sync-connection'
import { todayISO } from '../scripts/utils'

const CHECK_INTERVAL_MS = 60_000

const today = shallowRef(new Date())
let watching = false

function refresh(): void {
  const now = new Date()
  if (todayISO(now) !== todayISO(today.value)) today.value = now
}

/**
 * Today, one for the whole page. It changes only with the day: on coming back to the app
 * and, with the page open at midnight, within a minute. Its time of day means nothing.
 */
export function useToday(): Readonly<ShallowRef<Date>> {
  refresh()
  if (!watching && typeof window !== 'undefined') {
    watching = true
    watchPageReturn(refresh)
    setInterval(refresh, CHECK_INTERVAL_MS)
  }
  return readonly(today)
}
