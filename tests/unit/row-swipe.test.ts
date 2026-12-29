import { describe, expect, it } from 'vitest'

import { swipeOutcome } from '../../src/neon/ui/row-swipe'

const WIDTH = 360

describe('soltar una fila deslizada', () => {
  it.each([
    ['un roce la devuelve a su sitio', 20, 0.1, 'close'],
    ['flojo deja el botón a la vista', 100, 0.4, 'open'],
    ['flojo hacia el otro lado, también', -100, -0.4, 'open'],
    ['un tirón fuerte hace la acción aunque sea corto', 100, 1.2, 'act'],
    ['pasada la mitad la hace aunque el dedo vaya despacio', -200, 0, 'act'],
    ['si el dedo vuelve atrás no hace nada, por lejos que esté', 200, -0.5, 'close'],
  ] as const)('%s', (_, offset, velocity, outcome) => {
    expect(swipeOutcome(offset, WIDTH, velocity)).toBe(outcome)
  })
})
