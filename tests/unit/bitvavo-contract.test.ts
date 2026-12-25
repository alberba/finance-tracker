import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { captureHistory, transactionSchema } from '../../scripts/lib/bitvavo-contract'
import fixture from './fixtures/bitvavo-synthetic.json'

const [buy, sell] = fixture.transactions.map((item) => transactionSchema.parse(item))

describe('herramienta de validación Bitvavo (evidencia sintética)', () => {
  it('pagina, firma la query enviada y elimina campos privados antes de conservar ejemplos', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          currentPage: 1,
          totalPages: 2,
          items: [{ ...buy, address: 'private' }, { type: 'deposit' }],
        }),
      )
      .mockResolvedValueOnce(Response.json({ currentPage: 2, totalPages: 2, items: [sell] }))
    const result = await captureHistory({
      key: 'test-key',
      secret: 'test-secret',
      fromDate: 0,
      toDate: 1000,
      request,
    })
    expect(result).toEqual([buy, sell])
    expect(request).toHaveBeenCalledTimes(2)
    const [url, options] = request.mock.calls[1]
    const headers = new Headers(options?.headers)
    expect(String(url)).toContain('page=2')
    expect(options?.method).toBe('GET')
    const expected = createHmac('sha256', 'test-secret')
      .update(
        `${headers.get('Bitvavo-Access-Timestamp')}GET${new URL(String(url)).pathname}${new URL(String(url)).search}`,
      )
      .digest('hex')
    expect(headers.get('Bitvavo-Access-Signature')).toBe(expected)
  })
})
