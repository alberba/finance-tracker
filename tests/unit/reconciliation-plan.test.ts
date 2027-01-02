import { describe, expect, it } from 'vitest'

import type { AccountRow } from '../../src/db/repositories/accounts'
import type { PendingMovementRow } from '../../src/db/repositories/pending-movements'
import {
  planReconciliation,
  type Evaluation,
  type ReconciliationReading,
} from '../../src/lib/server/reconciliation/plan'
import type {
  ManualMovementProposal,
  RecurringOccurrenceProposal,
} from '../../src/domain/reconciliation'

const AUTOMATIC = { kind: 'automatic' } as const
const CREATE = { kind: 'create' } as const

const FIELDS = {
  executedAt: '2026-03-12T10:00:00.000Z',
  timeZone: 'UTC',
  side: 'buy' as const,
  instrumentId: 'abc',
  symbol: 'ABC',
  quantity: '2',
  unitPrice: '50',
  fee: '1',
  amount: '101',
  currency: 'EUR',
}

/** Only the columns the rules look at. */
function row<T>(columns: Partial<NoInfer<T>>): T {
  return columns as T
}

function byId<T extends { id: string }>(...rows: Partial<T>[]): Map<string, T> {
  return new Map(rows.map((columns) => [columns.id!, row<T>(columns as Partial<NoInfer<T>>)]))
}

type Stored = NonNullable<ReconciliationReading['operation']>
type Movement = NonNullable<ReconciliationReading['movement']>

const planned = (id: string): RecurringOccurrenceProposal => ({
  kind: 'recurringOccurrence',
  id,
  occurrenceId: id,
  ruleId: 'rule',
  dueDate: '2026-03-10',
  distanceDays: 2,
  transactionId: null,
  accountId: 'broker',
  instrumentId: 'abc',
  symbol: 'ABC',
  side: 'buy',
  plannedAmount: 100,
  description: null,
})

const byHand = (id: string): ManualMovementProposal => ({
  kind: 'manualMovement',
  id,
  transactionId: id,
  date: '2026-03-12',
  accountId: 'broker',
  instrumentId: 'abc',
  symbol: 'ABC',
  side: 'buy',
  amount: 101,
  currency: 'EUR',
  description: null,
})

const inDoubt: Evaluation = {
  kind: 'review',
  reason: 'Coincide con varios candidatos.',
  proposals: [planned('due'), byHand('note')],
}

function reading(overrides: Partial<ReconciliationReading> = {}): ReconciliationReading {
  return {
    connection: row({ id: 'connection', accountId: 'broker' }),
    context: {
      accountsById: byId<AccountRow>({ id: 'broker', kind: 'investment' }),
      occurrencesById: byId<PendingMovementRow>({
        id: 'due',
        transactionId: null,
        accountId: 'broker',
        destinationAccountId: 'broker',
        instrumentId: 'abc',
      }),
      transactionsById: new Map(),
      detailsByTransactionId: new Map(),
      linksByTransactionId: new Map(),
    },
    normalized: {
      fields: FIELDS,
      adapterCompatibility: 'compatible',
      adapterReason: null,
      invalidDecimal: false,
    },
    resolution: { fields: FIELDS, incompatibleReason: null, reviewReason: null },
    evaluation: { kind: 'create', reason: null, proposals: [] },
    operation: undefined,
    link: undefined,
    movement: undefined,
    ...overrides,
  }
}

const stored = (overrides: Partial<Stored> = {}): Stored =>
  row({
    id: 'stored',
    ...FIELDS,
    compatibility: 'compatible',
    compatibilityReason: null,
    ...overrides,
  })

function linkedReading(overrides: Partial<ReconciliationReading> = {}): ReconciliationReading {
  return reading({
    operation: stored(),
    link: row({ id: 'link', transactionId: 'movement', providerOperationId: 'stored' }),
    movement: row<Movement>({ id: 'movement', tradeDetail: row({ instrumentId: 'local' }) }),
    ...overrides,
  })
}

/** The provider no longer accepts the record. */
const withdrawn = (reason: string) => ({
  normalized: {
    fields: FIELDS,
    adapterCompatibility: 'incompatible' as const,
    adapterReason: reason,
    invalidDecimal: false,
  },
  resolution: { fields: FIELDS, incompatibleReason: reason, reviewReason: null },
  evaluation: { kind: 'incompatible' as const, reason, proposals: [] as [] },
})

