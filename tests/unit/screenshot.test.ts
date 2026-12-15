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

  it('names each shot by route and width so widths do not overwrite each other', () => {
    expect(shotName('/', 390)).toBe('inicio-390.png')
    expect(shotName('/inversion/', 1512, 'claro-hueso')).toBe('inversion-1512-claro-hueso.png')
  })
})
