// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import { readoutCovers, readoutLean } from '../../src/neon/ui/chart-scrub'

describe('la fecha leída junto a las etiquetas del eje', () => {
  const may = { text: 'may 26', x: 33.3, lean: '-50%' }

  it('una fecha con año tapa la etiqueta vecina a la que una corta no llega', () => {
    expect(readoutCovers({ text: 'Diciembre 2025', x: 0 }, may, 358)).toBe(true)
    expect(readoutCovers({ text: 'Dic', x: 0 }, may, 358)).toBe(false)
  })

  it('se apoya en el borde solo cuando centrada se saldría', () => {
    const at = (x: number, width: number) => readoutLean('Febrero 2026', x, width)
    expect([at(16.7, 240), at(16.7, 600), at(95, 600)]).toEqual(['0%', '-50%', '-100%'])
  })
})
