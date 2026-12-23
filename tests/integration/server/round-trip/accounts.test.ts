// @vitest-environment happy-dom
/**
 * Round trip for accounts by id (#608): one collection in the State, the
 * kind read from the account itself. Creating, editing, changing the kind
 * and archiving are intentions addressed by the server id, so after a
 * reload the same id shows up under its new kind — never under its name.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startRoundTrip, type RoundTrip } from './harness'
import { accountsOfKind } from '../../../../src/lib/accounts'

describe('round trip: cuentas por id', () => {
  let trip: RoundTrip

  beforeEach(async () => {
    trip = await startRoundTrip()
  })

  afterEach(() => {
    trip.cleanup()
  })

  it('creating, editing, re-kinding and archiving an account keeps its id', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')

    const settings = useSettingsStore()
    expect(settings.addEntity('cash', 'Revolut', '100')).toBe(true)
    const accountId = useFinancialStateStore().state.accounts[0]?.id
    expect(accountId).toBeDefined()

    const created = await trip.reload()
    const account = created.accounts.find((item) => item.id === accountId)
    expect(account?.kind).toBe('cash')
    expect(account?.name).toBe('Revolut')
    expect(account?.openingBalance).toBe(100)
    expect(accountsOfKind(created.accounts, 'cash').map((item) => item.id)).toContain(accountId)

    const freshSettings = (await import('../../../../src/stores/settings')).useSettingsStore()
    expect(freshSettings.saveEntity(accountId!, 'Revolut Pro', 250)).toBe(true)
    expect(freshSettings.changeEntityKind(accountId!, 'investment')).toBe(true)

    const freshFinancial = (
      await import('../../../../src/stores/financial-state')
    ).useFinancialStateStore()
    const { publishAccountSetArchived } = await import('../../../../src/lib/client/account-write')
    freshFinancial.commitState((draft) => {
      const item = draft.accounts.find((entry) => entry.id === accountId)
      if (item) item.archived = true
    })
    await trip.syncStore.runEffect(publishAccountSetArchived(accountId!))

    const reloaded = await trip.reload()
    const changed = reloaded.accounts.find((item) => item.id === accountId)
    expect(changed?.name).toBe('Revolut Pro')
    expect(changed?.openingBalance).toBe(250)
    expect(changed?.kind).toBe('investment')
    expect(changed?.archived).toBe(true)
    expect(accountsOfKind(reloaded.accounts, 'cash').map((item) => item.id)).not.toContain(
      accountId,
    )
    expect(accountsOfKind(reloaded.accounts, 'investment').map((item) => item.id)).toContain(
      accountId,
    )
    // The single collection holds the account once, under its new kind.
    expect(reloaded.accounts.filter((item) => item.id === accountId)).toHaveLength(1)
  })

  it('the mark of an account kept by hand survives a reload and an edit that does not name it (#703)', async () => {
    const settings = async () =>
      (await import('../../../../src/stores/settings')).useSettingsStore()
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    ;(await settings()).addEntity('investment', 'Fondo', '100')
    const accountId = useFinancialStateStore().state.accounts[0].id
    await trip.reload()

    ;(await settings()).setManualClose(accountId, true)
    expect((await trip.reload()).accounts[0]).toMatchObject({ manualClose: true })

    // The same command as a client that does not know the mark.
    ;(await settings()).saveEntity(accountId, 'Fondo 2', 200)
    expect((await trip.reload()).accounts[0]).toMatchObject({ name: 'Fondo 2', manualClose: true })

    ;(await settings()).setManualClose(accountId, false)
    expect((await trip.reload()).accounts[0].manualClose).toBeUndefined()
  })

  it('removing an account removes the same id after a reload', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')

    const settings = useSettingsStore()
    expect(settings.addEntity('liability', 'Hipoteca', '0')).toBe(true)
    const accountId = useFinancialStateStore().state.accounts[0]?.id
    expect(accountId).toBeDefined()
    await trip.reload()

    const freshSettings = (await import('../../../../src/stores/settings')).useSettingsStore()
    freshSettings.removeEntity(accountId!)

    const reloaded = await trip.reload()
    expect(reloaded.accounts.map((item) => item.id)).not.toContain(accountId)
  })
})
