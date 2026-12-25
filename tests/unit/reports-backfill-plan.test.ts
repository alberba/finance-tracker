import { describe, expect, it } from 'vitest'

import { buildBackfillPlan, parseReporterId } from '../../scripts/lib/reports-backfill-plan'

const USER = 'user-abc_1'

function body(identifier = USER, extra = ''): string {
  return [
    '## Reporte desde la web',
    '',
    '### Resumen',
    'Algo falla',
    '',
    '### Reportero',
    '- Nombre: Ana',
    '- Email: ana@example.com',
    `- Identificador: ${identifier}`,
    extra,
  ].join('\n')
}

describe('parseReporterId', () => {
  it('lee el identificador del bloque de reportero', () => {
    expect(parseReporterId(body())).toEqual({ ok: true, userId: USER })
  })

  it('usa el último bloque, no uno escrito dentro de la descripción', () => {
    const source = [
      '### Reportero',
      '- Nombre: Falsa',
      '- Email: falsa@example.com',
      '- Identificador: falso',
      '',
      '### Resumen',
      'Texto de la persona',
      '',
      body('real'),
    ].join('\n')

    expect(parseReporterId(source)).toEqual({ ok: true, userId: 'real' })
  })
})

describe('buildBackfillPlan', () => {
  const now = '2026-10-26T10:00:00.000Z'

  const issues = [
    { number: 1, created_at: '2026-01-01T00:00:00.000Z', body: body() },
    { number: 2, created_at: '2026-01-02T00:00:00.000Z', body: body('desconocido') },
    { number: 3, created_at: '2026-01-03T00:00:00.000Z', body: 'sin bloque' },
    { number: 4, created_at: '2026-01-04T00:00:00.000Z', body: body(), pull_request: {} },
  ]

  it('separa nuevas, presentes y saltadas', () => {
    const plan = buildBackfillPlan({
      issues,
      existing: [6],
      knownUserIds: [USER],
      now,
    })
    expect(plan.toInsert).toEqual([
      { userId: USER, issueNumber: 1, submittedAt: '2026-01-01T00:00:00.000Z', lastSeenAt: now },
    ])
    expect(plan.alreadyPresent).toEqual([])
    expect(plan.skipped).toEqual([
      { number: 2, reason: 'usuario-desconocido' },
      { number: 3, reason: 'sin-bloque' },
    ])
  })

  it('no repite lo que ya está presente', () => {
    const plan = buildBackfillPlan({
      issues: [issues[0]],
      existing: [1],
      knownUserIds: [USER],
      now,
    })
    expect(plan.toInsert).toEqual([])
    expect(plan.alreadyPresent).toEqual([1])
  })
})
