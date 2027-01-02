import { describe, expect, it } from 'vitest'
import { round2 } from '../../src/lib/number'
import { computeInvestmentMovement } from '../../src/domain/investment/investment-movement'

describe('investment-movement helpers', () => {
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

  it('el medio céntimo de títulos × precio sube, como en el bróker', () => {
    const operation = { side: 'buy', symbol: 'VWCE', units: 0.1, unitPrice: 41.05, fee: 0 } as const

    expect(computeInvestmentMovement(operation).signedAmount).toBe(4.11)
    // The position, at that same price, is worth what was paid.
    expect(round2(0.1 * 41.05)).toBe(4.11)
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
})
