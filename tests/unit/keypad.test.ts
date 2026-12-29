import { describe, expect, it } from 'vitest'

import { flipSign, typeKey } from '../../src/neon/ui/keypad'

/** Presses each key in turn, starting with the whole text selected, as the figure opens. */
function press(text: string, keys: string[], decimals = 2): string {
  let selection = { start: 0, end: text.length }
  for (const key of keys) {
    const typed = typeKey(text, key, { ...selection, decimals })
    text = typed.text
    selection = { start: typed.caret, end: typed.caret }
  }
  return text
}

describe('teclado de una cifra', () => {
  it.each<[string, string, string[], string]>([
    ['la primera tecla cambia lo que había', '1.200,00', ['5', '0'], '50'],
    ['borrar con todo marcado lo vacía', '120', ['⌫'], ''],
    ['borrar quita la última', '', ['1', '2', '⌫'], '1'],
    ['una coma sola lleva su cero', '', [',', '5'], '0,5'],
    ['solo cabe una coma', '', ['1', ',', '2', ',', '3'], '1,23'],
    ['no pasa de sus decimales', '', ['1', ',', '2', '3', '4'], '1,23'],
    ['un cero delante no se queda', '', ['0', '7'], '7'],
  ])('%s', (_, text, keys, expected) => expect(press(text, keys)).toBe(expected))

  it('escribe donde está el cursor', () => {
    expect(typeKey('15', '2', { start: 1, end: 1, decimals: 2 })).toEqual({ text: '125', caret: 2 })
  })

  it('cambia de signo y vuelve', () => {
    expect(flipSign('20')).toBe('-20')
    expect(flipSign(flipSign('20'))).toBe('20')
  })
})
