import { describe, expect, it } from 'vitest'

import { thumbLength } from '../../src/neon/ui/scroll-bar'

describe('largo del pulgar de la barra de desplazamiento', () => {
  it.each([
    { caso: 'es la parte del contenido a la vista', view: 200, content: 1000, expected: 140 },
    { caso: 'no pasa del 40 % aunque casi quepa todo', view: 950, content: 1000, expected: 280 },
    { caso: 'no baja de 32 px en una lista muy larga', view: 700, content: 90_000, expected: 32 },
  ])('$caso', ({ view, content, expected }) => {
    expect(thumbLength(700, view, content)).toBe(expected)
  })
})
