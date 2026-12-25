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

  it('persists all milestones across reloads and preserves them on unrelated updates', async () => {
    await trip.syncStore.runIntention(syncSettingsUpdate(progress), undefined)
    expect(await trip.reload()).toMatchObject(progress)
    await trip.syncStore.runIntention(syncSettingsUpdate({ currency: 'USD' }), undefined)
    expect(await trip.reload()).toMatchObject({ ...progress, currency: 'USD' })
    expect(await runWithDb(trip.testDb.db, settingsRepository.get(trip.userId))).toMatchObject(
      Object.fromEntries(Object.keys(progress).map((key) => [key, 1])),
    )
  })
})
