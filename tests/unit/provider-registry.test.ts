import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { BITVAVO_PROVIDER_PRESENTATION } from '../../src/lib/bitvavo/provider'
import {
  DATA_IMPORT_PROVIDERS,
  PROVIDERS,
  providerDisplayName,
  providerInfo,
} from '../../src/neon/providers'
import {
  automaticPreviewProposals,
  previewCandidateText,
  previewSuggestionText,
} from '../../src/neon/providers/preview'

describe('registro de proveedores (#664)', () => {
  it('lists the registered providers from their entries and shares Bitvavo presentation with its adapter', () => {
    expect(PROVIDERS.map((entry) => entry.info.id)).toEqual(['stockevents', 'bitvavo'])
    const bitvavo = PROVIDERS.find((entry) => entry.info.id === 'bitvavo')!
    expect(bitvavo.info).toMatchObject({
      name: BITVAVO_PROVIDER_PRESENTATION.name,
      initials: BITVAVO_PROVIDER_PRESENTATION.initials,
    })
    expect(bitvavo.info.description).toBe(BITVAVO_PROVIDER_PRESENTATION.description)
    expect(DATA_IMPORT_PROVIDERS.map((entry) => entry.info.id)).toContain('bitvavo')
  })

  it('resolves visible names from the registry and degrades gracefully for unknown providers', () => {
    expect(providerDisplayName('bitvavo')).toBe('Bitvavo')
    expect(providerDisplayName('stockevents')).toBe('Stock Events')
    expect(providerInfo('broker-falso').name).toBe('Broker Falso')
  })

  it('keeps generic connections and connection state free of provider literals', () => {
    const files = [
      'src/neon/sections/settings/NeonConnectionsBlock.vue',
      'src/neon/sections/settings/NeonConnectionState.vue',
      'src/neon/sections/settings/connection-status.ts',
      'src/neon/providers/preview.ts',
      'src/neon/sections/data/NeonDataImportFlow.vue',
      'src/neon/sections/data/NeonDataTransfer.vue',
      'src/neon/sections/data/NeonDataSection.vue',
      'src/neon/sections/data/NeonReconciliationInbox.vue',
      'src/neon/sections/data/reconciliation-view-model.ts',
      'src/neon/sections/data/view-model.ts',
      'src/lib/server/reconciliation/service.ts',
      'src/pages/api/integrations/reconciliation.ts',
    ]
    for (const file of files) {
      const source = readFileSync(join(process.cwd(), file), 'utf8')
      expect(source, file).not.toMatch(/bitvavo/i)
    }
    for (const file of files.slice(0, 4)) {
      const source = readFileSync(join(process.cwd(), file), 'utf8')
      expect(source, file).not.toMatch(/stock\s*events/i)
    }
  })
})

describe('vista previa genérica de proveedor (#664)', () => {
  const operation = {
    externalId: 'ext-1',
    executedAt: '2026-03-12T10:00:00.000Z',
    timeZone: 'Europe/Madrid',
    side: 'buy' as const,
    instrumentId: 'inst',
    symbol: 'BTC',
    quantity: '2',
    unitPrice: '50',
    fee: '1',
    amount: '101',
    currency: 'EUR',
    compatibility: 'compatible' as const,
    compatibilityReason: null,
    candidates: [],
    alreadyImported: false,
  }

  it('describes automatic occurrence proposals and linked records', () => {
    expect(
      previewSuggestionText({
        ...operation,
        suggestion: 'link_occurrence',
        proposals: [
          {
            kind: 'recurringOccurrence',
            id: 'occ',
            occurrenceId: 'occ',
            ruleId: 'rule',
            dueDate: '2026-03-10',
            distanceDays: 2,
            transactionId: null,
            accountId: 'inv',
            instrumentId: 'inst',
            symbol: 'BTC',
            side: 'buy',
            plannedAmount: 100,
            description: 'Compra BTC',
          },
        ],
      }),
    ).toContain('Se vinculará a la ocurrencia recurrente: Compra BTC')
    expect(previewSuggestionText({ ...operation, alreadyImported: true })).toBe('Ya importado')
    expect(previewSuggestionText({ ...operation, suggestion: 'create' })).toBe('Nuevo movimiento')
  })

  it('includes kind and amount in candidate labels', () => {
    expect(
      previewCandidateText({
        id: 'occ',
        description: 'Compra BTC',
        date: '2026-03-10',
        kind: 'recurringOccurrence',
        amount: 100,
      }),
    ).toContain('ocurrencia recurrente')
    expect(
      previewCandidateText({
        id: 'occ',
        description: 'Compra BTC',
        date: '2026-03-10',
        kind: 'recurringOccurrence',
        amount: 100,
      }),
    ).toContain('100,00')
  })

  it('collects only automatic occurrence proposals in the preview', () => {
    const proposal = {
      kind: 'recurringOccurrence' as const,
      id: 'occ',
      occurrenceId: 'occ',
      ruleId: 'rule',
      dueDate: '2026-03-10',
      distanceDays: 2,
      transactionId: null,
      accountId: 'inv',
      instrumentId: 'inst',
      symbol: 'BTC',
      side: 'buy' as const,
      plannedAmount: 100,
      description: 'Compra BTC',
    }
    const preview = {
      id: 'p1',
      connectionId: 'c1',
      connectionVersion: 1,
      provider: 'broker-x',
      accountId: 'inv',
      from: 0,
      to: 1,
      operations: [
        {
          ...operation,
          suggestion: 'link_occurrence' as const,
          proposals: [proposal],
        },
        {
          ...operation,
          externalId: 'ext-2',
          suggestion: 'create' as const,
        },
      ],
    }
    expect(automaticPreviewProposals(preview)).toEqual([
      expect.objectContaining({ externalId: 'ext-1', symbol: 'BTC' }),
    ])
  })
})
