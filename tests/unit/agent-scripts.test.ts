import { describe, expect, it } from 'vitest'
import { summarize } from '../../scripts/e2e-final.mjs'
import { controlNames, shotName, shotUrl } from '../../scripts/screenshot.mjs'

describe('shot', () => {
  it('un fichero .html es un prototipo y no una ruta de la app', () => {
    expect(shotUrl('http://localhost:1', '.scratch/propuesta.html')).toMatch(
      /^file:\/\/.*\/\.scratch\/propuesta\.html$/,
    )
    expect(shotName('.scratch/propuesta.html', 1512)).toBe('propuesta-1512.png')
  })

  it('lista los nombres que se pueden pulsar, sin repetir', () => {
    const snapshot = [
      '- heading "Inversión" [level=1]',
      '- button "Periodo de los gráficos: último año":',
      '  - text: último año',
      '- button "Ver \\"Fondos\\""',
      '- link "Datos"',
      '- link "Datos"',
    ].join('\n')
    expect(controlNames(snapshot)).toEqual([
      'Periodo de los gráficos: último año',
      'Ver "Fondos"',
      'Datos',
    ])
  })
})

describe('test:e2e:final', () => {
  it('separa lo que falla de lo que no llegó a ejecutarse y de lo omitido a propósito', () => {
    const spec = (title: string, test: object) => ({
      file: 'x.spec.ts',
      line: 3,
      title,
      tests: [{ annotations: [], results: [], ...test }],
    })
    const report = {
      stats: { expected: 1 },
      suites: [
        {
          specs: [spec('pasa', { status: 'expected' })],
          suites: [
            {
              specs: [
                spec('falla', {
                  status: 'unexpected',
                  results: [
                    { errors: [{ message: '\u001b[31mError: no está\u001b[39m\ndetalle' }] },
                  ],
                }),
                spec('no llegó', { status: 'skipped' }),
                spec('omitido', { status: 'skipped', annotations: [{ type: 'skip' }] }),
              ],
            },
          ],
        },
      ],
    }
    expect(summarize(report)).toEqual({
      passed: 1,
      failed: [{ where: 'x.spec.ts:3', title: 'falla', error: 'Error: no está' }],
      notRun: 1,
      errors: 0,
    })
  })
})
