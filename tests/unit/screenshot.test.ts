import { describe, expect, it } from 'vitest'
import { shotName, shotUrl } from '../../scripts/screenshot.mjs'

describe('bun run shot', () => {
  it('opens the demo when no account signs in, so the shot is not the login page', () => {
    expect(shotUrl('http://localhost:23094', '/movimientos')).toBe(
      'http://localhost:23094/movimientos?demo=1',
    )
    expect(shotUrl('http://localhost:23094', '/movimientos', { account: 'yo@x.es' })).toBe(
      'http://localhost:23094/movimientos',
    )
  })

  it('leaves the demo for an empty user, so the shot has no demo data', () => {
    expect(shotUrl('http://localhost:23094', '/inversion', { empty: true })).toBe(
      'http://localhost:23094/inversion',
    )
  })

  it('names what was clicked, so the states of a route do not overwrite each other', () => {
    expect(shotName('/inversion', 390, { click: ['Nueva operación|Apuntar'], empty: true })).toBe(
      'inversion-Nueva_operacion-vacio-390.png',
    )
  })

  it('names each shot by route and width so widths do not overwrite each other', () => {
    expect(shotName('/', 390)).toBe('inicio-390.png')
    expect(shotName('/inversion/', 1512, { theme: 'claro-hueso' })).toBe(
      'inversion-1512-claro-hueso.png',
    )
  })
})
