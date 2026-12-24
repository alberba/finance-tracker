import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthPrincipal } from '../../../../src/lib/server/auth/principal'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as userSettingsRepository from '../../../../src/db/repositories/user-settings'
import * as integrationsRepository from '../../../../src/db/repositories/integrations'
import { createStatementRecorder, createTestDb, type TestDatabase } from '../setup'
import { seedUser } from '../repositories/fixtures'
import { runWithDb } from '../../../../src/db/database'

let currentDb: TestDatabase['db']
vi.mock('../../../../src/db/client', () => ({
  getDb: () => currentDb,
}))

function postJson(url: string, body?: unknown): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

describe('POST /api/state/initialize', () => {
  let testDb: TestDatabase
  let principal: AuthPrincipal

  beforeEach(async () => {
    testDb = createTestDb()
    currentDb = testDb.db
    const user = await seedUser(testDb.db, 'init-user@example.com')
    principal = {
      userId: user.id,
      email: user.email,
      provider: 'better-auth',
      subject: 'sub-1',
    }
  })

  afterEach(() => {
    testDb.close()
  })

  it('returns 401 without a principal', async () => {
    const { POST } = await import('../../../../src/pages/api/state/initialize')
    const response = await POST({
      request: postJson('https://example.test/api/state/initialize'),
      locals: {},
    } as never)
    expect(response.status).toBe(401)
  })

  it('automatically provisions a new principal and initialize never duplicates categories', async () => {
    const { resolvePrincipal } = await import('../../../../src/lib/server/auth/principal')
    const input = { provider: 'cf-access', subject: 'new-user', email: 'new-user@example.com' }
    principal = await runWithDb(testDb.db, resolvePrincipal(input))
    const settings = await runWithDb(testDb.db, userSettingsRepository.get(principal.userId))
    expect(settings?.currency).toBe('EUR')
    const categories = await runWithDb(
      testDb.db,
      accountsRepository.listCategoriesByUser(principal.userId),
    )
    expect(categories.map((row) => [row.name, row.kind, row.sortOrder])).toEqual([
      ['Nómina', 'income', 0],
      ['Otros ingresos', 'income', 1],
      ['Vivienda', 'expense', 0],
      ['Alimentación', 'expense', 1],
      ['Transporte', 'expense', 2],
      ['Suministros', 'expense', 3],
      ['Salud', 'expense', 4],
      ['Ocio', 'expense', 5],
      ['Otros gastos', 'expense', 6],
      ['Inversión', 'investment', 0],
    ])
    expect(await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId))).toEqual([])
    expect(await runWithDb(testDb.db, resolvePrincipal(input))).toEqual(principal)
    const { POST } = await import('../../../../src/pages/api/state/initialize')
    const response = await POST({
      request: postJson('https://example.test/api/state/initialize'),
      locals: { principal },
    } as never)
    expect(response.status).toBe(200)
    expect((await response.json()).alreadyInitialized).toBe(true)
    expect(
      await runWithDb(testDb.db, accountsRepository.listCategoriesByUser(principal.userId)),
    ).toEqual(categories)
    expect(await runWithDb(testDb.db, userSettingsRepository.get(principal.userId))).toEqual(
      settings,
    )
  })

  it('does not add suggestions or change preferences for an existing user', async () => {
    const settings = await runWithDb(
      testDb.db,
      userSettingsRepository.create(principal.userId, {
        currency: 'USD',
        onboardingCompleted: true,
      }),
    )
    const category = await runWithDb(
      testDb.db,
      accountsRepository.createCategory(principal.userId, {
        name: 'Personal',
        kind: 'expense',
        sortOrder: 0,
      }),
    )
    const { POST } = await import('../../../../src/pages/api/state/initialize')
    await POST({
      request: postJson('https://example.test/api/state/initialize'),
      locals: { principal },
    } as never)
    expect(
      await runWithDb(testDb.db, accountsRepository.listCategoriesByUser(principal.userId)),
    ).toEqual([category])
    expect(await runWithDb(testDb.db, userSettingsRepository.get(principal.userId))).toEqual(
      settings,
    )
  })

  it('does not add suggestions to an existing empty user with absent settings', async () => {
    const { POST } = await import('../../../../src/pages/api/state/initialize')
    const response = await POST({
      request: postJson('https://example.test/api/state/initialize'),
      locals: { principal },
    } as never)
    expect(response.status).toBe(201)
    expect(
      await runWithDb(testDb.db, accountsRepository.listCategoriesByUser(principal.userId)),
    ).toEqual([])
  })

  it('preserves pre-existing categories even when settings have not been created', async () => {
    const category = await runWithDb(
      testDb.db,
      accountsRepository.createCategory(principal.userId, {
        name: 'Personal',
        kind: 'expense',
        sortOrder: 0,
      }),
    )
    const { POST } = await import('../../../../src/pages/api/state/initialize')
    await POST({
      request: postJson('https://example.test/api/state/initialize'),
      locals: { principal },
    } as never)
    expect(
      await runWithDb(testDb.db, accountsRepository.listCategoriesByUser(principal.userId)),
    ).toEqual([category])
  })
})

