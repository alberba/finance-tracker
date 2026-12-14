import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { State } from '../../src/scripts/types'

/**
 * The deep write verbs of `entity-write`, through their seams: the sync
 * primitives (`command-mapping`) are mocked at the module edge and the
 * live state is a plain fake, so these tests pin the publish mechanics
 * (live read, re-read after settling, boolean outcome, one settling rule)
 * without IndexedDB or a server. The primitives' own queue/fold behaviour
 * is covered by `command-mapping.test.ts` and the round-trips.
 */
const spies = vi.hoisted(() => ({
  resolveEntityId: vi.fn(),
  syncCreate: vi.fn(async () => true),
  syncUpdate: vi.fn(async () => true),
  syncRemove: vi.fn(async () => true),
  syncUpsertByKey: vi.fn(async () => true),
  state: { accounts: [] as { id: string; name: string }[] },
}))

vi.mock('../../src/lib/client/command-mapping', () => ({
  resolveEntityId: spies.resolveEntityId,
  syncCreate: spies.syncCreate,
  syncUpdate: spies.syncUpdate,
  syncRemove: spies.syncRemove,
  syncUpsertByKey: spies.syncUpsertByKey,
}))
vi.mock('../../src/stores/financial-state', () => ({
  useFinancialStateStore: () => ({ state: spies.state, currency: 'EUR' }),
}))

import {
  liveEntityById,
  publishCreatedEntity,
  publishEntityCreate,
  publishEntityRemove,
  publishEntityUpdate,
  settledId,
  type EntityWriteAdapter,
} from '../../src/lib/client/entity-write'

interface TestAccount {
  id: string
  name: string
}

const accountAdapter: EntityWriteAdapter<TestAccount> = {
  entityType: 'account',
  collection: (state: State) =>
    (state as unknown as { accounts: TestAccount[] }).accounts,
  buildData: async (account) => ({ name: account.name }),
}

beforeEach(() => {
  vi.clearAllMocks()
  spies.syncCreate.mockResolvedValue(true)
  spies.syncUpdate.mockResolvedValue(true)
  spies.syncRemove.mockResolvedValue(true)
  spies.state.accounts = [{ id: 'acc-1', name: 'Corriente' }]
})

describe('settledId — one rule for every reference', () => {
  it('resolves account and category references through the same path', async () => {
    spies.resolveEntityId.mockResolvedValue('srv-id')
    await expect(settledId('account', 'local-1')).resolves.toBe('srv-id')
    await expect(settledId('category', 'local-2')).resolves.toBe('srv-id')
    expect(spies.resolveEntityId).toHaveBeenCalledWith('account', 'local-1')
    expect(spies.resolveEntityId).toHaveBeenCalledWith('category', 'local-2')
  })

  it('an unknown reference is unresolved (null) for account and category alike', async () => {
    spies.resolveEntityId.mockResolvedValue(null)
    await expect(settledId('account', 'ghost')).resolves.toBeNull()
    await expect(settledId('category', 'ghost')).resolves.toBeNull()
  })

  it('a missing reference stays missing without asking', async () => {
    await expect(settledId('account', null)).resolves.toBeNull()
    expect(spies.resolveEntityId).not.toHaveBeenCalled()
  })
})

describe('live publish verbs', () => {
  it('publishes the live entity state and propagates the queue outcome', async () => {
    await expect(publishEntityCreate(accountAdapter, 'acc-1')).resolves.toBe(true)
    expect(spies.syncCreate).toHaveBeenCalledWith('account', 'acc-1', { name: 'Corriente' })

    spies.syncUpdate.mockResolvedValue(false)
    await expect(publishEntityUpdate(accountAdapter, 'acc-1')).resolves.toBe(false)
  })

  it('a missing entity publishes nothing and reports false', async () => {
    await expect(publishEntityCreate(accountAdapter, 'gone')).resolves.toBe(false)
    await expect(publishEntityUpdate(accountAdapter, 'gone')).resolves.toBe(false)
    expect(spies.syncCreate).not.toHaveBeenCalled()
    expect(spies.syncUpdate).not.toHaveBeenCalled()
  })

  it('an entity deleted while its data builds publishes nothing', async () => {
    const adapter: EntityWriteAdapter<TestAccount> = {
      ...accountAdapter,
      buildData: async (account) => {
        spies.state.accounts = []
        return { name: account.name }
      },
    }
    await expect(publishEntityUpdate(adapter, 'acc-1')).resolves.toBe(false)
    expect(spies.syncUpdate).not.toHaveBeenCalled()
  })

  it('unbuildable data (unresolved required reference) publishes nothing', async () => {
    const adapter: EntityWriteAdapter<TestAccount> = {
      ...accountAdapter,
      buildData: async () => null,
    }
    await expect(publishEntityCreate(adapter, 'acc-1')).resolves.toBe(false)
    expect(spies.syncCreate).not.toHaveBeenCalled()
  })

  it('remove and direct create delegate and propagate the boolean', async () => {
    await expect(publishEntityRemove('account', 'acc-1')).resolves.toBe(true)
    expect(spies.syncRemove).toHaveBeenCalledWith('account', 'acc-1')
    await expect(publishCreatedEntity('category', 'cat-1', { name: 'X' })).resolves.toBe(true)
    expect(spies.syncCreate).toHaveBeenCalledWith('category', 'cat-1', { name: 'X' })
  })
})

describe('liveEntityById', () => {
  it('finds by id and returns null when absent', () => {
    expect(liveEntityById(spies.state.accounts, 'acc-1')).toEqual({
      id: 'acc-1',
      name: 'Corriente',
    })
    expect(liveEntityById(spies.state.accounts, 'gone')).toBeNull()
  })
})
