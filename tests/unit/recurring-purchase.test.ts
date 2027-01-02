import { describe, expect, it } from 'vitest'

import { purchaseDay, purchaseUnitPrice } from '../../src/domain/recurring/purchase'

describe('precio de una compra recurrente', () => {
  const price = (amount: number, units: number, fee = 0) =>
    purchaseUnitPrice({ amount, units, fee }, 'EUR')

  it('es el que enseña el bróker, con los decimales justos para dar el importe', () => {
    expect(price(55, 5.863539)).toBe(9.38)
    expect(price(1000, 106.292517)).toBe(9.408)
  })

  it('no cuenta la comisión', () => {
    expect(price(101, 10, 1)).toBe(10)
  })

  it('no hay precio sin títulos', () => {
    expect(price(55, 0)).toBeNull()
    expect(price(55, NaN)).toBeNull()
  })
})

describe('día de una compra recurrente', () => {
  it('pasa al lunes en fin de semana, salvo en cripto', () => {
    expect(purchaseDay('2027-01-16', 'etf')).toBe('2027-01-18')
    expect(purchaseDay('2027-01-17', 'etf')).toBe('2027-01-18')
    expect(purchaseDay('2027-01-15', 'etf')).toBe('2027-01-15')
    expect(purchaseDay('2027-01-16', 'crypto')).toBe('2027-01-16')
  })
})
