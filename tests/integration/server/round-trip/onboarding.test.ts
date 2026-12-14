// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { syncSettingsUpdate } from '../../../../src/lib/client/command-mapping'
import * as settingsRepository from '../../../../src/db/repositories/user-settings'
import { startRoundTrip, type RoundTrip } from './harness'
import { runWithDb } from '../../../../src/db/database'

const progress = {
  onboardingPresented: true,
  onboardingDismissed: true,
  onboardingCompleted: true,
  tourDesktopSeen: true,
  tourMobileSeen: true,
}

describe('onboarding settings round trip', () => {
  let trip: RoundTrip
  beforeEach(async () => {
    trip = await startRoundTrip()
  })
  afterEach(() => trip.cleanup())

  it('defaults old or absent settings to an unpresented wizard at its first step', async () => {
    expect(await trip.reload()).toMatchObject({
      ...Object.fromEntries(Object.keys(progress).map((key) => [key, false])),
      onboardingStep: 0,
      theme: null,
    })
  })

  it('persists the step to resume at and the theme the user chose', async () => {
    await trip.syncStore.runIntention(
      syncSettingsUpdate({ onboardingStep: 3, theme: 'claro-hueso' }),
      undefined,
    )
    expect(await trip.reload()).toMatchObject({ onboardingStep: 3, theme: 'claro-hueso' })
    await trip.syncStore.runIntention(syncSettingsUpdate({ currency: 'USD' }), undefined)
    expect(await trip.reload()).toMatchObject({ onboardingStep: 3, theme: 'claro-hueso' })
  })

  it('persists all milestones across reloads and preserves them on unrelated updates', async () => {
    await trip.syncStore.runIntention(syncSettingsUpdate(progress), undefined)
    expect(await trip.reload()).toMatchObject(progress)
    await trip.syncStore.runIntention(syncSettingsUpdate({ currency: 'USD' }), undefined)
    expect(await trip.reload()).toMatchObject({ ...progress, currency: 'USD' })
    expect(await runWithDb(trip.testDb.db, settingsRepository.get(trip.userId))).toMatchObject(
      Object.fromEntries(Object.keys(progress).map((key) => [key, 1])),
    )
  })

  it('keeps queued flags visible after restarting offline and syncs explicit false', async () => {
    trip.setOffline(true)
    await trip.syncStore.runIntention(syncSettingsUpdate(progress), undefined)
    expect(await trip.reloadOffline()).toMatchObject(progress)
    trip.setOffline(false)
    await trip.reload()
    await trip.syncStore.runIntention(syncSettingsUpdate({ onboardingDismissed: false }), undefined)
    expect(await trip.reload()).toMatchObject({ ...progress, onboardingDismissed: false })
  })

  it('recognizes stale boolean patches already held by another device as replay', async () => {
    await trip.syncStore.runIntention(syncSettingsUpdate(progress), undefined)
    await trip.reload()
    const { applySyncBatch } = await import('../../../../src/lib/server/sync/apply-command')
    const result = await runWithDb(
      trip.testDb.db,
      applySyncBatch(trip.userId, [
        {
          commandId: 'onboarding-replay',
          action: 'settingsUpdate',
          baseVersion: 0,
          patch: progress,
        },
      ]),
    )
    expect(result.results[0].status).toBe('noop')
  })
})
