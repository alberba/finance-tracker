// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'

import { useEntrySheet, type InvestmentEntryPreset } from '../../src/composables/useEntrySheet'
import type { PendingMovement } from '../../src/scripts/types'

const pending: PendingMovement = {
  id: 'p1',
  occurrenceKey: 'r1:2026-11-01',
  ruleId: 'r1',
  occurrenceDate: '2026-11-01',
  type: 'expense',
  accountId: 'a',
  categoryId: 'Casa',
  description: 'Alquiler',
  amount: 800,
  status: 'pending',
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  transactionId: null,
}

const preset: InvestmentEntryPreset = { side: 'buy', symbol: 'VWCE', categoryId: 'ETF' }

/** A click whose `currentTarget` is `button`, as the browser sets it while the handler runs. */
function clickOn(button: HTMLElement): MouseEvent {
  const event = new MouseEvent('click')
  Object.defineProperty(event, 'currentTarget', { value: button })
  return event
}

describe('useEntrySheet', () => {
  afterEach(() => {
    const sheet = useEntrySheet()
    sheet.closeEntrySheet()
    sheet.takeReturnFocus()
    sheet.pending.value = null
    sheet.investmentPreset.value = null
  })

  it('abre una inversión ya rellenada con la operación y el activo', () => {
    const sheet = useEntrySheet()
    const button = document.createElement('button')
    sheet.pending.value = pending

    sheet.openInvestmentEntry(preset, clickOn(button))

    expect(sheet.open.value).toBe(true)
    expect(sheet.pending.value).toBeNull()
    expect(sheet.investmentPreset.value).toEqual(preset)
    expect(sheet.takeReturnFocus()).toBe(button)
  })

  it('edita una copia del pendiente y devuelve el foco al elemento indicado', () => {
    const sheet = useEntrySheet()
    const row = document.createElement('li')
    sheet.investmentPreset.value = preset

    sheet.openPendingEdit(pending, row)

    expect(sheet.open.value).toBe(true)
    expect(sheet.pending.value).toEqual(pending)
    expect(sheet.pending.value).not.toBe(pending)
    expect(sheet.investmentPreset.value).toBeNull()
    expect(sheet.takeReturnFocus()).toBe(row)
  })
})