describe('POST /api/state/reset', () => {
  let testDb: TestDatabase
  let principal: AuthPrincipal

  beforeEach(async () => {
    testDb = createTestDb()
    currentDb = testDb.db
    const user = await seedUser(testDb.db, 'reset-user@example.com')
    principal = {
      userId: user.id,
      email: user.email,
      provider: 'better-auth',
      subject: 'sub-1',
    }
  })

  afterEach(() => {
    testDb.close()
  })

  it('returns 401 without a principal', async () => {
    const { POST } = await import('../../../../src/pages/api/state/reset')
    const response = await POST({
      request: postJson('https://example.test/api/state/reset'),
      locals: {},
    } as never)
    expect(response.status).toBe(401)
  })

  it("wipes the user's private data and leaves a new user's settings", async () => {
    const syncRepository = await import('../../../../src/db/repositories/sync')
    await runWithDb(testDb.db, syncRepository.ensureRevision(principal.userId))
    await runWithDb(testDb.db, syncRepository.bumpRevision(principal.userId))
    const account = await runWithDb(
      testDb.db,
      accountsRepository.create(principal.userId, {
        name: 'Cuenta a borrar',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 42,
      }),
    )
    await runWithDb(
      testDb.db,
      integrationsRepository.createConnection(principal.userId, {
        provider: 'bitvavo',
        accountId: account.id,
        settings: { startDate: '2025-01-01', timeZone: 'Europe/Madrid' },
      }),
    )
    await runWithDb(
      testDb.db,
      userSettingsRepository.create(principal.userId, {
        currency: 'USD',
        onboardingCompleted: true,
        onboardingPresented: true,
      }),
    )

    const { POST } = await import('../../../../src/pages/api/state/reset')
    const response = await POST({
      request: postJson('https://example.test/api/state/reset', { revision: 1 }),
      locals: { principal },
    } as never)
    expect(response.status).toBe(200)
    expect(await runWithDb(testDb.db, userSettingsRepository.get(principal.userId))).toMatchObject({
      currency: 'EUR',
      onboardingCompleted: 0,
      onboardingPresented: 0,
    })
    expect(await runWithDb(testDb.db, syncRepository.getRevision(principal.userId))).toMatchObject({
      revision: 2,
    })
    expect(
      await runWithDb(testDb.db, syncRepository.listChangesSince(principal.userId, 1)),
    ).toMatchObject([{ revision: 2, entityType: 'reset' }])

    const accounts = await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId))
    expect(accounts).toEqual([])
    expect(
      await runWithDb(testDb.db, integrationsRepository.listConnectionsByUser(principal.userId)),
    ).toEqual([])
  })

  it('rejects deleting an account still used by a Bitvavo connection', async () => {
    const account = await runWithDb(
      testDb.db,
      accountsRepository.create(principal.userId, {
        name: 'Cuenta Bitvavo',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    await runWithDb(
      testDb.db,
      integrationsRepository.createConnection(principal.userId, {
        provider: 'bitvavo',
        accountId: account.id,
        settings: { startDate: '2025-01-01', timeZone: 'Europe/Madrid' },
      }),
    )

    await expect(
      runWithDb(testDb.db, accountsRepository.remove(principal.userId, account.id)),
    ).rejects.toThrow('La cuenta tiene movimientos u otros datos asociados')
  })

  it('wipes owned children too, without leaving orphans or failing mid-way (§2.6)', async () => {
    const transactionsRepository = await import('../../../../src/db/repositories/transactions')
    const recurringRulesRepository = await import('../../../../src/db/repositories/recurring-rules')
    const pendingMovementsRepository =
      await import('../../../../src/db/repositories/pending-movements')
    const wealthRepository = await import('../../../../src/db/repositories/wealth')
    const contributionsRepository = await import('../../../../src/db/repositories/contributions')

    const account = await runWithDb(
      testDb.db,
      accountsRepository.create(principal.userId, {
        name: 'Cuenta a borrar',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 42,
      }),
    )

    // A part of a transaction: its investment operation.
    const marketRepository = await import('../../../../src/db/repositories/market')
    const destination = await runWithDb(
      testDb.db,
      accountsRepository.create(principal.userId, {
        name: 'Cartera a borrar',
        kind: 'investment',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    const instrument = await runWithDb(
      testDb.db,
      marketRepository.createInstrument({
        symbol: 'TEST',
        market: '',
        type: 'etf',
        currency: 'EUR',
      }),
    )
    const investmentTx = await runWithDb(
      testDb.db,
      transactionsRepository.create(principal.userId, {
        accountId: account.id,
        destinationAccountId: destination.id,
        type: 'investment',
        date: '2026-09-01',
        amount: 100,
        currency: 'EUR',
        operation: { instrumentId: instrument.id, side: 'buy', units: 1, unitPrice: 100, fee: 1 },
      }),
    )

    // A part of a recurring rule: its generated (not-yet-confirmed) occurrence.
    const rule = await runWithDb(
      testDb.db,
      recurringRulesRepository.create(principal.userId, {
        name: 'Aportación',
        type: 'investment',
        accountId: account.id,
        destinationAccountId: destination.id,
        amount: 200,
        currency: 'EUR',
        frequency: 'monthly',
        instrumentId: instrument.id,
      }),
    )
    await runWithDb(
      testDb.db,
      pendingMovementsRepository.create(principal.userId, {
        recurringRuleId: rule.id,
        accountId: account.id,
        destinationAccountId: destination.id,
        amount: 200,
        currency: 'EUR',
        dueDate: '2026-10-01',
        type: 'investment',
        instrumentId: instrument.id,
      }),
    )
    // Una ocurrencia cumplida (historial) también se borra en un wipe/reset.
    await runWithDb(
      testDb.db,
      pendingMovementsRepository.create(principal.userId, {
        id: 'fulfilled-to-wipe',
        recurringRuleId: rule.id,
        accountId: account.id,
        destinationAccountId: destination.id,
        amount: 200,
        currency: 'EUR',
        dueDate: '2026-09-01',
        type: 'investment',
        instrumentId: instrument.id,
        transactionId: investmentTx.id,
        status: 'confirmed',
      }),
    )

    // A part of a wealth snapshot: its per-account balance.
    const snapshot = await runWithDb(
      testDb.db,
      wealthRepository.create(principal.userId, {
        snapshotDate: '2026-09-30',
        year: 2026,
        month: 9,
      }),
    )
    await runWithDb(
      testDb.db,
      wealthRepository.createBalance(principal.userId, {
        snapshotId: snapshot.id,
        accountId: account.id,
        balance: 42,
        currency: 'EUR',
      }),
    )

    // A part of a contribution: its per-account allocation.
    const contribution = await runWithDb(
      testDb.db,
      contributionsRepository.create(principal.userId, {
        date: '2026-09-01',
        amount: 200,
        currency: 'EUR',
      }),
    )
    await runWithDb(
      testDb.db,
      contributionsRepository.createAllocation(principal.userId, {
        contributionId: contribution.id,
        accountId: account.id,
        amount: 200,
        currency: 'EUR',
      }),
    )

    const { POST } = await import('../../../../src/pages/api/state/reset')
    const response = await POST({
      request: postJson('https://example.test/api/state/reset', { revision: 0 }),
      locals: { principal },
    } as never)

    expect(response.status).toBe(200)
    expect(await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId))).toEqual([])
    expect(await runWithDb(testDb.db, transactionsRepository.listByUser(principal.userId))).toEqual(
      [],
    )
    expect(
      await runWithDb(testDb.db, recurringRulesRepository.listByUser(principal.userId)),
    ).toEqual([])
    expect(
      await runWithDb(testDb.db, pendingMovementsRepository.listByUser(principal.userId)),
    ).toEqual([])
    expect(await runWithDb(testDb.db, wealthRepository.listByUser(principal.userId))).toEqual([])
    expect(
      await runWithDb(testDb.db, contributionsRepository.listByUser(principal.userId)),
    ).toEqual([])
    expect(
      await runWithDb(
        testDb.db,
        transactionsRepository.getTradeDetailByTransaction(principal.userId, investmentTx.id),
      ),
    ).toBeUndefined()
    expect(
      await runWithDb(
        testDb.db,
        wealthRepository.listBalancesBySnapshot(principal.userId, snapshot.id),
      ),
    ).toEqual([])
    expect(
      await runWithDb(
        testDb.db,
        contributionsRepository.listAllocationsByContribution(principal.userId, contribution.id),
      ),
    ).toEqual([])
  })

  it('vacía con las mismas sentencias tenga la cuenta 1 movimiento o 40, sin tocar a otro usuario', async () => {
    const transactionsRepository = await import('../../../../src/db/repositories/transactions')
    const { POST } = await import('../../../../src/pages/api/state/reset')
    const recorder = createStatementRecorder()
    const recorded = createTestDb({ onStatement: recorder.onStatement })
    currentDb = recorded.db
    try {
      const seed = async (email: string, movements: number) => {
        const user = await seedUser(recorded.db, email)
        const account = await runWithDb(
          recorded.db,
          accountsRepository.create(user.id, {
            name: 'Corriente',
            kind: 'cash',
            currency: 'EUR',
            openingBalance: 0,
          }),
        )
        for (let day = 0; day < movements; day += 1) {
          await runWithDb(
            recorded.db,
            transactionsRepository.create(user.id, {
              accountId: account.id,
              type: 'expense',
              date: '2026-09-01',
              amount: -10,
              currency: 'EUR',
            }),
          )
        }
        return user
      }
      const statementsToWipe = async (user: { id: string; email: string }) => {
        recorder.clear()
        const response = await POST({
          request: postJson('https://example.test/api/state/reset', { revision: 0 }),
          locals: { principal: { ...principal, userId: user.id, email: user.email } },
        } as never)
        expect(response.status).toBe(200)
        return recorder.count()
      }
      const other = await seed('other@example.com', 2)
      const small = await statementsToWipe(await seed('small@example.com', 1))
      const large = await statementsToWipe(await seed('large@example.com', 40))

      expect(large).toBe(small)
      expect(
        await runWithDb(recorded.db, transactionsRepository.listByUser(other.id)),
      ).toHaveLength(2)
      expect(await runWithDb(recorded.db, accountsRepository.listByUser(other.id))).toHaveLength(1)
    } finally {
      recorded.close()
    }
  })

  describe('el registro de sincronización', () => {
    const apply = async (commands: unknown[]) => {
      const { applySyncBatch } = await import('../../../../src/lib/server/sync/apply-command')
      return runWithDb(testDb.db, applySyncBatch(principal.userId, commands as never))
    }
    const reset = async () => {
      const { getRevision } = await import('../../../../src/db/repositories/sync')
      const row = await runWithDb(testDb.db, getRevision(principal.userId))
      const { POST } = await import('../../../../src/pages/api/state/reset')
      const response = await POST({
        request: postJson('https://example.test/api/state/reset', {
          revision: row?.revision ?? 0,
        }),
        locals: { principal },
      } as never)
      expect(response.status).toBe(200)
    }
    const createAccount = (name: string) => ({
      commandId: `crear-${name.length}`,
      action: 'create',
      entityType: 'account',
      data: { id: `id-${name.length}`, name, kind: 'cash', currency: 'EUR', openingBalance: 5 },
    })

    it('no guarda nada de lo borrado, y la revisión sigue avanzando', async () => {
      const { revision } = await apply([createAccount('secreto')])

      await reset()

      const syncRepository = await import('../../../../src/db/repositories/sync')
      const stored = JSON.stringify([
        await runWithDb(testDb.db, syncRepository.listChangesByUser(principal.userId)),
        await runWithDb(testDb.db, syncRepository.listCommandsByUser(principal.userId)),
      ])
      expect(stored).not.toContain('secreto')
      expect(
        await runWithDb(testDb.db, syncRepository.listChangesSince(principal.userId, revision)),
      ).toMatchObject([{ revision: revision + 1, entityType: 'reset' }])
    })

    it('conserva el registro de otro usuario', async () => {
      const { applySyncBatch } = await import('../../../../src/lib/server/sync/apply-command')
      const syncRepository = await import('../../../../src/db/repositories/sync')
      const other = await seedUser(testDb.db, 'other-log@example.com')
      await runWithDb(testDb.db, applySyncBatch(other.id, [createAccount('ajena')] as never))
      const log = async () => [
        await runWithDb(testDb.db, syncRepository.listChangesByUser(other.id)),
        await runWithDb(testDb.db, syncRepository.listCommandsByUser(other.id)),
      ]
      const before = await log()

      await reset()

      expect(await log()).toEqual(before)
    })

    it('un comando ya aplicado que se reenvía después no vuelve a aplicarse', async () => {
      await apply([createAccount('vieja')])

      await reset()
      const { results } = await apply([createAccount('vieja')])

      expect(results).toMatchObject([{ status: 'applied', replayed: true, entityId: 'id-5' }])
      expect(await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId))).toEqual(
        [],
      )
    })

    it('el id provisional de un instrumento sigue llevando a su ficha', async () => {
      const marketRepository = await import('../../../../src/db/repositories/market')
      const { assertInstrumentTracked } = await import('../../../../src/db/repositories/shared')
      const catalog = await runWithDb(
        testDb.db,
        marketRepository.createInstrument({
          symbol: 'VWCE',
          market: 'XETRA',
          type: 'etf',
          currency: 'EUR',
        }),
      )
      const { results } = await apply([
        {
          commandId: 'seguir-vwce',
          action: 'create',
          entityType: 'userInstrument',
          data: {
            id: 'ficha',
            instrumentId: 'provisional',
            symbol: 'VWCE',
            market: 'XETRA',
            type: 'etf',
            currency: 'EUR',
          },
        },
      ])
      expect(results).toMatchObject([{ status: 'applied' }])

      await reset()

      expect(await assertInstrumentTracked(testDb.db, principal.userId, 'provisional')).toBe(
        catalog.id,
      )
    })
  })

  it.each([
    ['sin cuerpo', undefined],
    ['sin revisión', {}],
    ['con una que no es un entero', { revision: '0' }],
  ])('%s responde 400 y no borra nada', async (_, body) => {
    await runWithDb(
      testDb.db,
      accountsRepository.create(principal.userId, {
        name: 'Corriente',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 42,
      }),
    )

    const { POST } = await import('../../../../src/pages/api/state/reset')
    const response = await POST({
      request: postJson('https://example.test/api/state/reset', body),
      locals: { principal },
    } as never)

    expect(response.status).toBe(400)
    expect(
      await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId)),
    ).toHaveLength(1)
  })

  it('si vaciar falla a medias, la cuenta sigue como estaba', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await runWithDb(
      testDb.db,
      accountsRepository.create(principal.userId, {
        name: 'Corriente',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 42,
      }),
    )
    testDb.sqlite.exec(
      "CREATE TRIGGER fallo BEFORE INSERT ON sync_changes BEGIN SELECT RAISE(ABORT, 'disco'); END",
    )

    const { POST } = await import('../../../../src/pages/api/state/reset')
    const response = await POST({
      request: postJson('https://example.test/api/state/reset', { revision: 0 }),
      locals: { principal },
    } as never)

    expect(response.status).toBe(500)
    expect(
      await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId)),
    ).toMatchObject([{ name: 'Corriente', openingBalance: 42 }])
  })
})
