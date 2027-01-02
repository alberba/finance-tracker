import { describe, expect, it } from 'vitest'
import {
  flattenOperation,
  isCompleteOperation,
  nestOperation,
  type Operation,
} from '../../src/domain/transactions/operation'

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

  it('sin instrumento no hay anidado, aunque la operación sea completa', () => {
    const sinInstrumento = { side: 'buy' as const, units: 3, unitPrice: 99.5, fee: 0 }
    expect(isCompleteOperation(sinInstrumento)).toBe(true)
    expect(nestOperation(sinInstrumento)).toBeUndefined()
    expect(nestOperation({ ...sinInstrumento, instrumentId: '' })).toBeUndefined()
  })
})
