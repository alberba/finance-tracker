import { formatDecimalInput, parseMoneyInput } from '../../lib/number'
import {
  eraseOperator,
  OPERATOR_KEYS,
  typeOperator,
  type Operator,
  type TextRange,
  type TypedText,
} from '../../lib/sum-input'

/** The amount an empty field shows («1.513,69»), as text to go on from; empty when it is none. */
export function amountToEdit(placeholder: string): string {
  const value = parseMoneyInput(placeholder)
  return Number.isNaN(value) ? '' : formatDecimalInput(value)
}

/**
 * What a key does in a field that takes sums, when it is not what the browser would do: an
 * operator goes on from the amount there is, even if it is all selected or only shown
 * (`placeholder`), and erasing takes an operator whole. A «−» over the whole
 * amount starts a negative one. Null leaves the key to the browser.
 */
export function sumKey(event: InputEvent, placeholder: string): TypedText | null {
  const { value, selectionStart, selectionEnd } = event.target as HTMLInputElement
  const range = { start: selectionStart ?? value.length, end: selectionEnd ?? value.length }
  if (event.inputType === 'deleteContentBackward')
    return range.start === range.end ? eraseOperator(value, range.start) : null
  const op = event.inputType === 'insertText' && OPERATOR_KEYS[event.data ?? '']
  if (!op) return null
  if (op === '−' && range.start === 0 && range.end === value.length) return { text: '-', caret: 1 }
  return operateOn(value, op, range, placeholder) ?? { text: value, caret: range.end }
}

/** Writes an operator after the figure there is or, in an empty field, after the one it shows. */
export function operateOn(
  text: string,
  op: Operator,
  range: TextRange,
  placeholder: string,
): TypedText | null {
  if (text) return typeOperator(text, op, range)
  const shown = amountToEdit(placeholder)
  return typeOperator(shown, op, { start: shown.length, end: shown.length })
}
