import { expect, it } from 'vitest'

import { hideFigures } from '../../src/neon/layout/capture-block'

it('tapa todas las cifras de la copia: textos, ejes de una gráfica y campos', () => {
  const copy = document.createElement('div')
  copy.innerHTML =
    '<p>Te quedan <b>1.475</b><small>,00 €</small></p><svg><text>20 mil €</text></svg><input value="35,50" placeholder="0,00">'
  hideFigures(copy)
  expect(copy.textContent).toBe('Te quedan •.•••,•• €•• mil €')
  expect(copy.querySelector('input')?.outerHTML).not.toMatch(/\d/)
})
