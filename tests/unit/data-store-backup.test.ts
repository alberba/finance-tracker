import { Effect } from 'effect'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/client/data-backup', () => ({
  fetchBackup: vi.fn(),
  restoreBackup: vi.fn(),
}))

const syncStore = { flush: vi.fn(), pendingCount: 0, recountPending: vi.fn(async () => 0) }
vi.mock('../../src/stores/sync', () => ({ useSyncStore: () => syncStore }))
vi.mock('../../src/scripts/demo-mode', () => ({ isDemoMode: vi.fn(() => false) }))

import { fetchBackup, restoreBackup } from '../../src/lib/client/data-backup'
import { isDemoMode } from '../../src/scripts/demo-mode'
import { useDataStore } from '../../src/stores/data'

/** The minimal DOM a toast, a reload and a download need. */
function stubDom() {
  const reload = vi.fn()
  const click = vi.fn()
  const anchor = { click, download: '' }
  vi.stubGlobal('document', {
    getElementById: () => null,
    createElement: () => anchor,
  })
  vi.stubGlobal('window', { location: { reload } })
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() })
  return { reload, click, anchor }
}

const backupFile = { text: async () => '{"format":"finance-tracker/export"}' } as File

describe('useDataStore — JSON backup through sync', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(fetchBackup).mockReset()
    vi.mocked(restoreBackup).mockReset()
    syncStore.flush.mockReset()
    syncStore.recountPending.mockResolvedValue(0)
    vi.mocked(isDemoMode).mockReturnValue(false)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.mocked(isDemoMode).mockReturnValue(false)
  })

  it('exports the server backup, not the in-memory state', async () => {
    vi.mocked(fetchBackup).mockReturnValue(Effect.succeed({ ok: true, value: '{}' }))
    const { click } = stubDom()

    await useDataStore().exportJson()

    expect(click).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])(
    'names the file after the day in the user zone (demo: %s)',
    async (demo) => {
      vi.mocked(isDemoMode).mockReturnValue(demo)
      vi.stubEnv('TZ', 'Europe/Madrid')
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-30T23:30:00Z') })
      vi.mocked(fetchBackup).mockReturnValue(Effect.succeed({ ok: true, value: '{}' }))
      const { anchor } = stubDom()

      await useDataStore().exportJson()

      expect(anchor.download).toBe('finance-tracker-2026-12-01.json')
    },
  )

  it('does not download anything when the export fails', async () => {
    vi.mocked(fetchBackup).mockReturnValue(Effect.succeed({ ok: false, error: '500' }))
    const { click } = stubDom()

    await useDataStore().exportJson()

    expect(click).not.toHaveBeenCalled()
  })

  it('restores the file on the server after flushing the queue, then reloads', async () => {
    vi.mocked(restoreBackup).mockReturnValue(Effect.succeed({ ok: true, value: { skipped: 0 } }))
    const { reload } = stubDom()

    await useDataStore().importJson(backupFile)

    expect(syncStore.flush).toHaveBeenCalledTimes(1)
    expect(restoreBackup).toHaveBeenCalledWith('{"format":"finance-tracker/export"}')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('refuses to restore while commands are still queued, though the shown count lags', async () => {
    syncStore.recountPending.mockResolvedValue(2)
    const { reload } = stubDom()

    await useDataStore().importJson(backupFile)

    expect(restoreBackup).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not reload when the server rejects the file', async () => {
    vi.mocked(restoreBackup).mockReturnValue(Effect.succeed({ ok: false, error: 'no' }))
    const { reload } = stubDom()

    await useDataStore().importJson(backupFile)

    expect(reload).not.toHaveBeenCalled()
  })

  it('keeps the local backup path in demo mode', async () => {
    vi.mocked(isDemoMode).mockReturnValue(true)
    const { click } = stubDom()

    await useDataStore().exportJson()

    expect(fetchBackup).not.toHaveBeenCalled()
    expect(click).toHaveBeenCalledTimes(1)
  })
})
