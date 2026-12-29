import { describe, expect, it } from 'vitest'

import {
  unitShortfall,
  unitsHeldOn,
  type UnitTrade,
} from '../../src/domain/investment/unit-shortfall'

// Vender más títulos de los que constan en la fecha de la operación (R2-2).

const trade = (
  id: string,
  date: string,
  side: 'buy' | 'sell' | 'opening',
  units: number,
  changes: Partial<UnitTrade> = {},
): UnitTrade => ({
  id,
  type: 'investment',
  date,
  side,
  units,
  instrumentId: 'vwce',
  destinationAccountId: 'fondos',
  ...changes,
})

const january = trade('t1', '2026-01-10', 'buy', 6)

describe('títulos que faltan', () => {
  it.each([
    ['justo los que hay', trade('s', '2026-03-12', 'sell', 6), null],
    ['más de los que hay', trade('s', '2026-03-12', 'sell', 50), { held: 6, missing: 44 }],
    ['antes de comprarlos', trade('s', '2026-01-09', 'sell', 6), { held: 0, missing: 6 }],
    [
      'los de otra cuenta',
      trade('s', '2026-03-12', 'sell', 6, { destinationAccountId: 'otra' }),
      { held: 0, missing: 6 },
    ],
    [
      'los de otro instrumento',
      trade('s', '2026-03-12', 'sell', 6, { instrumentId: 'iwda' }),
      { held: 0, missing: 6 },
    ],
  ])('vender %s', (_, sale, expected) => {
    const found = unitShortfall([january], { added: [sale] })
    if (expected) expect(found).toMatchObject({ ...expected, date: sale.date })
    else expect(found).toBeNull()
  })

  it('una apertura cuenta desde el principio, sea cual sea su fecha', () => {
    const opening = trade('o', '2026-06-01', 'opening', 4)

    expect(unitShortfall([opening], { added: [trade('s', '2026-03-12', 'sell', 4)] })).toBeNull()
  })

  it('suma los decimales sin error: 0,1 + 0,2 − 0,3 deja 0 y un satoshi de más falta', () => {
    const held = [trade('a', '2026-01-10', 'buy', 0.1), trade('b', '2026-01-11', 'buy', 0.2)]

    expect(unitShortfall(held, { added: [trade('s', '2026-03-12', 'sell', 0.3)] })).toBeNull()
    expect(
      unitShortfall(held, { added: [trade('s', '2026-03-12', 'sell', 0.30000001)] }),
    ).toMatchObject({ held: 0.3, missing: 0.00000001 })
  })

  it('una venta con fecha anterior deja sin títulos a otra que ya estaba', () => {
    const later = trade('later', '2026-04-20', 'sell', 5)

    expect(
      unitShortfall([january, later], { added: [trade('s', '2026-03-12', 'sell', 4)] }),
    ).toMatchObject({ date: '2026-04-20', held: null, missing: 3 })
  })

  it('quitar o mover una compra dice qué venta posterior se queda sin títulos', () => {
    const sale = trade('s', '2026-03-12', 'sell', 4)
    const moved = { ...january, destinationAccountId: 'otra' }

    const missing = { date: '2026-03-12', held: null, missing: 4 }
    expect(unitShortfall([january, sale], { removed: [january] })).toMatchObject(missing)
    expect(unitShortfall([january, sale], { removed: [january], added: [moved] })).toMatchObject(
      missing,
    )
  })
})

describe('títulos que hay para «Vender todo»', () => {
  const position = { accountId: 'fondos', instrumentId: 'vwce' }

  it('cuenta la apertura y lo movido hasta ese día, solo de esa cuenta y ese instrumento', () => {
    const movements = [
      trade('o', '2026-06-01', 'opening', 4),
      january,
      trade('s', '2026-03-12', 'sell', 2.5),
      trade('later', '2026-03-13', 'buy', 100),
      trade('a', '2026-01-10', 'buy', 100, { destinationAccountId: 'otra' }),
      trade('i', '2026-01-10', 'buy', 100, { instrumentId: 'iwda' }),
    ]

    expect(unitsHeldOn(movements, position, '2026-03-12')).toBe(7.5)
  })

  it('sin movimientos, o vendidos de más, no hay nada que vender', () => {
    expect(unitsHeldOn([], position, '2026-03-12')).toBe(0)
    expect(
      unitsHeldOn([january, trade('s', '2026-01-11', 'sell', 9)], position, '2026-03-12'),
    ).toBe(0)
  })
})
