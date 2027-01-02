import pdfMake from 'pdfmake'
import { describe, expect, it } from 'vitest'

import {
  buildMonthlyReportDocument,
  REPORT_FONT_FILES,
} from '../../src/domain/monthly-report/pdf-document'
import {
  buildMonthlyReportViewModel,
  type MonthlyReportViewModel,
} from '../../src/domain/monthly-report/view-model'
import type { Account, Transaction } from '../../src/domain/model'

const accounts = [{ id: 'bbva', name: 'BBVA', openingBalance: 0 } as Account]

function report(transactions: Transaction[], search = ''): MonthlyReportViewModel {
  return buildMonthlyReportViewModel({
    state: {
      currency: 'EUR',
      year: 2026,
      accounts,
      wealthSnapshots: [],
      transactions,
      categories: transactions.flatMap((tx) =>
        tx.categoryId
          ? [{ id: tx.categoryId, kind: tx.type, name: tx.categoryId, sortOrder: 0 }]
          : [],
      ),
    },
    period: { from: '2026-09-01', to: '2026-09-30' },
    filters: { search, types: [], accountIds: [] },
    today: '2026-10-29',
  })
}

const movement = (id: string, type: Transaction['type'], amount: number): Transaction => ({
  id,
  date: '2026-09-10',
  month: 9,
  type,
  accountId: 'bbva',
  categoryId: 'Niño',
  description: id,
  amount,
})

/** Every value of a given key anywhere in a document, for checks that do not care about layout. */
function collect(node: unknown, key: string, found: unknown[] = []): unknown[] {
  if (Array.isArray(node)) node.forEach((item) => collect(item, key, found))
  else if (node && typeof node === 'object') {
    Object.entries(node).forEach(([name, value]) => {
      if (name === key) found.push(value)
      collect(value, key, found)
    })
  }
  return found
}

function allText(node: unknown): string {
  return collect(node, 'text')
    .flat(Infinity)
    .map((item) => (typeof item === 'string' ? item : ''))
    .join('\n')
}

interface EmbeddedFont {
  font: { getGlyph(id: number): { path: { commands: unknown[] } } }
  subset: { glyphs: number[] }
  /** The characters each embedded glyph stands for. */
  unicode: number[][]
}

/** Draws the document with the report's own fonts, as the download does. */
async function draw(report: MonthlyReportViewModel) {
  pdfMake.setFonts(
    Object.fromEntries(
      Object.entries(REPORT_FONT_FILES).map(([family, files]) => [
        family,
        {
          normal: `src/assets/fonts/report/${files.normal}`,
          bold: `src/assets/fonts/report/${files.bold}`,
        },
      ]),
    ),
  )
  const pdf = pdfMake.createPdf({ ...buildMonthlyReportDocument(report), compress: false })
  const stream = (await pdf.getStream()) as unknown as {
    fontCache: Record<string, Record<string, EmbeddedFont>>
  }
  const content = (await pdf.getBuffer()).toString('latin1')
  return { fonts: Object.values(stream.fontCache).flatMap((s) => Object.values(s)), content }
}

/** The text the PDF contains but draws as nothing, because its glyph has no outline. */
function invisibleText(fonts: EmbeddedFont[]): string[] {
  return fonts.flatMap(({ font, subset, unicode }) =>
    subset.glyphs
      .map((id, index) => ({ id, text: String.fromCodePoint(...(unicode[index] ?? [])) }))
      .filter(
        ({ id, text }) => text.trim() && text !== '\0' && !font.getGlyph(id).path.commands.length,
      )
      .map(({ text }) => text),
  )
}

/** Where the rightmost ruled line ends; a table grows with the figures that do not fit. */
function rightmostLine(content: string): number {
  return Math.max(...Array.from(content.matchAll(/^([\d.]+) [\d.]+ l$/gm), ([, x]) => Number(x)))
}

/** How many pieces of text the page draws: an amount split over two lines adds one. */
const drawnTexts = (content: string): number => content.match(/^BT$/gm)?.length ?? 0

describe('buildMonthlyReportDocument', () => {
  it('draws every letter of a description, also those the fonts would join', async () => {
    const { fonts } = await draw(
      report([movement('Netto oft office fin flor -- -> (2) (c)', 'expense', 1)]),
    )

    expect(invisibleText(fonts)).toEqual([])
  })

  it.each([1_064_197.53, -99_999_999.99])(
    'keeps four position figures of %d inside the page margins',
    async (amount) => {
      const base = report([])
      const { content } = await draw({
        ...base,
        position: {
          ...base.position,
          cash: amount,
          investment: amount,
          liabilities: amount,
          net: amount,
        },
      })

      // An A4 page is 595.28 pt wide and its right margin is 40.
      expect(rightmostLine(content)).toBeLessThanOrEqual(555.3)
    },
  )

  it('keeps an amount of eight figures in one line of every table', async () => {
    const drawn = (amount: number) =>
      draw(report([movement('casa', 'expense', amount), movement('venta', 'income', amount)]))
    const [small, large] = [await drawn(12.34), await drawn(99_999_999.99)]

    expect(drawnTexts(small.content)).toBeGreaterThan(0)
    expect(drawnTexts(large.content)).toBe(drawnTexts(small.content))
    expect(rightmostLine(large.content)).toBeLessThanOrEqual(555.3)
  })

  it('breaks a name of 70 letters without spaces instead of leaving the page', async () => {
    const base = report([movement('casa', 'expense', 1), movement('venta', 'income', 1)])
    const name = 'Supermercado'.repeat(6)
    const long = <Row extends object>(rows: Row[]) =>
      rows.map((row) => ({ ...row, category: name, description: name }))
    const { content } = await draw({
      ...base,
      expenseCategories: long(base.expenseCategories),
      incomeCategories: long(base.incomeCategories),
      movements: long(base.movements),
    })

    expect(rightmostLine(content)).toBeLessThanOrEqual(555.3)
  })

  it('keeps a count of four figures in one line', async () => {
    const base = report([movement('casa', 'expense', 1)])
    const drawn = (count: number) =>
      draw({ ...base, expenseCategories: base.expenseCategories.map((row) => ({ ...row, count })) })

    expect(drawnTexts((await drawn(1942)).content)).toBe(drawnTexts((await drawn(1)).content))
  })

  it('numbers the sections of a report without movements in a row', () => {
    const text = allText(buildMonthlyReportDocument(report([])))

    expect(text.match(/^\d{2}(?=\s{2}$)/gm)).toEqual(['01', '02', '03'])
  })

  it('lists a category with a net refund with no bar nor percentage', () => {
    const refunded = report([movement('super', 'expense', 100), movement('dev', 'expense', -40)])
    const [row] = refunded.expenseCategories
    const document = buildMonthlyReportDocument({
      ...refunded,
      expenseCategories: [
        { ...row!, category: 'Ropa', amount: 100, share: 100 },
        { ...row!, category: 'Viajes', amount: -40, share: null },
      ],
    })

    expect(allText(document)).toMatch(/Viajes\n[^]*?−40,00\s€/)
    expect(allText(document).match(/^.*\d\s%$/gm)).toEqual([expect.stringMatching(/^100,0\s%$/)])
    expect(collect(document, 'canvas')).toHaveLength(1)
  })
})
