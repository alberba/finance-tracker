import { eraseOperator, figureAround, type TypedText } from '../../lib/sum-input'

export const PAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', '⌫'] as const

/** More digits than any figure of the app needs, and all the large one has room for. */
const MAX_LENGTH = 14

/**
 * What a key does to the text of a figure, with the caret or the selection where
 * it is: a digit, one decimal comma, or erase. A key that does not fit changes nothing.
 */
export function typeKey(
  text: string,
  key: string,
  { start, end, decimals }: { start: number; end: number; decimals: number },
): { text: string; caret: number } {
  const from = key === '⌫' && start === end ? Math.max(0, start - 1) : start
  let before = text.slice(0, from)
  const after = text.slice(end)
  if (key === ',') {
    if (/[.,]/.test(before + after)) return { text, caret: end }
    before = `${/\d$/.test(before) ? before : `${before}0`},`
  } else if (key !== '⌫') before = before === '0' ? key : before + key
  const next = before + after
  const typed = next.split(',')[1] ?? ''
  if (key !== '⌫' && (next.length > MAX_LENGTH || typed.length > decimals))
    return { text, caret: end }
  return { text: next, caret: before.length }
}

/** What a key does in a sum: what `typeKey` does to the figure the caret is in, or erase an operator. */
export function typeSumKey(
  text: string,
  key: string,
  { start, end, decimals }: { start: number; end: number; decimals: number },
): TypedText {
  const erased = key === '⌫' && start === end ? eraseOperator(text, start) : null
  if (erased) return erased
  const around = figureAround(text, { start, end })
  // A sign on its own belongs to no figure.
  if (key === '⌫' && start === end && start > 0 && around.start === start)
    return { text: text.slice(0, start - 1) + text.slice(end), caret: start - 1 }
  const typed = typeKey(text.slice(around.start, around.end), key, {
    start: start - around.start,
    end: end - around.start,
    decimals,
  })
  return {
    text: text.slice(0, around.start) + typed.text + text.slice(around.end),
    caret: around.start + typed.caret,
  }
}

/** The same figure with the other sign. */
export const flipSign = (text: string): string => (/^[-−]/.test(text) ? text.slice(1) : `-${text}`)
