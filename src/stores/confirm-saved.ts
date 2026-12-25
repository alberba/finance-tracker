import { watch } from 'vue'

import { useToast } from '../composables/useToast'
import { hideToast } from '../scripts/toast'
import { useSyncStore } from './sync'

let stopRetracting = () => {}

/** The server may refuse the change while its toast still says it was saved: the refusal stands. */
function retractIfRefused(notice: string): void {
  stopRetracting()
  const syncStore = useSyncStore()
  stopRetracting = watch(
    () => syncStore.unsavedChanges,
    (refused) => refused.length > 0 && hideToast(notice),
    { flush: 'sync' },
  )
}

/** Refuses an edit of a row that is no longer here, and says why. */
export function refuseDeleted(): false {
  useToast().showToast('Ya no existe: se borró en otro dispositivo.')
  return false
}

/**
 * Waits for a change the State already shows to be in the local queue, and only then says it is
 * saved. If it could not be queued, the user is told and sees again what is saved.
 */
export async function confirmSaved(
  published: Promise<boolean>,
  message: { saved?: string; failed: string },
): Promise<boolean> {
  const saved = await published
  if (!saved) await useSyncStore().repaintSaved()
  const notice = saved ? message.saved : message.failed
  if (notice) useToast().showToast(notice)
  if (saved && notice) retractIfRefused(notice)
  return saved
}