describe('planReconciliation: a record without link', () => {
  it('turns down every other candidate only when the person decides', () => {
    expect(planReconciliation(reading({ evaluation: inDoubt }), CREATE)).toEqual({
      kind: 'create',
      accountId: 'broker',
      destinationAccountId: 'broker',
      instrumentId: 'abc',
      notImported: ['note'],
      declinedOccurrences: ['due'],
    })
    expect(
      planReconciliation(reading({ evaluation: inDoubt }), {
        kind: 'linkOccurrence',
        occurrenceId: 'due',
      }),
    ).toMatchObject({ kind: 'linkOccurrence', explicit: true, notImported: ['note'] })
    expect(planReconciliation(reading(), AUTOMATIC)).toMatchObject({
      kind: 'create',
      notImported: [],
      declinedOccurrences: [],
    })
  })

  it('refuses a decision the record does not allow, where the automatic policy leaves it out or in review', () => {
    const taken = reading({
      evaluation: {
        kind: 'link_occurrence',
        reason: null,
        proposal: planned('gone'),
        proposals: [planned('gone')],
      },
    })
    const unavailable = 'La ocurrencia ya no está disponible.'
    expect(planReconciliation(taken, AUTOMATIC)).toMatchObject({
      kind: 'review',
      reason: unavailable,
    })
    expect(planReconciliation(taken, { kind: 'linkOccurrence', occurrenceId: 'gone' })).toEqual({
      kind: 'reject',
      message: unavailable,
    })

    const base = reading()
    const nowhere = reading({ context: { ...base.context, accountsById: new Map() } })
    const noAccount = 'No hay una cuenta de inversión disponible para registrar la operación.'
    expect(planReconciliation(nowhere, AUTOMATIC)).toEqual({
      kind: 'incompatible',
      reason: noAccount,
    })
    expect(planReconciliation(nowhere, CREATE)).toEqual({ kind: 'reject', message: noAccount })
  })

  it.each([
    [
      { kind: 'linkOccurrence', occurrenceId: 'other' } as const,
      'La ocurrencia indicada no es un candidato válido para este registro externo.',
    ],
    [
      { kind: 'linkMovement', transactionId: 'other' } as const,
      'El movimiento indicado no es un candidato válido para este registro externo.',
    ],
  ])('refuses $kind with something that was not proposed', (decision, message) => {
    expect(planReconciliation(reading({ evaluation: inDoubt }), decision)).toEqual({
      kind: 'reject',
      message,
    })
  })

  it('refuses to create a Movement while the symbol is in doubt', () => {
    const fields = { ...FIELDS, instrumentId: null }
    const ambiguous = reading({
      resolution: { fields, incompatibleReason: null, reviewReason: 'Varios Instrumentos.' },
      evaluation: { kind: 'review', reason: 'Varios Instrumentos.', proposals: [] },
    })
    expect(planReconciliation(ambiguous, CREATE)).toEqual({
      kind: 'reject',
      message: 'La operación necesita un instrumento del catálogo.',
    })
  })
})

describe('planReconciliation: a linked record', () => {
  it('keeps the Movement with the reason seen in the inbox, not the one of this reading', () => {
    const operation = stored({
      compatibility: 'pending_review',
      compatibilityReason: 'Lo que se vio.',
    })
    const review = linkedReading({ ...withdrawn('Otro motivo.'), operation })
    expect(planReconciliation(review, AUTOMATIC)).toMatchObject({
      kind: 'reviewLinked',
      reason: 'Otro motivo.',
    })
    expect(planReconciliation(review, CREATE)).toMatchObject({
      kind: 'keepLinked',
      reason: 'Lo que se vio.',
    })
  })

  it('updates the Movement without changing the Instrument chosen for it', () => {
    const operation = stored({ quantity: '1' })
    expect(planReconciliation(linkedReading({ operation }), AUTOMATIC)).toMatchObject({
      kind: 'updateLinked',
      financials: { amount: 101, operation: { instrumentId: 'local', units: 2 } },
    })
  })

  it('goes to review when the corrected figures are too large to store', () => {
    const fields = { ...FIELDS, quantity: '1e400' }
    const resolution = { fields, incompatibleReason: null, reviewReason: null }
    expect(planReconciliation(linkedReading({ resolution }), AUTOMATIC)).toMatchObject({
      kind: 'reviewLinked',
      reason: 'Los valores de la operación están fuera de rango.',
    })
  })
})
