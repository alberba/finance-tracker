import { parseMoneyInput, round2 } from './number'

/** The operators of a sum, as they are written and as their keys are named. */
export const OPERATORS = [
  { op: '+', label: 'Sumar' },
  { op: '−', label: 'Restar' },
  { op: '×', label: 'Multiplicar' },
  { op: '÷', label: 'Dividir' },
] as const
export type Operator = (typeof OPERATORS)[number]['op']

/** The operator each key of a keyboard writes. */
export const OPERATOR_KEYS: Partial<Record<string, Operator>> = {
  '+': '+',
  '-': '−',
  '−': '−',
  '*': '×',
  x: '×',
  X: '×',
  '×': '×',
  '/': '÷',
  '÷': '÷',
}

/** A text and where its caret, or its selection, is. */
export interface TypedText {
  text: string
  caret: number
}
export interface TextRange {
  start: number
  end: number
}

// An «x» is only an operator as a key: in a text it is no number («12x»).
const SYMBOL = /([-+−×÷*/])/
const TRAILING_SYMBOLS = /(?:\s*[-+−×÷*/])+\s*$/

/** What a sum comes to; `problem` says why it comes to nothing, and then `value` is NaN. */
export interface SumReading {
  value: number
  problem: string | null
}

/**
 * The sum written in an amount field («1513,69 + 200 − 45,50»), to the cent; null when there is
 * no operation in it, a negative amount included. × and ÷ go first, and an operator with nothing
 * after it does not count yet. Each figure is read by `parseMoneyInput`.
 */
export function readSum(text: string): SumReading | null {
  if (!/\d.*[-+−×÷*/]/s.test(text)) return null
  const tokens = text
    .replace(TRAILING_SYMBOLS, '')
    .split(SYMBOL)
    .map((token) => token.trim())
    .filter(Boolean)
  let at = 0
  const next = (...symbols: string[]) => symbols.includes(tokens[at]) && Boolean(tokens[at++])

  function figure(): number {
    let sign = 1
    for (;;) {
      if (next('-', '−')) sign = -sign
      else if (!next('+')) return sign * parseMoneyInput(tokens[at++] ?? '')
    }
  }
  function product(): number {
    let value = figure()
    for (;;) {
      if (next('×', '*')) value *= figure()
      else if (next('÷', '/')) {
        const divisor = figure()
        value = divisor === 0 ? Infinity : value / divisor
      } else return value
    }
  }

  let total = product()
  for (;;) {
    if (next('+')) total += product()
    else if (next('-', '−')) total -= product()
    else break
  }
  if (Number.isFinite(total)) return { value: round2(total), problem: null }
  const problem = Number.isNaN(total)
    ? 'No es una cuenta válida.'
    : 'No se puede dividir entre cero.'
  return { value: NaN, problem }
}

/**
 * Writes an operator where the caret is, and after everything when all of it is selected, as a
 * field is on entering it. It replaces the operator just before it, except a «−» after × or ÷,
 * which is the sign of the next figure. Null when there is no figure to operate on.
 */
export function typeOperator(
  text: string,
  op: Operator,
  { start, end }: TextRange,
): TypedText | null {
  const whole = start === 0 && end === text.length
  let before = text.slice(0, whole ? end : start)
  const after = text.slice(end)
  if (op === '−' && /[×÷*/]\s*$/.test(before)) before += '-'
  else {
    before = before.replace(TRAILING_SYMBOLS, '')
    if (/\d/.test(before)) before = `${before.trimEnd()} ${op} `
    else if (op === '−') before = '-'
    else return null
  }
  return { text: before + after.trimStart(), caret: before.length }
}

/** Erases the operator before the caret with the spaces it was written with; null when there is none. */
export function eraseOperator(text: string, caret: number): TypedText | null {
  const before = text.slice(0, caret)
  const kept = before.replace(/ [+−×÷] $/, '')
  return kept === before ? null : { text: kept + text.slice(caret), caret: kept.length }
}

/** Where the figure of a sum around the caret, or the selection, starts and ends. */
export function figureAround(text: string, { start, end }: TextRange): TextRange {
  const before = /(?:.*[-+−×÷*/]\s*)?/s.exec(text.slice(0, start))![0]
  const after = /\s*[-+−×÷*/]/.exec(text.slice(end))
  return { start: before.length, end: after ? end + after.index : text.length }
}
