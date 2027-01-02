import { describe, expect, it } from 'vitest'

import { describeReport, reportedPlace } from '../../src/domain/reports/report-description'

const PRIVATE = [
  '### Contexto de ejecución',
  '- Navegador: Chrome',
  '',
  '### Reportero',
  '- Email: a@example.com',
].join('\n')

describe('describeReport', () => {
  it('quita cabecera, contexto y reportero del original', () => {
    const original = `## Reporte desde la web\n\n### Resumen\nHola\n\n${PRIVATE}`

    expect(describeReport(original, null).original).toBe('### Resumen\nHola')
  })
  it('no enseña el texto de GitHub cuando es el enviado más lo que añade el alta', () => {
    const issue =
      '## Reporte desde la web\n\nHola\n\nPantalla: Dashboard › Patrimonio\n\nReferencia del caso: 00000000-0000-4000-8000-000000000100\n\n<!-- web-report-private -->'

    expect(describeReport('Hola', issue).issueDescription).toBeNull()
    expect(reportedPlace(issue)).toBe('Dashboard › Patrimonio')
  })
})
