import { describe, expect, it } from 'vitest'

import type { IssueNode, ReportEntry } from '../../src/domain/reports/report-entry'
import { describeReportStatus, resolveFollowed } from '../../src/domain/reports/report-status'

const REPO = 'acme/finance-tracker'

function node(overrides: Partial<IssueNode> & { number: number }): IssueNode {
  return {
    url: `https://github.com/${REPO}/issues/${overrides.number}`,
    title: `Issue ${overrides.number}`,
    state: 'OPEN',
    stateReason: null,
    repository: { nameWithOwner: REPO },
    ...overrides,
  }
}

function duplicate(number: number, duplicateOf: IssueNode | null): IssueNode {
  return node({ number, state: 'CLOSED', stateReason: 'DUPLICATE', duplicateOf })
}

const BASE = {
  submittedAt: '2026-10-01T00:00:00.000Z',
  lastSeenAt: '2026-10-02T00:00:00.000Z',
  hasUpdates: false,
  statusChangedAt: null,
}

describe('resolveFollowed', () => {
  it('sigue una principal abierta', () => {
    const root = duplicate(1, node({ number: 2 }))
    const result = resolveFollowed(root, REPO)
    expect(result.followed?.number).toBe(2)
    expect(result.duplicateLinkUnavailable).toBe(false)
  })

  it('sigue la cadena hasta tres saltos', () => {
    const root = duplicate(1, duplicate(2, duplicate(3, node({ number: 4 }))))
    expect(resolveFollowed(root, REPO).followed?.number).toBe(4)
  })

  it('vuelve a la original cuando la cadena tiene un ciclo', () => {
    const first = duplicate(1, null)
    const second = duplicate(2, first)
    ;(first as IssueNode).duplicateOf = second
    const result = resolveFollowed(first, REPO)
    expect(result.followed).toBeUndefined()
    expect(result.duplicateLinkUnavailable).toBe(true)
  })

  it('vuelve a la original si un salto posterior de la duplicada es inaccesible', () => {
    const root = duplicate(1, duplicate(2, null))
    const result = resolveFollowed(root, REPO)
    expect(result.followed).toBeUndefined()
    expect(result.duplicateLinkUnavailable).toBe(true)
  })
})

describe('describeReportStatus', () => {
  function available(
    overrides: Partial<Extract<ReportEntry, { unavailable?: false }>> = {},
  ): ReportEntry {
    return {
      number: 10,
      url: 'https://github.com/acme/finance-tracker/issues/10',
      title: 'Algo',
      state: 'OPEN',
      stateReason: null,
      ...BASE,
      ...overrides,
    }
  }

  it('trata una reapertura como abierta', () => {
    const description = describeReportStatus(available({ state: 'OPEN', stateReason: 'REOPENED' }))
    expect(description.headline).toBe('Abierto')
    expect(description.tone).toBe('warn')
  })

  it('describe una entrada que sigue a su principal', () => {
    const description = describeReportStatus(
      available({
        state: 'CLOSED',
        stateReason: 'DUPLICATE',
        followed: {
          number: 20,
          url: 'https://github.com/acme/finance-tracker/issues/20',
          title: 'Principal',
          state: 'OPEN',
          stateReason: null,
        },
      }),
    )
    expect(description.headline).toBe('Se sigue en #20')
    expect(description.tone).toBe('warn')
    expect(description.warning).toBeNull()
  })

  it('avisa cuando el enlace a la principal no está disponible', () => {
    const description = describeReportStatus(
      available({ state: 'CLOSED', stateReason: 'DUPLICATE', duplicateLinkUnavailable: true }),
    )
    expect(description.headline).toBe('Cerrado como duplicado')
    expect(description.warning).toBe('El enlace a la principal no está disponible.')
  })

  it('describe una entrada no disponible sin inventar estado', () => {
    const description = describeReportStatus({
      number: 30,
      unavailable: true,
      ...BASE,
    })
    expect(description.headline).toBe('Reporte #30')
    expect(description.state).toBeNull()
    expect(description.warning).toBe('Este reporte ya no está disponible en GitHub')
  })
})
