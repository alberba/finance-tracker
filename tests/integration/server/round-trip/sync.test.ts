// @vitest-environment happy-dom
/**
 * Round trip for the sync loop itself — audit §5.2 (a failed bootstrap wipes
 * the local cache and resets the cursor), §5.3 (acking a batch advances the
 * cursor past changes this device never applied) and §5.4 (queued-but-unsent
 * work disappears from the UI on reload).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboxEntry } from '../../../../src/lib/client/outbox'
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

  describe('dos ediciones seguidas de la misma cuenta', () => {
    let toast: HTMLElement
    let accountId: string

    /** Two offline edits based on the version the server has. */
    beforeEach(async () => {
      toast = document.createElement('div')
      toast.id = 'toast'
      document.body.append(toast)
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      useSettingsStore().addEntity('cash', 'Cuenta con prisa', '0')
      accountId = useFinancialStateStore().accounts[0].id
      await trip.reload()
      trip.setOffline(true)
      useSettingsStore().updateEntityField(accountId, 'openingBalance', '10')
      useSettingsStore().updateEntityField(accountId, 'openingBalance', '20')
      await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(2))
    })

    afterEach(() => toast.remove())

    const accountAfterReload = async () =>
      (await trip.reload()).accounts.find((account) => account.id === accountId)

    it('gana la última, lo encolado detrás también sale y no hay aviso', async () => {
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      useSettingsStore().addEntity('cash', 'Cuenta ajena', '5')
      trip.setOffline(false)

      expect((await accountAfterReload())?.openingBalance).toBe(20)
      expect(await trip.pending()).toHaveLength(0)
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      expect(useFinancialStateStore().accounts.map(({ name }) => name)).toContain('Cuenta ajena')
      expect(toast.textContent).not.toContain('una versión más reciente')
    })

    it('borrarla después, también sin enviar, la borra sin aviso', async () => {
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      useSettingsStore().removeEntity(accountId)
      await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(3))
      trip.setOffline(false)

      expect(await accountAfterReload()).toBeUndefined()
      expect(await trip.pending()).toHaveLength(0)
      expect(toast.textContent).not.toContain('una versión más reciente')
    })

    it('las que una versión anterior envió juntas sin recibir respuesta acaban igual', async () => {
      // The server applied the first and settled the second as a conflict, under these ids.
      const queued = (await trip.pending()) as OutboxEntry[]
      await trip.asOtherDevice(queued.map(({ command }) => command))
      trip.setOffline(false)

      expect((await accountAfterReload())?.openingBalance).toBe(20)
      expect(toast.textContent).not.toContain('una versión más reciente')
    })

    it('si otro dispositivo cambia la cuenta entre las dos, avisa y conserva su cambio', async () => {
      const [, second] = (await trip.pending()) as OutboxEntry[]
      const patch = (second!.command as { patch: unknown }).patch
      const gate = trip.holdSync(
        ([command]) =>
          JSON.stringify((command as { patch?: unknown }).patch) === JSON.stringify(patch),
      )
      trip.setOffline(false)
      const synced = trip.syncStore.syncNow()
      await gate.entered
      await trip.asOtherDevice([
        {
          commandId: 'otro-archiva',
          action: 'update',
          entityType: 'account',
          entityId: accountId,
          baseVersion: 2,
          patch: { isArchived: true },
        },
      ])
      gate.release()
      await synced

      expect(await accountAfterReload()).toMatchObject({ openingBalance: 20, archived: true })
      expect(toast.textContent).toContain('se ha combinado con una versión más reciente')
    })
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
    expect(toast.textContent).not.toContain('una versión más reciente')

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
