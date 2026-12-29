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

/** The same figure with the other sign. */
export const flipSign = (text: string): string => (/^[-−]/.test(text) ? text.slice(1) : `-${text}`)
