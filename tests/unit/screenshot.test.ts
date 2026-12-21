import { describe, expect, it } from 'vitest'
import {
  clickNamePattern,
  parseDrag,
  parseStep,
  shotName,
  shotUrl,
} from '../../scripts/screenshot.mjs'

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

  it('acepta el contador que un control añade a su nombre accesible', () => {
    expect(clickNamePattern('Conexiones').test('Conexiones')).toBe(true)
    expect(clickNamePattern('Conexiones').test('Conexiones 2')).toBe(true)
    expect(clickNamePattern('Conexiones').test('Conexiones avanzadas')).toBe(false)
    expect(clickNamePattern('Informe (PDF)').test('Informe (PDF) 3')).toBe(true)
    expect(clickNamePattern('Informe (PDF)').test('Informe PDF')).toBe(false)
  })

  it('lee los pasos de interacción en orden: clic, arrastre y espera', () => {
    expect(parseStep('click:Bitvavo')).toEqual({ kind: 'click', name: 'Bitvavo' })
    expect(parseStep('click:Nota: extra')).toEqual({ kind: 'click', name: 'Nota: extra' })
    expect(parseStep('drag:1210,150>260,300')).toEqual({
      kind: 'drag',
      from: { x: 1210, y: 150 },
      to: { x: 260, y: 300 },
    })
    expect(parseStep('wait:250')).toEqual({ kind: 'wait', ms: 250 })
    expect(parseDrag('12.5,20>30,40')).toEqual({
      from: { x: 12.5, y: 20 },
      to: { x: 30, y: 40 },
    })
    expect(() => parseDrag('12,20')).toThrow()
    expect(() => parseStep('voltear')).toThrow()
    expect(() => parseStep('wait:-1')).toThrow()
  })
})
