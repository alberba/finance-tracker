import { describe, expect, it } from 'vitest'
import {
  computeInvestmentMovement,
  normalizeInvestmentSide,
} from '../../src/scripts/investment-movements'

describe('investment-movements helpers', () => {
  it('calcula gasto dinámico de compra', () => {
    const computed = computeInvestmentMovement({
      side: 'buy',
      symbol: 'vwce',
      units: 3,
      unitPrice: 101.25,
      fee: 1.5,
    })

    expect(computed.signedAmount).toBe(305.25)
    expect(computed.description).toBe('Compra 3 VWCE')
    expect(computed.normalizedSymbol).toBe('VWCE')
  })

  it('calcula gasto dinámico de venta como negativo', () => {
    const computed = computeInvestmentMovement({
      side: 'sell',
      symbol: 'btc',
      units: 0.25,
      unitPrice: 20000,
      fee: 5,
    })

    expect(computed.signedAmount).toBe(-4995)
    expect(computed.description).toBe('Venta 0.25 BTC')
  })

  it('mantiene precisión en títulos pequeños', () => {
    const computed = computeInvestmentMovement({
      side: 'buy',
      symbol: 'ada',
      units: 0.00082023,
      unitPrice: 1000,
      fee: 0,
    })

    expect(computed.normalizedUnits).toBe(0.00082023)
    expect(computed.description).toBe('Compra 0.00082023 ADA')
    expect(computed.signedAmount).toBe(0.82)
  })

  it.each([
    ['buy', 1874.54],
    ['sell', -1872.66],
    ['opening', 0],
  ] as const)('en otra divisa, el importe (%s) es el total convertido', (side, amount) => {
    const operation = { side, symbol: 'MSFT', units: 10, unitPrice: 200, fee: 1 }
    const computed = computeInvestmentMovement({ ...operation, exchangeRate: 0.9368 })

    expect(computed.signedAmount).toBe(amount)
    // El precio y la comisión siguen en su moneda.
    expect(computed).toMatchObject({ normalizedUnitPrice: 200, normalizedFee: 1 })
  })

  it('normaliza side', () => {
    expect(normalizeInvestmentSide('sell')).toBe('sell')
    expect(normalizeInvestmentSide('otra-cosa')).toBe('buy')
  })

  it('conserva un precio unitario de 0,00001234 y calcula el importe en céntimos', () => {
    const computed = computeInvestmentMovement({
      side: 'buy',
      symbol: 'SHIB',
      units: 2_000_000,
      unitPrice: 0.00001234,
      fee: 0,
    })

    expect(computed.normalizedUnitPrice).toBe(0.00001234)
    expect(computed.signedAmount).toBe(24.68)
  })

  it('conserva hasta doce decimales en el precio unitario', () => {
    expect(
      computeInvestmentMovement({
        side: 'buy',
        symbol: 'SHIB',
        units: 1,
        unitPrice: 123.456789012345,
        fee: 0,
      }).normalizedUnitPrice,
    ).toBe(123.456789012345)
  })
})
