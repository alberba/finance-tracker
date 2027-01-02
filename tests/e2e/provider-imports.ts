import { expect, type APIRequestContext } from '@playwright/test'
import { randomUUID } from 'node:crypto'

import { syncTestHeaders } from './seed-sync'

const ENDPOINT = '/api/integrations/bitvavo'

/** A purchase as the provider's history brings it. */
export const cryptoBuy = (transactionId: string, executedAt: string) => ({
  transactionId,
  executedAt,
  type: 'buy',
  priceCurrency: 'EUR',
  priceAmount: '50000',
  sentCurrency: 'EUR',
  sentAmount: '50',
  receivedCurrency: 'BTC',
  receivedAmount: '0.001',
  feesCurrency: 'EUR',
  feesAmount: '0.1',
})

/**
 * Connects a provider with its own accounts, with only its network replaced. Returns how to import
 * a history: the first time it is the initial import, and from then on a sync.
 */
export async function connectImports(request: APIRequestContext, email: string) {
  const accountId = randomUUID()
  const account = { name: 'Cripto', currency: 'EUR', openingBalance: 0 }
  const created = await request.post('/api/sync', {
    headers: await syncTestHeaders(request, email),
    data: {
      commands: [
        { id: accountId, kind: 'cash', ...account },
        { id: randomUUID(), kind: 'investment', ...account },
      ].map((data) => ({
        commandId: randomUUID(),
        action: 'create',
        entityType: 'account',
        data,
      })),
    },
  })
  expect(created.ok(), await created.text()).toBe(true)

  let imported = false
  return async (history: readonly ReturnType<typeof cryptoBuy>[]): Promise<void> => {
    const send = async (method: 'PUT' | 'POST', data: object) => {
      const response = await request.fetch(ENDPOINT, {
        method,
        data,
        headers: {
          'X-Test-User-Email': email,
          'X-Test-Bitvavo-History': JSON.stringify(history),
        },
      })
      expect(response.ok(), await response.text()).toBe(true)
      return response.json()
    }
    if (imported) return void (await send('POST', { action: 'sync' }))
    imported = true
    await send('PUT', {
      accountId,
      startDate: '2019-01-01',
      timeZone: 'Europe/Madrid',
      apiKey: 'clave-inventada',
      apiSecret: 'secreto-inventado',
    })
    const { id } = await send('POST', { action: 'preview' })
    await send('POST', { action: 'confirm', previewId: id, resolutions: [] })
  }
}
