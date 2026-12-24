// @vitest-environment happy-dom
/**
 * Round trip for the sync loop itself — audit §5.2 (a failed bootstrap wipes
 * the local cache and resets the cursor), §5.3 (acking a batch advances the
 * cursor past changes this device never applied) and §5.4 (queued-but-unsent
 * work disappears from the UI on reload).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startRoundTrip, type RoundTrip } from './harness'

describe('round trip: sincronización', () => {
  let trip: RoundTrip

  beforeEach(async () => {
    trip = await startRoundTrip()
  })

  afterEach(() => {
    trip.cleanup()
  })

  it('does not skip changes made on another device when flushing its own (§5.3)', async () => {
    // Another device creates an account; this one never pulls it...
    await trip.asOtherDevice([
      {
        commandId: crypto.randomUUID(),
        action: 'create',
        entityType: 'account',
        data: {
          id: 'movil',
          name: 'Desde el móvil',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 10,
        },
      },
    ])

    // ...and instead pushes work of its own, which acks with the *global*
    // revision — the moment the cursor can jump over what it hasn't seen.
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    useSettingsStore().addEntity('cash', 'Portátil', '0')
    const state = await trip.reload()

    const movil = state.accounts.find((account) => account.id === 'movil')
    expect(movil?.name).toBe('Desde el móvil')
    expect(movil?.version).toBeGreaterThan(0)
  })

  it('keeps the local cache when the bootstrap request fails (§5.2)', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    useSettingsStore().addEntity('cash', 'Revolut', '0')
    // The account's own identity (ADR 0001) — read from the state rather than
    // assumed from its name, now that a new entity is no longer identified by
    // one derived from its data.
    const accountId = useFinancialStateStore().accounts[0].id
    const synced = await trip.reload()
    const before = synced.accounts.find((account) => account.id === accountId)?.version
    expect(before).toBeGreaterThan(0)

    trip.setOffline(true)
    await trip.reboot().catch(() => undefined)
    trip.setOffline(false)

    // A transient 500 must not cost this device its cache: without the cached
    // row (and its version in the State), the next edit becomes a duplicate
    // `create`.
    const cached = useFinancialStateStore().state.accounts.find(
      (account) => account.id === accountId,
    )
    expect(cached?.version).toBe(before)
  })

  it('still shows work that is queued but not yet sent, after a reload (§5.4)', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    trip.setOffline(true)
    useSettingsStore().addEntity('cash', 'Sin conexión', '42')

    const reloaded = await trip.reloadOffline()

    expect(reloaded.accounts.map((account) => account.name)).toContain('Sin conexión')
  })

  it('resolves a same-row conflict on its own: no dialog, the queue keeps flowing, and the user gets a discreet notice (ADR 0003, audit §2.4)', async () => {
    const toast = document.createElement('div')
    toast.id = 'toast'
    document.body.append(toast)

    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const settingsStore = useSettingsStore()
    settingsStore.addEntity('cash', 'Cuenta con prisa', '0')
    const accountId = useFinancialStateStore().accounts[0].id
    await trip.reload()

    // Two edits to the same row, queued back to back while offline: both
    // read the same cached version, so whichever one the server applies
    // first bumps the version out from under the other — a same-device
    // conflict, no second device needed (audit §2.4's exact repro).
    trip.setOffline(true)
    const reloadedSettings = useSettingsStore()
    reloadedSettings.updateEntityField(accountId, 'openingBalance', '10')
    reloadedSettings.updateEntityField(accountId, 'openingBalance', '20')
    // An unrelated change, queued alongside — the conflict on the row above
    // must not freeze it behind the conflicted commands.
    reloadedSettings.addEntity('cash', 'Cuenta ajena', '5')
    trip.setOffline(false)

    const state = await trip.reload()

    // Nothing is left parked waiting on a manual choice.
    expect(await trip.pending()).toHaveLength(0)
    // The later edit is the one the user actually made last, reapplied over
    // whatever version the earlier one left on the server.
    expect(state.accounts.find((account) => account.id === accountId)?.openingBalance).toBe(20)
    // The unrelated command sent alongside the conflict still went through.
    expect(state.accounts.map((account) => account.name)).toContain('Cuenta ajena')
    // The retry was silent — no modal — but not invisible.
    expect(toast.textContent).toContain('se ha combinado con una versión más reciente')

    toast.remove()
  })

  it("reapplies two settings changes queued back to back without the notice: the conflict is with this device's own (#527)", async () => {
    const toast = document.createElement('div')
    toast.id = 'toast'
    document.body.append(toast)
    const { syncSettingsUpdate } = await import('../../../../src/lib/client/command-mapping')
    // The settings row exists and this device holds its version.
    await trip.syncStore.runIntention(syncSettingsUpdate({ theme: 'claro-hueso' }), undefined)
    await trip.reload()

    // The setup wizard saves one change per step: both read the same cached
    // version, so the second one conflicts with the first on the server.
    trip.setOffline(true)
    await trip.syncStore.runIntention(syncSettingsUpdate({ onboardingStep: 2 }), undefined)
    await trip.syncStore.runIntention(syncSettingsUpdate({ currency: 'USD' }), undefined)
    trip.setOffline(false)

    const state = await trip.reload()
    expect(await trip.pending()).toHaveLength(0)
    expect(state).toMatchObject({ onboardingStep: 2, currency: 'USD' })
    expect(toast.textContent).not.toContain('se ha combinado')

    toast.remove()
  })

  it('conflicts and auto-retries when another device changed the row this device edits (ADR 0003, #624)', async () => {
    const toast = document.createElement('div')
    toast.id = 'toast'
    document.body.append(toast)

    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    useSettingsStore().addEntity('cash', 'Compartida', '0')
    const accountId = useFinancialStateStore().accounts[0].id
    const synced = await trip.reload()
    const seenVersion = synced.accounts.find((account) => account.id === accountId)?.version
    expect(seenVersion).toBeGreaterThan(0)

    // Another device archives the account (a field this device's edit does
    // not touch) and bumps its version; this device never pulls it, so its
    // State still carries `seenVersion`.
    await trip.asOtherDevice([
      {
        commandId: crypto.randomUUID(),
        action: 'update',
        entityType: 'account',
        entityId: accountId,
        baseVersion: seenVersion,
        patch: { isArchived: true },
      },
    ])

    trip.setOffline(true)
    useSettingsStore().updateEntityField(accountId, 'openingBalance', '10')
    trip.setOffline(false)

    const state = await trip.reload()
    const account = state.accounts.find((item) => item.id === accountId)
    // The edit went out with the seen version, conflicted, and was reapplied
    // over the other device's row: our balance lands, their archive stays.
    expect(account?.openingBalance).toBe(10)
    expect(account?.archived).toBe(true)
    expect(account?.version).toBeGreaterThan(seenVersion!)
    expect(await trip.pending()).toHaveLength(0)
    expect(toast.textContent).toContain('se ha combinado con una versión más reciente')

    toast.remove()
  })

  it('sends a movement on a just-created, unsynced account after its create (FIFO, #624)', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')

    trip.setOffline(true)
    useSettingsStore().addEntity('cash', 'Recién creada', '0')
    const account = useFinancialStateStore().state.accounts.find(
      (item) => item.name === 'Recién creada',
    )
    expect(account).toBeDefined()

    // Straight after the account, in the same offline session: the movement
    // references it by id and must not overtake its create in the queue.
    useMovementsStore().addTransaction({
      date: '2026-02-05',
      month: 2,
      type: 'expense',
      accountId: account!.id,
      categoryId: null,
      description: 'Gasto en la cuenta nueva',
      amount: 20,
    })
    trip.setOffline(false)

    const state = await trip.reload()
    expect(await trip.pending()).toHaveLength(0)
    const movement = state.transactions.find(
      (item) => item.description === 'Gasto en la cuenta nueva',
    )
    expect(movement?.accountId).toBe(account!.id)

    const sent = trip.commandBatches().flat() as Array<{
      action: string
      entityType?: string
      data?: { id?: string }
    }>
    const accountCreate = sent.findIndex(
      (command) => command.action === 'create' && command.entityType === 'account',
    )
    const movementCreate = sent.findIndex(
      (command) =>
        command.action === 'create' &&
        command.entityType === 'transaction' &&
        command.data?.id === movement?.id,
    )
    expect(accountCreate).toBeGreaterThanOrEqual(0)
    expect(movementCreate).toBeGreaterThan(accountCreate)
  })
})
