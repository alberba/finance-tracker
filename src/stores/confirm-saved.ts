import { useToast } from '../composables/useToast'
import { useSyncStore } from './sync'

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
  return saved
}
