import { describe, expect, it } from 'vitest'

import { describeReport } from '../../src/domain/reports/report-description'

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
})
