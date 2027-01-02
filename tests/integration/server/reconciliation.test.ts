import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import * as accountsRepository from '../../../src/db/repositories/accounts'
import * as integrationsRepository from '../../../src/db/repositories/integrations'
import * as marketRepository from '../../../src/db/repositories/market'
import * as pendingMovementsRepository from '../../../src/db/repositories/pending-movements'
import * as recurringRulesRepository from '../../../src/db/repositories/recurring-rules'
import * as syncRepository from '../../../src/db/repositories/sync'
import * as transactionsRepository from '../../../src/db/repositories/transactions'
import { runWithDb } from '../../../src/db/database'
import {
  fulfilOccurrenceWithParts,
  fulfilOccurrencesWithImports,
  listPendingReconciliationReviews,
  mergeImportedTwin,
  proposeProviderOperation,
  reconcileProviderOperation,
  resolveReconciliationReview,
  type ReconcileOptions,
  type ReconcileProviderOperationInput,
} from '../../../src/lib/server/reconciliation/service'
import { applySyncBatch } from '../../../src/lib/server/sync/apply-command'
import { createTestDb, type TestDatabase } from './setup'
import { seedAccount, seedCategory, seedUser } from './repositories/fixtures'

const PROVIDER = 'broker-falso'

describe('reconciliation service (#662)', () => {
  let testDb: TestDatabase

  beforeEach(() => {
    testDb = createTestDb()
  })

  afterEach(() => {
    testDb.close()
  })

  async function setup() {
    const { db } = testDb
    const user = await seedUser(db)
    const investment = await seedAccount(db, user.id, { name: 'Inversión', kind: 'investment' })
    const category = await seedCategory(db, user.id, { name: 'Inversión', kind: 'investment' })
    const instrument = await runWithDb(
      db,
      marketRepository.createInstrument({
        symbol: 'ABC',
        market: 'XETRA',
        type: 'etf',
        currency: 'EUR',
      }),
    )
    const connection = await runWithDb(
      db,
      integrationsRepository.createConnection(user.id, {
        provider: PROVIDER,
        accountId: investment.id,
      }),
    )
    const createRule = (overrides: Record<string, unknown> = {}) =>
      runWithDb(
        db,
        recurringRulesRepository.create(user.id, {
          name: 'Compra mensual ABC',
          type: 'investment',
          accountId: investment.id,
          destinationAccountId: investment.id,
          categoryId: category.id,
          amount: 100,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-03-01',
          nextRunDate: '2026-03-10',
          instrumentId: instrument.id,
          side: 'buy',
          units: 1,
          unitPrice: 100,
          fee: 1,
          ...overrides,
        }),
      )
    const createOccurrence = (ruleId: string, overrides: Record<string, unknown> = {}) =>
      runWithDb(
        db,
        pendingMovementsRepository.create(user.id, {
          recurringRuleId: ruleId,
          accountId: investment.id,
          destinationAccountId: investment.id,
          categoryId: category.id,
          amount: 100,
          currency: 'EUR',
          dueDate: '2026-03-10',
          type: 'investment',
          description: 'Compra mensual ABC',
          instrumentId: instrument.id,
          side: 'buy',
          units: 1,
          unitPrice: 100,
          fee: 1,
          accountingMonth: 7,
          ...overrides,
        }),
      )
    const operation = (
      overrides: Partial<ReconcileProviderOperationInput> = {},
    ): ReconcileProviderOperationInput => ({
      connectionId: connection.id,
      provider: PROVIDER,
      externalId: 'ext-1',
      executedAt: '2026-03-12T10:00:00.000Z',
      timeZone: 'Europe/Madrid',
      side: 'buy',
      instrumentId: instrument.id,
      symbol: 'ABC',
      quantity: '2',
      unitPrice: '50',
      fee: '1',
      amount: '101',
      currency: 'EUR',
      ...overrides,
    })
    const reconcile = (
      overrides: Partial<ReconcileProviderOperationInput> = {},
      options: ReconcileOptions = {},
    ) => runWithDb(db, reconcileProviderOperation(user.id, operation(overrides), options))
    const propose = (overrides: Partial<ReconcileProviderOperationInput> = {}) =>
      runWithDb(db, proposeProviderOperation(user.id, operation(overrides)))
    const movements = () => runWithDb(db, transactionsRepository.listByUser(user.id))
    const details = async (ids: string[]) =>
      runWithDb(db, transactionsRepository.listTradeDetailsByTransactions(user.id, ids))
    const occurrences = () => runWithDb(db, pendingMovementsRepository.listByUser(user.id))
    const operations = () =>
      runWithDb(db, integrationsRepository.listProviderOperationsByUser(user.id))
    const reviews = () => runWithDb(db, listPendingReconciliationReviews(user.id))
    const resolveReview = (
      operationId: string,
      decision: Parameters<typeof resolveReconciliationReview>[2],
    ) => runWithDb(db, resolveReconciliationReview(user.id, operationId, decision))
    const links = () => runWithDb(db, integrationsRepository.listMovementLinksByUser(user.id))
    const changes = () => runWithDb(db, syncRepository.listChangesSince(user.id, 0))
    return {
      user,
      investment,
      category,
      instrument,
      connection,
      createRule,
      createOccurrence,
      operation,
      reconcile,
      propose,
      movements,
      details,
      occurrences,
      operations,
      reviews,
      resolveReview,
      links,
      changes,
    }
  }

  it('creates one Movement and fulfills the pending occurrence when the operation arrives before confirmation', async () => {
    const scenario = await setup()
    const rule = await scenario.createRule()
    const occurrence = await scenario.createOccurrence(rule.id)

    // A symbol-only record resolves to the canonical Instrument of the catalog.
    const first = await scenario.reconcile({ instrumentId: null, symbol: 'abc' })
    expect(first.outcome).toBe('created')
    expect(first.reason).toBeNull()
    expect(first.operation).toMatchObject({
      connectionId: scenario.connection.id,
      provider: PROVIDER,
      externalId: 'ext-1',
      instrumentId: scenario.instrument.id,
      symbol: 'ABC',
      compatibility: 'compatible',
      compatibilityReason: null,
      version: 1,
    })
    expect(first.link).toMatchObject({
      provider: PROVIDER,
      connectionId: scenario.connection.id,
      providerOperationId: first.operation?.id,
      transactionId: first.movement?.id,
      role: 'origin',
      reason: 'Ocurrencia recurrente',
      confidence: 'high',
      version: 1,
    })
    expect(first.movement).toMatchObject({
      accountId: scenario.investment.id,
      destinationAccountId: scenario.investment.id,
      categoryId: scenario.category.id,
      type: 'investment',
      date: '2026-03-12',
      time: '11:00:00',
      description: 'Compra mensual ABC',
      amount: 101,
      currency: 'EUR',
      declared: false,
      accountingMonth: 7,
      version: 1,
    })
    expect(first.movement?.tradeDetail).toMatchObject({
      instrumentId: scenario.instrument.id,
      side: 'buy',
      units: 2,
      unitPrice: 50,
      fee: 1,
      currency: 'EUR',
    })
    expect(first.occurrence).toMatchObject({
      id: occurrence.id,
      status: 'confirmed',
      transactionId: first.movement?.id,
      version: 2,
      // The occurrence keeps the planned template; the Movement holds real values.
      amount: 100,
      dueDate: '2026-03-10',
    })

    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)
    expect(await scenario.operations()).toHaveLength(1)

    const settledChanges = await scenario.changes()
    expect(settledChanges.map((change) => `${change.entityType}:${change.changeType}`)).toEqual([
      'transaction:create',
      'pendingMovement:update',
      'providerOperation:create',
      'movementLink:create',
    ])
    expect(JSON.parse(settledChanges[0].payload!)).toMatchObject({
      id: first.movement?.id,
      version: 1,
      tradeDetail: { units: 2, unitPrice: 50, fee: 1 },
    })
    expect(JSON.parse(settledChanges[1].payload!)).toMatchObject({
      id: occurrence.id,
      version: 2,
      status: 'confirmed',
      transactionId: first.movement?.id,
    })
    expect(JSON.parse(settledChanges[2].payload!)).toMatchObject({
      id: first.operation?.id,
      version: 1,
    })
    expect(JSON.parse(settledChanges[3].payload!)).toMatchObject({
      id: first.link?.id,
      version: 1,
    })

    // Retry: same decision, no new rows, no new sync changes, same versions.
    const retried = await scenario.reconcile({ instrumentId: null, symbol: 'abc' })
    expect(retried.outcome).toBe('linked')
    expect(retried.operation?.id).toBe(first.operation?.id)
    expect(retried.operation?.version).toBe(1)
    expect(retried.link?.id).toBe(first.link?.id)
    expect(retried.movement?.id).toBe(first.movement?.id)
    expect(retried.movement?.version).toBe(1)
    expect(retried.movementUpdated).toBe(false)
    expect(retried.revision).toBeUndefined()
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)
    expect(await scenario.operations()).toHaveLength(1)
    expect(await scenario.changes()).toHaveLength(settledChanges.length)
    expect((await scenario.occurrences())[0]).toMatchObject({
      status: 'confirmed',
      transactionId: first.movement?.id,
      version: 2,
    })
  })

  it('reuses the Movement of an already confirmed occurrence when the operation arrives afterwards', async () => {
    const scenario = await setup()
    const rule = await scenario.createRule()
    const confirmedMovement = await runWithDb(
      testDb.db,
      transactionsRepository.create(scenario.user.id, {
        accountId: scenario.investment.id,
        categoryId: scenario.category.id,
        destinationAccountId: scenario.investment.id,
        type: 'investment',
        date: '2026-03-09',
        time: '08:00:00',
        description: 'Mi descripción local',
        amount: 95,
        currency: 'EUR',
        declared: true,
        accountingMonth: 7,
        operation: {
          instrumentId: scenario.instrument.id,
          side: 'buy',
          units: 1,
          unitPrice: 94,
          fee: 1,
        },
      }),
    )
    const occurrence = await scenario.createOccurrence(rule.id, {
      status: 'confirmed',
      transactionId: confirmedMovement.id,
      description: 'Plantilla local',
      accountingMonth: 5,
    })

    const result = await scenario.reconcile()
    expect(result.outcome).toBe('linked')
    expect(result.movement?.id).toBe(confirmedMovement.id)
    expect(result.movement?.version).toBe(2)
    expect(result.movementUpdated).toBe(true)
    expect(result.movement).toMatchObject({
      accountId: scenario.investment.id,
      destinationAccountId: scenario.investment.id,
      categoryId: scenario.category.id,
      type: 'investment',
      date: '2026-03-12',
      time: '11:00:00',
      description: 'Mi descripción local',
      amount: 101,
      currency: 'EUR',
      declared: true,
      accountingMonth: 7,
    })
    expect(result.movement?.tradeDetail).toMatchObject({
      instrumentId: scenario.instrument.id,
      side: 'buy',
      units: 2,
      unitPrice: 50,
      fee: 1,
    })
    expect(result.occurrence).toMatchObject({
      id: occurrence.id,
      status: 'confirmed',
      transactionId: confirmedMovement.id,
      version: 1,
      amount: 100,
      description: 'Plantilla local',
      accountingMonth: 5,
    })
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)

    const settledChanges = await scenario.changes()
    expect(settledChanges.map((change) => `${change.entityType}:${change.changeType}`)).toEqual([
      'transaction:update',
      'providerOperation:create',
      'movementLink:create',
    ])
    expect(JSON.parse(settledChanges[0].payload!)).toMatchObject({
      id: confirmedMovement.id,
      version: 2,
      description: 'Mi descripción local',
      tradeDetail: { units: 2, unitPrice: 50, fee: 1 },
    })

    const retried = await scenario.reconcile()
    expect(retried.outcome).toBe('linked')
    expect(retried.movement?.version).toBe(2)
    expect(await scenario.changes()).toHaveLength(settledChanges.length)
  })

  it('matches a fulfilled occurrence by the date of its Movement, however far from the due date', async () => {
    const scenario = await setup()
    const rule = await scenario.createRule()
    const movement = await runWithDb(
      testDb.db,
      transactionsRepository.create(scenario.user.id, {
        accountId: scenario.investment.id,
        categoryId: scenario.category.id,
        destinationAccountId: scenario.investment.id,
        type: 'investment',
        date: '2026-03-12',
        description: 'Compra mensual ABC',
        amount: 101,
        currency: 'EUR',
        operation: {
          instrumentId: scenario.instrument.id,
          side: 'buy',
          units: 2,
          unitPrice: 50,
          fee: 1,
        },
      }),
    )
    await scenario.createOccurrence(rule.id, {
      dueDate: '2026-03-01',
      status: 'confirmed',
      transactionId: movement.id,
    })

    const result = await scenario.reconcile()
    expect(result.outcome).toBe('linked')
    expect(result.movement?.id).toBe(movement.id)
    expect(await scenario.movements()).toHaveLength(1)
  })

  it('corrects a linked operation only in provider fields, preserving local metadata and never duplicating the Movement', async () => {
    const scenario = await setup()
    const rule = await scenario.createRule()
    const confirmedMovement = await runWithDb(
      testDb.db,
      transactionsRepository.create(scenario.user.id, {
        accountId: scenario.investment.id,
        categoryId: scenario.category.id,
        destinationAccountId: scenario.investment.id,
        type: 'investment',
        date: '2026-03-09',
        description: 'Descripción local que manda',
        amount: 95,
        currency: 'EUR',
        declared: true,
        accountingMonth: 7,
        operation: {
          instrumentId: scenario.instrument.id,
          side: 'buy',
          units: 1,
          unitPrice: 94,
          fee: 1,
        },
      }),
    )
    const occurrence = await scenario.createOccurrence(rule.id, {
      status: 'confirmed',
      transactionId: confirmedMovement.id,
    })
    await scenario.reconcile()
    expect((await scenario.movements())[0].version).toBe(2)

    const otherInstrument = await runWithDb(
      testDb.db,
      marketRepository.createInstrument({
        symbol: 'DEF',
        market: 'XETRA',
        type: 'etf',
        currency: 'EUR',
      }),
    )
    const corrected = await scenario.reconcile({
      executedAt: '2026-03-11T09:30:00.000Z',
      instrumentId: otherInstrument.id,
      symbol: 'DEF',
      quantity: '3',
      unitPrice: '50',
      fee: '1.5',
      amount: '151.5',
    })
    expect(corrected.outcome).toBe('linked')
    expect(corrected.movementUpdated).toBe(true)
    expect(corrected.movement?.id).toBe(confirmedMovement.id)
    expect(corrected.movement?.version).toBe(3)
    expect(corrected.movement).toMatchObject({
      accountId: scenario.investment.id,
      destinationAccountId: scenario.investment.id,
      categoryId: scenario.category.id,
      description: 'Descripción local que manda',
      declared: true,
      accountingMonth: 7,
      date: '2026-03-11',
      time: '10:30:00',
      amount: 151.5,
      currency: 'EUR',
    })
    // Instrument is local metadata: the provider correction does not replace it.
    expect(corrected.movement?.tradeDetail).toMatchObject({
      instrumentId: scenario.instrument.id,
      side: 'buy',
      units: 3,
      unitPrice: 50,
      fee: 1.5,
    })
    expect(corrected.operation).toMatchObject({
      externalId: 'ext-1',
      instrumentId: otherInstrument.id,
      symbol: 'DEF',
      quantity: '3',
      unitPrice: '50',
      fee: '1.5',
      amount: '151.5',
      compatibility: 'compatible',
      version: 2,
    })
    expect(corrected.link?.id).toBe((await scenario.links())[0].id)
    expect(corrected.link?.version).toBe(1)
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)
    expect((await scenario.occurrences())[0]).toMatchObject({
      id: occurrence.id,
      status: 'confirmed',
      transactionId: confirmedMovement.id,
      version: 1,
    })

    const changesAfterCorrection = await scenario.changes()
    expect(
      changesAfterCorrection.slice(-2).map((change) => `${change.entityType}:${change.changeType}`),
    ).toEqual(['transaction:update', 'providerOperation:update'])

    // Reapplying the correction is idempotent.
    const repeated = await scenario.reconcile({
      executedAt: '2026-03-11T09:30:00.000Z',
      instrumentId: otherInstrument.id,
      symbol: 'DEF',
      quantity: '3',
      unitPrice: '50',
      fee: '1.5',
      amount: '151.5',
    })
    expect(repeated.outcome).toBe('linked')
    expect(repeated.movement?.version).toBe(3)
    expect(repeated.operation?.version).toBe(2)
    expect(repeated.movementUpdated).toBe(false)
    expect(await scenario.changes()).toHaveLength(changesAfterCorrection.length)
  })

  it('moves an incompatible correction to review without breaking the link or touching the Movement', async () => {
    const scenario = await setup()
    const rule = await scenario.createRule()
    const occurrence = await scenario.createOccurrence(rule.id)
    const first = await scenario.reconcile()
    const movementBefore = (await scenario.movements())[0]
    const occurrenceBefore = (await scenario.occurrences())[0]
    expect(first.outcome).toBe('created')

    const correctedInput = {
      quantity: '4',
      unitPrice: '60',
      fee: '2',
      amount: '242',
      compatibility: 'incompatible' as const,
      compatibilityReason: 'Tipo de operación no soportado por el contrato.',
    }
    const reviewed = await scenario.reconcile(correctedInput)
    expect(reviewed.outcome).toBe('review')
    expect(reviewed.reason).toBe('Tipo de operación no soportado por el contrato.')
    expect(reviewed.operation).toMatchObject({
      id: first.operation?.id,
      compatibility: 'pending_review',
      compatibilityReason: 'Tipo de operación no soportado por el contrato.',
      quantity: '4',
      amount: '242',
      version: 2,
    })
    expect(reviewed.link?.id).toBe(first.link?.id)
    expect(reviewed.movement?.id).toBe(first.movement?.id)
    expect(reviewed.movement?.version).toBe(movementBefore.version)
    expect(reviewed.movement).toMatchObject({
      amount: movementBefore.amount,
      date: movementBefore.date,
      description: movementBefore.description,
    })
    expect(reviewed.movement?.tradeDetail).toMatchObject({
      instrumentId: scenario.instrument.id,
      units: 2,
      unitPrice: 50,
      fee: 1,
    })
    expect((await scenario.occurrences())[0]).toMatchObject({
      id: occurrence.id,
      status: occurrenceBefore.status,
      transactionId: movementBefore.id,
      version: occurrenceBefore.version,
    })
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)

    const changesAfterReview = await scenario.changes()
    expect(
      changesAfterReview.slice(-1).map((change) => `${change.entityType}:${change.changeType}`),
    ).toEqual(['providerOperation:update'])

    // Retrying the same incompatible correction does not write again.
    const retried = await scenario.reconcile(correctedInput)
    expect(retried.outcome).toBe('review')
    expect(retried.operation).toMatchObject({
      compatibility: 'pending_review',
      version: 2,
    })
    expect(retried.revision).toBeUndefined()
    expect(await scenario.changes()).toHaveLength(changesAfterReview.length)
    expect(await scenario.movements()).toHaveLength(1)
    expect((await scenario.movements())[0].version).toBe(movementBefore.version)
  })

  describe('a linked record in review', () => {
    // What Bitvavo sends once it no longer accepts an operation: identity, instant and reason.
    const withdrawn = {
      timeZone: null,
      side: null,
      instrumentId: null,
      symbol: null,
      quantity: null,
      unitPrice: null,
      fee: null,
      amount: null,
      currency: null,
      compatibility: 'incompatible' as const,
      compatibilityReason: 'Precio y comisión deben estar en EUR.',
    }

    async function linkedInReview(correction: Partial<ReconcileProviderOperationInput>) {
      const scenario = await setup()
      const created = await scenario.reconcile()
      expect(await scenario.propose(correction)).toMatchObject({ suggestion: 'review' })
      const review = await scenario.reconcile(correction)
      expect(review.outcome).toBe('review')
      return {
        ...scenario,
        operationId: created.operation!.id,
        movement: (await scenario.movements())[0],
      }
    }

    it('leaves the inbox when the person keeps its Movement, and later syncs respect it', async () => {
      const scenario = await linkedInReview(withdrawn)
      expect(await scenario.reviews()).toMatchObject([
        { linkedMovement: { transactionId: scenario.movement.id, amount: 101 }, proposals: [] },
      ])

      const keep = { kind: 'linkMovement' as const, transactionId: scenario.movement.id }
      const kept = await scenario.resolveReview(scenario.operationId, keep)
      expect(kept).toMatchObject({ outcome: 'linked', movementUpdated: false })
      expect(await scenario.reviews()).toEqual([])
      expect((await scenario.changes()).at(-1)).toMatchObject({
        entityType: 'providerOperation',
        changeType: 'update',
      })

      // The same decision again and the same provider answer write nothing.
      const settled = (await scenario.changes()).length
      expect((await scenario.resolveReview(scenario.operationId, keep)).outcome).toBe('linked')
      expect((await scenario.propose(withdrawn)).suggestion).toBe('linked')
      expect((await scenario.reconcile(withdrawn)).outcome).toBe('linked')
      expect(await scenario.reviews()).toEqual([])
      expect(await scenario.changes()).toHaveLength(settled)
      expect(await scenario.movements()).toEqual([scenario.movement])
      expect(await scenario.links()).toHaveLength(1)
    })

    it('rejects another link and stays in review with its Movement untouched', async () => {
      const scenario = await linkedInReview(withdrawn)
      const other = await runWithDb(
        testDb.db,
        transactionsRepository.create(scenario.user.id, {
          accountId: scenario.investment.id,
          categoryId: scenario.category.id,
          destinationAccountId: scenario.investment.id,
          type: 'investment',
          date: '2026-03-12',
          description: 'Compra manual',
          amount: 101,
          currency: 'EUR',
          operation: {
            instrumentId: scenario.instrument.id,
            side: 'buy',
            units: 2,
            unitPrice: 50,
            fee: 1,
          },
        }),
      )

      await expect(
        scenario.resolveReview(scenario.operationId, {
          kind: 'linkMovement',
          transactionId: other.id,
        }),
      ).rejects.toThrow('El registro externo ya está vinculado a otro movimiento.')
      expect(await scenario.reviews()).toHaveLength(1)
      expect(await scenario.links()).toMatchObject([{ transactionId: scenario.movement.id }])
      expect(await scenario.movements()).toHaveLength(2)
    })

    it('leaves the inbox when the provider accepts the same values again, and applies them', async () => {
      const corrected = { quantity: '4', unitPrice: '60', fee: '2', amount: '242' }
      const scenario = await linkedInReview({
        ...corrected,
        compatibility: 'incompatible',
        compatibilityReason: 'Tipo de operación no soportado por el contrato.',
      })

      expect((await scenario.propose(corrected)).suggestion).toBe('linked')
      const accepted = await scenario.reconcile(corrected)
      expect(accepted).toMatchObject({
        outcome: 'linked',
        movementUpdated: true,
        operation: { compatibility: 'compatible', compatibilityReason: null },
        movement: { id: scenario.movement.id, amount: 242 },
      })
      expect(await scenario.reviews()).toEqual([])
      const settled = (await scenario.changes()).length
      expect((await scenario.reconcile(corrected)).movementUpdated).toBe(false)
      expect(await scenario.changes()).toHaveLength(settled)
      expect(await scenario.movements()).toHaveLength(1)
    })

    it('returns to the inbox when the provider changes the operation after keeping its Movement', async () => {
      const scenario = await linkedInReview(withdrawn)
      await scenario.resolveReview(scenario.operationId, {
        kind: 'linkMovement',
        transactionId: scenario.movement.id,
      })

      const changed = { ...withdrawn, compatibilityReason: 'Tipo de operación no soportado.' }
      expect((await scenario.propose(changed)).suggestion).toBe('review')
      expect((await scenario.reconcile(changed)).outcome).toBe('review')
      expect(await scenario.reviews()).toMatchObject([{ reason: changed.compatibilityReason }])
    })
  })

  it('proposes a manual Movement for review, never auto-links it, and links explicitly preserving local metadata', async () => {
    const scenario = await setup()
    const manual = await runWithDb(
      testDb.db,
      transactionsRepository.create(scenario.user.id, {
        accountId: scenario.investment.id,
        categoryId: scenario.category.id,
        destinationAccountId: scenario.investment.id,
        type: 'investment',
        date: '2026-03-12',
        time: '09:00:00',
        description: 'Compra manual con notas',
        amount: 100.99,
        currency: 'EUR',
        declared: true,
        accountingMonth: 5,
        operation: {
          instrumentId: scenario.instrument.id,
          side: 'buy',
          units: 1,
          unitPrice: 125,
          fee: 1.24,
          // Noted in dollars: the provider's record, in euros, replaces it whole (#694).
          exchange: { currency: 'USD', rate: 0.8, shownIn: 'operation' },
        },
      }),
    )

    const proposed = await scenario.propose()
    expect(proposed.outcome).toBe('proposal')
    expect(proposed.suggestion).toBe('review')
    expect(proposed.proposals).toEqual([
      expect.objectContaining({
        kind: 'manualMovement',
        transactionId: manual.id,
        id: manual.id,
        accountId: scenario.investment.id,
        instrumentId: scenario.instrument.id,
        side: 'buy',
      }),
    ])
    expect(await scenario.operations()).toEqual([])
    expect(await scenario.links()).toEqual([])
    expect(await scenario.changes()).toEqual([])

    const reviewed = await scenario.reconcile()
    expect(reviewed.outcome).toBe('review')
    expect(reviewed.reason).toMatch(/movimiento manual/i)
    expect(reviewed.proposals.map((proposal) => proposal.id)).toEqual([manual.id])
    expect(reviewed.operation).toMatchObject({
      compatibility: 'pending_review',
      compatibilityReason: reviewed.reason,
      version: 1,
    })
    expect(await scenario.movements()).toHaveLength(1)
    expect((await scenario.movements())[0].version).toBe(1)
    expect(await scenario.links()).toEqual([])
    const changesAfterReview = await scenario.changes()
    expect(changesAfterReview.map((change) => `${change.entityType}:${change.changeType}`)).toEqual(
      ['providerOperation:create'],
    )

    const retried = await scenario.reconcile()
    expect(retried.outcome).toBe('review')
    expect(retried.revision).toBeUndefined()
    expect(await scenario.changes()).toHaveLength(changesAfterReview.length)

    const linked = await scenario.reconcile(
      {},
      { decision: { kind: 'linkMovement', transactionId: manual.id } },
    )
    expect(linked.outcome).toBe('linked')
    expect(linked.movement?.id).toBe(manual.id)
    expect(linked.movement?.version).toBe(2)
    expect(linked.movementUpdated).toBe(true)
    expect(linked.movement).toMatchObject({
      accountId: scenario.investment.id,
      destinationAccountId: scenario.investment.id,
      categoryId: scenario.category.id,
      date: '2026-03-12',
      time: '11:00:00',
      description: 'Compra manual con notas',
      amount: 101,
      currency: 'EUR',
      declared: true,
      accountingMonth: 5,
    })
    expect(linked.movement?.tradeDetail).toMatchObject({
      instrumentId: scenario.instrument.id,
      side: 'buy',
      units: 2,
      unitPrice: 50,
      fee: 1,
      currency: 'EUR',
    })
    expect(linked.movement?.tradeDetail).not.toHaveProperty('exchange')
    expect(linked.operation).toMatchObject({
      id: reviewed.operation?.id,
      compatibility: 'compatible',
      compatibilityReason: null,
      version: 2,
    })
    expect(linked.link).toMatchObject({
      providerOperationId: linked.operation?.id,
      transactionId: manual.id,
      role: 'origin',
      reason: 'Movimiento manual (resolución explícita)',
      confidence: 'explicit',
      version: 1,
    })
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)
    const settledChanges = await scenario.changes()
    expect(
      settledChanges.slice(-3).map((change) => `${change.entityType}:${change.changeType}`),
    ).toEqual(['transaction:update', 'providerOperation:update', 'movementLink:create'])

    const repeated = await scenario.reconcile(
      {},
      { decision: { kind: 'linkMovement', transactionId: manual.id } },
    )
    expect(repeated.outcome).toBe('linked')
    expect(repeated.movement?.version).toBe(2)
    expect(repeated.operation?.version).toBe(2)
    expect(repeated.movementUpdated).toBe(false)
    expect(await scenario.changes()).toHaveLength(settledChanges.length)
  })

  describe('a Movement written by hand after its record was imported', () => {
    async function writtenAfter(
      scenario: Awaited<ReturnType<typeof setup>>,
      description = 'Con notas',
    ) {
      return runWithDb(
        testDb.db,
        transactionsRepository.create(scenario.user.id, {
          accountId: scenario.investment.id,
          categoryId: scenario.category.id,
          destinationAccountId: scenario.investment.id,
          type: 'investment',
          date: '2026-03-12',
          description,
          amount: 100.99,
          currency: 'EUR',
          operation: {
            instrumentId: scenario.instrument.id,
            side: 'buy',
            units: 1,
            unitPrice: 99.99,
            fee: 1,
          },
        }),
      )
    }
    const merge = (userId: string, operationId: string, movementId: string) =>
      runWithDb(testDb.db, mergeImportedTwin(userId, operationId, movementId))

    it('stays alone with its notes and the figures of the record, however many times it is said', async () => {
      const scenario = await setup()
      const { operation, movement: imported } = await scenario.reconcile()
      const byHand = await writtenAfter(scenario)

      await merge(scenario.user.id, operation!.id, byHand.id)
      const settled = await scenario.changes()
      await merge(scenario.user.id, operation!.id, byHand.id)
      expect((await scenario.reconcile()).outcome).toBe('linked')

      expect(await scenario.movements()).toMatchObject([
        {
          id: byHand.id,
          description: 'Con notas',
          categoryId: scenario.category.id,
          amount: 101,
          time: '11:00:00',
        },
      ])
      expect((await scenario.details([byHand.id])).get(byHand.id)).toMatchObject({
        units: 2,
        unitPrice: 50,
      })
      expect(await scenario.links()).toMatchObject([
        { transactionId: byHand.id, reason: 'Movimiento manual (resolución explícita)' },
      ])
      expect(await scenario.changes()).toEqual(settled)
      expect(settled.slice(-3)).toMatchObject([
        { entityType: 'movementLink', changeType: 'update' },
        { entityType: 'transaction', changeType: 'update', entityId: byHand.id },
        { entityType: 'transaction', changeType: 'remove', entityId: imported!.id },
      ])
    })

    it('gives way to the imported one when that fulfilled a recurring occurrence', async () => {
      const scenario = await setup()
      const rule = await scenario.createRule()
      await scenario.createOccurrence(rule.id)
      const { operation, movement: imported } = await scenario.reconcile()
      const byHand = await writtenAfter(scenario)

      await merge(scenario.user.id, operation!.id, byHand.id)
      await merge(scenario.user.id, operation!.id, byHand.id)

      expect(await scenario.movements()).toMatchObject([
        { id: imported!.id, description: 'Con notas', accountingMonth: 7, amount: 101 },
      ])
      expect(await scenario.occurrences()).toMatchObject([
        { status: 'confirmed', transactionId: imported!.id },
      ])
    })

    it('never removes another one written by hand that the record was already linked to', async () => {
      const scenario = await setup()
      const { operation, movement: imported } = await scenario.reconcile()
      await runWithDb(
        testDb.db,
        transactionsRepository.update(scenario.user.id, imported!.id, { declared: true }),
      )
      const first = await writtenAfter(scenario)
      const second = await writtenAfter(scenario)
      await merge(scenario.user.id, operation!.id, first.id)
      await expect(merge(scenario.user.id, operation!.id, second.id)).rejects.toThrow(
        'El movimiento ya no coincide con el importado.',
      )
      const stored = await scenario.movements()
      expect(stored.map(({ id }) => id).sort()).toEqual([first.id, second.id].sort())
      // What the person had put on the imported one is kept too.
      expect(stored.find(({ id }) => id === first.id)?.declared).toBe(true)
    })

    it('keeps the note of the imported one when nothing was noted by hand', async () => {
      const scenario = await setup()
      const { operation, movement: imported } = await scenario.reconcile()
      await runWithDb(
        testDb.db,
        transactionsRepository.update(scenario.user.id, imported!.id, { description: 'Mi nota' }),
      )
      const byHand = await writtenAfter(scenario, 'Compra 1 ABC')
      await merge(scenario.user.id, operation!.id, byHand.id)
      expect(await scenario.movements()).toMatchObject([{ id: byHand.id, description: 'Mi nota' }])
    })

    it('keeps a note that only looks like the automatic description', async () => {
      const scenario = await setup()
      const { operation } = await scenario.reconcile()
      const byHand = await writtenAfter(scenario, 'Compra 3 acciones')
      await merge(scenario.user.id, operation!.id, byHand.id)
      expect(await scenario.movements()).toMatchObject([{ description: 'Compra 3 acciones' }])
    })

    it('is not merged once it no longer matches', async () => {
      const scenario = await setup()
      const { operation } = await scenario.reconcile()
      const byHand = await writtenAfter(scenario)
      await runWithDb(
        testDb.db,
        transactionsRepository.update(scenario.user.id, byHand.id, { date: '2026-03-13' }),
      )
      await expect(merge(scenario.user.id, operation!.id, byHand.id)).rejects.toThrow(
        'El movimiento ya no coincide con el importado.',
      )
      expect(await scenario.movements()).toHaveLength(2)
    })

    it('is not asked about when the person had already chosen a new Movement for the record', async () => {
      const scenario = await setup()
      const byHand = await writtenAfter(scenario)
      const { operation } = await scenario.reconcile()
      await scenario.resolveReview(operation!.id, { kind: 'create' })
      const stored = await scenario.movements()
      expect(stored).toHaveLength(2)
      expect(stored.find(({ id }) => id === byHand.id)?.notImported).toBe(true)
    })
  })

  describe('a record in review whose manual candidate the person deletes', () => {
    async function inReview(overrides: Partial<ReconcileProviderOperationInput> = {}) {
      const scenario = await setup()
      const writeByHand = (id: string) =>
        runWithDb(
          testDb.db,
          transactionsRepository.create(scenario.user.id, {
            id,
            accountId: scenario.investment.id,
            destinationAccountId: scenario.investment.id,
            type: 'investment',
            date: '2026-03-12',
            description: id,
            amount: 101,
            currency: 'EUR',
            operation: {
              instrumentId: scenario.instrument.id,
              side: 'buy',
              units: 2,
              unitPrice: 50,
              fee: 1,
            },
          }),
        )
      const remove = async (id: string) => {
        const { results } = await runWithDb(
          testDb.db,
          applySyncBatch(scenario.user.id, [
            {
              commandId: `remove-${id}`,
              action: 'remove',
              entityType: 'transaction',
              entityId: id,
              baseVersion: 1,
            },
          ]),
        )
        expect(results).toMatchObject([{ status: 'applied' }])
      }
      await writeByHand('a-mano')
      await writeByHand('otro-a-mano')
      expect((await scenario.reconcile(overrides)).outcome).toBe('review')
      return { ...scenario, remove }
    }

    it('is imported once nothing is left to compare it with', async () => {
      const scenario = await inReview()

      await scenario.remove('a-mano')
      expect(await scenario.reviews()).toMatchObject([
        { proposals: [{ transactionId: 'otro-a-mano' }] },
      ])

      await scenario.remove('otro-a-mano')
      expect(await scenario.reviews()).toEqual([])
      const [imported, ...rest] = await scenario.movements()
      expect(rest).toEqual([])
      expect(imported).toMatchObject({ amount: 101, date: '2026-03-12' })
      expect(await scenario.links()).toMatchObject([
        { transactionId: imported.id, reason: 'Importación' },
      ])
    })

    it('stays in review when the provider had left it there', async () => {
      const compatibilityReason = 'Comisión en otra moneda.'
      const scenario = await inReview({ compatibility: 'pending_review', compatibilityReason })

      await scenario.remove('a-mano')
      await scenario.remove('otro-a-mano')

      expect(await scenario.movements()).toEqual([])
      expect(await scenario.reviews()).toMatchObject([
        { reason: compatibilityReason, proposals: [] },
      ])
    })
  })

  it('sends multiple occurrence candidates to review without creating a Movement', async () => {
    const scenario = await setup()
    const firstRule = await scenario.createRule({ name: 'Compra A' })
    const secondRule = await scenario.createRule({ name: 'Compra B' })
    const firstOccurrence = await scenario.createOccurrence(firstRule.id)
    const secondOccurrence = await scenario.createOccurrence(secondRule.id, {
      dueDate: '2026-03-11',
    })

    const result = await scenario.reconcile()
    expect(result.outcome).toBe('review')
    expect(result.reason).toMatch(/varios candidatos/i)
    expect(result.proposals.map((proposal) => proposal.id)).toEqual([
      firstOccurrence.id,
      secondOccurrence.id,
    ])
    expect(result.operation).toMatchObject({
      compatibility: 'pending_review',
      compatibilityReason: result.reason,
      version: 1,
    })
    expect(await scenario.movements()).toEqual([])
    expect(await scenario.links()).toEqual([])
    expect((await scenario.occurrences()).every((item) => item.status === 'pending')).toBe(true)
    expect(
      (await scenario.changes()).map((change) => `${change.entityType}:${change.changeType}`),
    ).toEqual(['providerOperation:create'])
  })

  it('routes a second external record matching an already linked occurrence to review without duplicating the Movement', async () => {
    const scenario = await setup()
    const rule = await scenario.createRule()
    await scenario.createOccurrence(rule.id)
    const first = await scenario.reconcile()
    expect(first.outcome).toBe('created')

    const second = await scenario.reconcile({ externalId: 'ext-2' })
    expect(second.outcome).toBe('review')
    expect(second.reason).toMatch(/ya está vinculado a otro registro externo/i)
    expect(second.operation).toMatchObject({
      externalId: 'ext-2',
      compatibility: 'pending_review',
      compatibilityReason: second.reason,
      version: 1,
    })
    expect(second.link).toBeUndefined()
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)
    expect((await scenario.occurrences())[0]).toMatchObject({
      status: 'confirmed',
      transactionId: first.movement?.id,
    })
  })

  it('stores incompatible records with status and reason and leaves them untouched on retry', async () => {
    const scenario = await setup()
    const incompatible = await scenario.reconcile({
      externalId: 'ext-incompatible',
      executedAt: null,
      timeZone: null,
      side: null,
      instrumentId: null,
      symbol: null,
      quantity: null,
      unitPrice: null,
      fee: null,
      amount: null,
      currency: null,
      compatibility: 'incompatible',
      compatibilityReason: 'Operación no soportada por el contrato.',
    })
    expect(incompatible.outcome).toBe('incompatible')
    expect(incompatible.reason).toBe('Operación no soportada por el contrato.')
    expect(incompatible.operation).toMatchObject({
      externalId: 'ext-incompatible',
      compatibility: 'incompatible',
      compatibilityReason: 'Operación no soportada por el contrato.',
      executedAt: null,
      version: 1,
    })
    expect(await scenario.movements()).toEqual([])
    expect(await scenario.links()).toEqual([])
    const changesAfterFirst = await scenario.changes()
    expect(changesAfterFirst.map((change) => `${change.entityType}:${change.changeType}`)).toEqual([
      'providerOperation:create',
    ])

    const retried = await scenario.reconcile({
      externalId: 'ext-incompatible',
      executedAt: null,
      timeZone: null,
      side: null,
      instrumentId: null,
      symbol: null,
      quantity: null,
      unitPrice: null,
      fee: null,
      amount: null,
      currency: null,
      compatibility: 'incompatible',
      compatibilityReason: 'Operación no soportada por el contrato.',
    })
    expect(retried.outcome).toBe('incompatible')
    expect(retried.revision).toBeUndefined()
    expect(await scenario.changes()).toHaveLength(changesAfterFirst.length)
    expect(await scenario.operations()).toHaveLength(1)

    // Structurally incomplete records are stored with status/reason too.
    const missingAmount = await scenario.reconcile({
      externalId: 'ext-missing-amount',
      amount: null,
    })
    expect(missingAmount.outcome).toBe('incompatible')
    expect(missingAmount.reason).toMatch(/importe/i)
    expect(missingAmount.operation).toMatchObject({
      externalId: 'ext-missing-amount',
      compatibility: 'incompatible',
      compatibilityReason: missingAmount.reason,
      amount: null,
      version: 1,
    })
    expect(await scenario.movements()).toEqual([])
    expect(await scenario.links()).toEqual([])
  })

  it('re-evaluates a record left out for lack of an investment account once the account exists', async () => {
    const scenario = await setup()
    // A cash connection and no investment account: nowhere to register the purchase.
    await runWithDb(
      testDb.db,
      accountsRepository.update(scenario.user.id, scenario.investment.id, { kind: 'cash' }),
    )
    const withoutAccount = await scenario.propose()
    expect(withoutAccount.suggestion).toBe('incompatible')
    const skipped = await scenario.reconcile()
    expect(skipped.outcome).toBe('incompatible')
    expect(skipped.reason).toBe(withoutAccount.reason)

    // Still no account: the retry says the same and writes nothing.
    const changesWhileSkipped = (await scenario.changes()).length
    expect((await scenario.reconcile()).outcome).toBe('incompatible')
    expect(await scenario.changes()).toHaveLength(changesWhileSkipped)

    const account = await seedAccount(testDb.db, scenario.user.id, {
      name: 'Cripto',
      kind: 'investment',
    })
    expect((await scenario.propose()).suggestion).toBe('create')
    const retried = await scenario.reconcile()
    expect(retried.outcome).toBe('created')
    expect(retried.operation).toMatchObject({
      id: skipped.operation?.id,
      compatibility: 'compatible',
      compatibilityReason: null,
    })
    expect(retried.movement).toMatchObject({ destinationAccountId: account.id, amount: 101 })

    expect((await scenario.propose()).suggestion).toBe('linked')
    expect((await scenario.reconcile()).outcome).toBe('linked')
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)
  })

  it('keeps a record the provider declares incompatible out even when every local cause is solved', async () => {
    const scenario = await setup()
    const declared = {
      compatibility: 'incompatible' as const,
      compatibilityReason: 'Operación no soportada por el contrato.',
    }
    await scenario.reconcile(declared)
    const settled = (await scenario.changes()).length

    expect(await scenario.propose(declared)).toMatchObject({
      suggestion: 'incompatible',
      reason: declared.compatibilityReason,
    })
    expect(await scenario.reconcile(declared)).toMatchObject({
      outcome: 'incompatible',
      reason: declared.compatibilityReason,
    })
    expect(await scenario.changes()).toHaveLength(settled)
    expect(await scenario.movements()).toEqual([])
  })

  describe('what the preview announces is what the automatic import does', () => {
    type Scenario = Awaited<ReturnType<typeof setup>>
    type Reading = Partial<ReconcileProviderOperationInput>

    async function writeByHand(scenario: Scenario) {
      return runWithDb(
        testDb.db,
        transactionsRepository.create(scenario.user.id, {
          accountId: scenario.investment.id,
          destinationAccountId: scenario.investment.id,
          type: 'investment',
          date: '2026-03-12',
          description: 'A mano',
          amount: 101,
          currency: 'EUR',
          operation: {
            instrumentId: scenario.instrument.id,
            side: 'buy',
            units: 2,
            unitPrice: 50,
            fee: 1,
          },
        }),
      )
    }

    const cases: {
      name: string
      prepare?: (scenario: Scenario) => Promise<unknown>
      reading?: Reading
      announced: string
      done: string
      reason?: string
    }[] = [
      {
        name: 'a planned purchase is fulfilled',
        prepare: async (scenario) => scenario.createOccurrence((await scenario.createRule()).id),
        announced: 'link_occurrence',
        done: 'created',
      },
      {
        name: 'a planned purchase another record took is reviewed',
        prepare: async (scenario) => {
          await scenario.createOccurrence((await scenario.createRule()).id)
          await scenario.reconcile({ externalId: 'ext-otro' })
        },
        announced: 'review',
        done: 'review',
        reason: 'El movimiento de la ocurrencia ya está vinculado a otro registro externo.',
      },
      {
        name: 'a planned purchase without its investment account is reviewed',
        prepare: async (scenario) => {
          await scenario.createOccurrence((await scenario.createRule()).id)
          // The repositories refuse it now: the ones saved before are still in the database.
          testDb.sqlite.prepare('UPDATE pending_movements SET destination_account_id = NULL').run()
        },
        announced: 'review',
        done: 'review',
        reason: 'La ocurrencia no tiene una plantilla completa para crear el movimiento.',
      },
      {
        name: 'a record in review keeps its reason though its candidate is gone',
        prepare: async (scenario) => {
          const byHand = await writeByHand(scenario)
          await scenario.reconcile()
          await runWithDb(testDb.db, transactionsRepository.remove(scenario.user.id, byHand.id))
        },
        announced: 'review',
        done: 'review',
        reason: 'Coincide con un movimiento manual sin vínculo externo.',
      },
      {
        name: 'a record in review is evaluated again once the provider corrects it',
        prepare: async (scenario) => {
          await writeByHand(scenario)
          await scenario.reconcile()
        },
        reading: { quantity: '4', amount: '201' },
        announced: 'create',
        done: 'created',
      },
      {
        name: 'a correction of a linked record is applied to its Movement',
        prepare: (scenario) => scenario.reconcile(),
        reading: { quantity: '4', amount: '201' },
        announced: 'linked',
        done: 'linked',
      },
      {
        name: 'a symbol out of the catalog is left out',
        reading: { instrumentId: null, symbol: 'XYZ' },
        announced: 'incompatible',
        done: 'incompatible',
        reason: 'No hay un Instrumento del catálogo para el símbolo «XYZ».',
      },
    ]

    it.each(cases)('$name', async ({ prepare, reading, announced, done, reason = null }) => {
      const scenario = await setup()
      await prepare?.(scenario)
      const settled = await scenario.changes()

      const preview = await scenario.propose(reading)
      expect(preview).toMatchObject({ outcome: 'proposal', suggestion: announced, reason })
      expect(await scenario.changes()).toEqual(settled)

      const imported = await scenario.reconcile(reading)
      expect(imported).toMatchObject({ outcome: done, reason })
      if (done === 'review') expect(imported.proposals).toEqual(preview.proposals)
    })

    it('except that only the import refuses a record whose linked Movement is missing', async () => {
      const scenario = await setup()
      const { link } = await scenario.reconcile()
      // The foreign key prevents it: only a database damaged from outside gets here.
      testDb.sqlite.pragma('foreign_keys = OFF')
      testDb.sqlite.prepare('DELETE FROM transactions').run()

      const preview = await scenario.propose()
      expect(preview).toMatchObject({ suggestion: 'linked', reason: null, link: { id: link!.id } })
      expect(preview.movement).toBeUndefined()
      await expect(scenario.reconcile()).rejects.toThrow('El movimiento vinculado ya no existe.')
    })

    it('except that only the import refuses figures too large to store', async () => {
      const scenario = await setup()
      const reading = { quantity: '1e400' }

      expect(await scenario.propose(reading)).toMatchObject({ suggestion: 'create', reason: null })
      await expect(scenario.reconcile(reading)).rejects.toThrow(
        'Los valores de la operación están fuera de rango.',
      )
      expect(await scenario.operations()).toEqual([])
    })
  })

  it('rolls back the whole batch on a write failure and completes idempotently on retry', async () => {
    const scenario = await setup()
    const rule = await scenario.createRule()
    const occurrence = await scenario.createOccurrence(rule.id)
    testDb.sqlite.exec(
      "CREATE TRIGGER fail_reconciliation_link BEFORE INSERT ON movement_links BEGIN SELECT RAISE(ABORT, 'simulated reconciliation failure'); END",
    )

    await expect(scenario.reconcile()).rejects.toThrow(/movement_links/)
    expect(await scenario.operations()).toEqual([])
    expect(await scenario.movements()).toEqual([])
    expect(await scenario.links()).toEqual([])
    expect(await scenario.changes()).toEqual([])
    expect(await scenario.occurrences()).toEqual([
      expect.objectContaining({
        id: occurrence.id,
        status: 'pending',
        transactionId: null,
        version: 1,
      }),
    ])

    testDb.sqlite.exec('DROP TRIGGER fail_reconciliation_link')
    const recovered = await scenario.reconcile()
    expect(recovered.outcome).toBe('created')
    expect(await scenario.operations()).toHaveLength(1)
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)
    expect(await scenario.changes()).toHaveLength(4)
    expect((await scenario.occurrences())[0]).toMatchObject({
      status: 'confirmed',
      transactionId: recovered.movement?.id,
      version: 2,
    })
  })

  it('lists a pending review with its recurring occurrence candidates and resolves one into a single Movement', async () => {
    const scenario = await setup()
    const firstRule = await scenario.createRule({ name: 'Compra A' })
    const secondRule = await scenario.createRule({ name: 'Compra B' })
    const firstOccurrence = await scenario.createOccurrence(firstRule.id)
    const secondOccurrence = await scenario.createOccurrence(secondRule.id)
    const review = await scenario.reconcile()
    expect(review.outcome).toBe('review')
    expect(review.operation).toMatchObject({ compatibility: 'pending_review' })

    let reviews = await scenario.reviews()
    expect(reviews).toHaveLength(1)
    expect(reviews[0]).toMatchObject({
      operation: { id: review.operation?.id, provider: PROVIDER, compatibility: 'pending_review' },
      reason: 'Coincide con varios candidatos.',
    })
    expect(
      reviews[0].proposals
        .filter((proposal) => proposal.kind === 'recurringOccurrence')
        .map((proposal) => proposal.id)
        .sort(),
    ).toEqual([firstOccurrence.id, secondOccurrence.id].sort())
    expect(await scenario.movements()).toEqual([])

    const resolved = await scenario.resolveReview(review.operation!.id, {
      kind: 'linkOccurrence',
      occurrenceId: firstOccurrence.id,
    })
    expect(resolved.outcome).toBe('created')
    expect(resolved.operation).toMatchObject({ compatibility: 'compatible', version: 2 })
    expect(resolved.link).toMatchObject({
      transactionId: resolved.movement?.id,
      reason: 'Ocurrencia recurrente (resolución explícita)',
    })
    expect(resolved.occurrence).toMatchObject({
      id: firstOccurrence.id,
      status: 'confirmed',
      transactionId: resolved.movement?.id,
    })
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)
    expect(
      (await scenario.occurrences()).find((item) => item.id === secondOccurrence.id),
    ).toMatchObject({
      status: 'pending',
      transactionId: null,
    })
    expect((await scenario.operations())[0].compatibility).toBe('compatible')

    reviews = await scenario.reviews()
    expect(reviews).toEqual([])

    const repeated = await scenario.resolveReview(review.operation!.id, {
      kind: 'linkOccurrence',
      occurrenceId: firstOccurrence.id,
    })
    expect(repeated.outcome).toBe('linked')
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)
  })

  it('fulfils with an imported Movement an occurrence saved without its investment account', async () => {
    const scenario = await setup()
    const { movement } = await scenario.reconcile()
    const rule = await scenario.createRule()
    await scenario.createOccurrence(rule.id)
    // The repositories refuse it now: the ones saved before are still in the database.
    testDb.sqlite.prepare('UPDATE pending_movements SET destination_account_id = NULL').run()

    await runWithDb(testDb.db, fulfilOccurrencesWithImports(scenario.user.id, '2026-12-31'))

    expect(await scenario.occurrences()).toMatchObject([
      {
        status: 'confirmed',
        transactionId: movement!.id,
        destinationAccountId: scenario.investment.id,
      },
    ])
  })

  it('fulfils an occurrence with a purchase executed in parts, and offers none of them to another', async () => {
    const scenario = await setup()
    const small = await scenario.reconcile({ externalId: 'small', quantity: '0.5', amount: '26' })
    const large = await scenario.reconcile({ externalId: 'large', quantity: '1.5', amount: '75' })
    const ids = [small.movement!.id, large.movement!.id]
    const rule = await scenario.createRule()
    const occurrence = await scenario.createOccurrence(rule.id)
    testDb.sqlite.prepare('UPDATE pending_movements SET destination_account_id = NULL').run()
    const confirm = () =>
      runWithDb(
        testDb.db,
        fulfilOccurrenceWithParts(scenario.user.id, occurrence.id, ids, {
          description: 'Aportación ABC',
        }),
      )

    expect(await confirm()).toEqual({ transactionId: large.movement!.id })

    // As the sync leaves the one it links on its own.
    expect(await scenario.occurrences()).toMatchObject([
      {
        status: 'confirmed',
        transactionId: large.movement!.id,
        destinationAccountId: scenario.investment.id,
      },
    ])
    expect(
      (await scenario.links()).find((link) => link.transactionId === large.movement!.id),
    ).toMatchObject({ reason: 'Ocurrencia recurrente', confidence: 'high' })
    const movements = await scenario.movements()
    expect(movements).toHaveLength(2)
    expect(movements.find(({ id }) => id === large.movement!.id)).toMatchObject({
      amount: 75,
      accountingMonth: 7,
      description: 'Aportación ABC',
    })
    expect(movements.find(({ id }) => id === small.movement!.id)).toEqual(
      expect.objectContaining({ amount: 26, version: small.movement!.version }),
    )

    // The answer was lost and it is asked again.
    const settled = (await scenario.changes()).length
    expect(await confirm()).toEqual({ transactionId: large.movement!.id })
    expect(await scenario.changes()).toHaveLength(settled)

    const otherRule = await scenario.createRule({ name: 'Otra compra ABC' })
    const other = await scenario.createOccurrence(otherRule.id, { dueDate: '2026-03-12' })
    await expect(
      runWithDb(
        testDb.db,
        fulfilOccurrenceWithParts(scenario.user.id, other.id, [small.movement!.id]),
      ),
    ).rejects.toThrow('ya no coincide')
  })

  it('what is changed while confirming wins over what the imported Movement had', async () => {
    const scenario = await setup()
    const { movement } = await scenario.reconcile()
    await runWithDb(
      testDb.db,
      transactionsRepository.update(
        scenario.user.id,
        movement!.id,
        { categoryId: scenario.category.id, description: 'Escrita antes' },
        movement!.version,
      ),
    )
    const occurrence = await scenario.createOccurrence((await scenario.createRule()).id)
    const chosen = await seedCategory(testDb.db, scenario.user.id, {
      name: 'Jubilación',
      kind: 'investment',
    })

    await runWithDb(
      testDb.db,
      fulfilOccurrenceWithParts(scenario.user.id, occurrence.id, [movement!.id], {
        categoryId: chosen.id,
        description: 'Aportación',
      }),
    )

    expect(await scenario.movements()).toMatchObject([
      { categoryId: chosen.id, description: 'Aportación' },
    ])
  })

  it('does not fulfil an occurrence with a purchase another one took meanwhile', async () => {
    const scenario = await setup()
    const { movement } = await scenario.reconcile()
    const taken = await scenario.createOccurrence((await scenario.createRule()).id)
    const late = await scenario.createOccurrence((await scenario.createRule({ name: 'B' })).id)
    const confirm = (id: string) =>
      runWithDb(testDb.db, fulfilOccurrenceWithParts(scenario.user.id, id, [movement!.id]))
    await confirm(taken.id)

    await expect(confirm(late.id)).rejects.toThrow('ya no coincide')
    expect((await scenario.occurrences()).find(({ id }) => id === late.id)).toMatchObject({
      status: 'pending',
      transactionId: null,
    })
  })

  it('does not fulfil later the occurrence the person had turned down for the record', async () => {
    const scenario = await setup()
    const rule = await scenario.createRule()
    await scenario.createOccurrence(rule.id)
    await scenario.reconcile({}, { decision: { kind: 'create' } })

    await runWithDb(testDb.db, fulfilOccurrencesWithImports(scenario.user.id, '2026-12-31'))

    expect(await scenario.occurrences()).toMatchObject([{ status: 'pending', transactionId: null }])
  })

  it('converges when the same external record is reconciled concurrently', async () => {
    const scenario = await setup()
    const rule = await scenario.createRule()
    await scenario.createOccurrence(rule.id)

    const [left, right] = await Promise.all([scenario.reconcile(), scenario.reconcile()])
    expect(['created', 'linked']).toContain(left.outcome)
    expect(['created', 'linked']).toContain(right.outcome)
    expect(left.operation?.id).toBe(right.operation?.id)
    expect(left.movement?.id).toBe(right.movement?.id)
    expect(await scenario.movements()).toHaveLength(1)
    expect(await scenario.links()).toHaveLength(1)
    expect(await scenario.operations()).toHaveLength(1)
    expect(await scenario.occurrences()).toHaveLength(1)
    const entityTypes = (await scenario.changes()).map((change) => change.entityType)
    expect(entityTypes.filter((type) => type === 'transaction')).toHaveLength(1)
    expect(entityTypes.filter((type) => type === 'providerOperation')).toHaveLength(1)
    expect(entityTypes.filter((type) => type === 'movementLink')).toHaveLength(1)
  })
})
