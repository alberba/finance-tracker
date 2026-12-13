import { describe, expect, it } from 'vitest'
import {
  flattenOperation,
  isCompleteOperation,
  nestOperation,
  tradeDetailOf,
  type Operation,
} from '../../src/lib/operation'

const OPERATION: Operation = {
  instrumentId: 'catalog-1',
  side: 'buy',
  units: 10,
  unitPrice: 120.5,
  fee: 1.2,
}

describe('módulo de la Operación (#623)', () => {
  it('aplanar y anidar son inversas en una operación completa', () => {
    expect(flattenOperation(OPERATION)).toEqual(OPERATION)
    expect(nestOperation(flattenOperation(OPERATION))).toEqual(OPERATION)
    expect(flattenOperation(nestOperation(OPERATION))).toEqual(OPERATION)
  })

  it('una operación incompleta no se anida: la escritura la omite y conserva la guardada', () => {
    expect(nestOperation({ ...OPERATION, units: undefined })).toBeUndefined()
    expect(nestOperation({ ...OPERATION, unitPrice: Number.NaN })).toBeUndefined()
    expect(nestOperation(flattenOperation({ ...OPERATION, side: 'hold' }))).toBeUndefined()
    expect(isCompleteOperation({ side: 'sell', units: 2, unitPrice: 40 })).toBe(true)
    expect(isCompleteOperation({ side: 'sell', unitPrice: 40 })).toBe(false)
  })

  it('aplanar un lado desconocido lo omite: el lado es el del dominio (buy/sell/opening), no texto libre', () => {
    expect(flattenOperation({ ...OPERATION, side: 'hold' })).toEqual({
      instrumentId: 'catalog-1',
      units: 10,
      unitPrice: 120.5,
      fee: 1.2,
    })
  })

  it('sin instrumento no hay anidado, aunque la operación sea completa', () => {
    const sinInstrumento = { side: 'buy' as const, units: 3, unitPrice: 99.5, fee: 0 }
    expect(isCompleteOperation(sinInstrumento)).toBe(true)
    expect(nestOperation(sinInstrumento)).toBeUndefined()
    expect(nestOperation({ ...sinInstrumento, instrumentId: '' })).toBeUndefined()
  })

  it('aplanar una operación ausente no aporta campos y anidar sin comisión paga cero', () => {
    expect(flattenOperation(null)).toEqual({})
    expect(flattenOperation(undefined)).toEqual({})
    expect(
      nestOperation({ instrumentId: 'catalog-1', side: 'opening', units: 4, unitPrice: 25 }),
    ).toEqual({
      instrumentId: 'catalog-1',
      side: 'opening',
      units: 4,
      unitPrice: 25,
      fee: 0,
    })
    expect(tradeDetailOf(OPERATION, 'EUR')).toEqual({ ...OPERATION, currency: 'EUR' })
  })
})
