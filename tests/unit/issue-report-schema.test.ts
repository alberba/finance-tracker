import { describe, expect, it } from 'vitest'
import { parseIssueReportPayload } from '../../src/lib/server/issue-report-schema'

describe('issue report schema', () => {
  it('acepta una descripción vacía o solo con espacios', () => {
    const parsed = parseIssueReportPayload({
      type: 'feature',
      summary: 'Descripción en blanco',
      description: '   ',
      section: 'reports',
      context: {},
    })

    expect(parsed.description).toBe('')
  })

  it('descarta los campos retirados y cualquier dato de reportero que traiga el payload', () => {
    const parsed = parseIssueReportPayload({
      type: 'bug',
      summary: 'Campos antiguos del formulario',
      description: 'Texto libre que sí se conserva.',
      section: 'reports',
      context: {},
      expectedResult: 'esperado',
      actualResult: 'actual',
      stepsToReproduce: 'pasos',
      reporter: { userId: 'otro', email: 'otro@example.com', name: 'Otro' },
      email: 'otro@example.com',
    })

    expect(parsed).not.toHaveProperty('expectedResult')
    expect(parsed).not.toHaveProperty('actualResult')
    expect(parsed).not.toHaveProperty('stepsToReproduce')
    expect(parsed).not.toHaveProperty('reporter')
    expect(parsed).not.toHaveProperty('email')
    expect(parsed.description).toBe('Texto libre que sí se conserva.')
  })
})
