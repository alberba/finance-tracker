import { describe, expect, it } from 'vitest'

import { reportTitle } from '../../src/domain/reports/issue-report'
import type { ReportEntry } from '../../src/domain/reports/report-entry'
import { groupReports, noteArrivals } from '../../src/neon/sections/reports/view-model'
import { reportEntry } from '../e2e/pages/reports-api'

describe('título de un reporte', () => {
  it.each([
    ['El gráfico se corta. Pasa al girar el móvil.', 'El gráfico se corta'],
    ['El gráfico se corta\nPasa al girar el móvil', 'El gráfico se corta'],
    ['No va. El gráfico se corta', 'No va. El gráfico se corta'],
  ])('sale de la primera frase que dice algo: %j', (text, title) => {
    expect(reportTitle(text)).toBe(title)
  })

  it('corta por una palabra entera lo que GitHub no admite', () => {
    const title = reportTitle('palabra '.repeat(40))
    expect(title.length).toBeLessThanOrEqual(140)
    expect(title).toMatch(/palabra…$/)
  })
})

describe('filas de «Tus reportes»', () => {
  const open = reportEntry({ number: 1 })
  const closed = reportEntry({ number: 2, state: 'CLOSED', stateReason: 'COMPLETED' })
  const answered = reportEntry({
    number: 3,
    state: 'CLOSED',
    stateReason: 'COMPLETED',
    hasUpdates: true,
  })
  const message = (text: string, createdAt = '2026-10-20T09:00:00.000Z') => ({
    author: 'ana',
    text,
    createdAt,
  })
  const layout = (reports: ReportEntry[], seen = noteArrivals(new Map(), reports)) =>
    groupReports(reports, seen).map(({ title, rows }) => [title, rows.map((row) => row.number)])

  it('agrupa las novedades, aunque estén cerradas, lo abierto y lo demás', () => {
    expect(layout([open, closed, answered])).toEqual([
      ['Novedades', [3]],
      ['En marcha', [1]],
      ['Cerrados', [2]],
    ])
  })

  it('ordena por lo último que pasó; leer o contestar no mueve la fila', () => {
    const recent = reportEntry({ number: 4, lastMessage: message('Hola') })
    const before = [open, recent, answered]
    const seen = noteArrivals(new Map(), before)
    const expected = [
      ['Novedades', [3]],
      ['En marcha', [4, 1]],
    ]
    expect(layout(before, seen)).toEqual(expected)

    const after = [
      { ...open, lastMessage: message('Ya', '2026-12-01T09:00:00.000Z') },
      recent,
      { ...answered, hasUpdates: false },
    ]
    expect(layout(after, noteArrivals(seen, after))).toEqual(expected)
  })

  it.each([
    [message('> ¿Sigue?\n\n**Ya está** [arreglado](https://x.es)'), 'ana: Ya está arreglado'],
    [message('```\nbun dev\n```'), 'ana ha escrito'],
    [null, 'Aún sin respuesta'],
    [undefined, null],
  ])('enseña lo último que se dijo, sin Markdown ni citas', (lastMessage, line) => {
    const [group] = groupReports([reportEntry({ lastMessage })], new Map())
    expect(group?.rows[0]?.line).toBe(line)
  })
})
