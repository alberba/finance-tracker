import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

import type { IntegrationConnectionState } from '../../src/lib/integration-types'
import NeonBitvavoPanel from '../../src/neon/sections/settings/NeonBitvavoPanel.vue'

const base: IntegrationConnectionState = {
  id: 'connection-1',
  provider: 'bitvavo',
  accountId: 'account',
  settings: { startDate: '2019-01-01', timeZone: 'Europe/Madrid' },
  cursor: '2020-01-01T00:01:00.000Z',
  imported: true,
  needsAttention: false,
  lastAttemptAt: '2026-09-26T08:42:00.000Z',
  lastAttemptStatus: 'success',
  lastError: null,
  lastSuccessAt: '2026-09-26T08:42:00.000Z',
  lastCounts: { created: 3, updated: 1, unchanged: 7, skipped: 0 },
  skipped: [],
  version: 2,
}

let state: IntegrationConnectionState
let fetchMock: Mock<(input: unknown, init?: RequestInit) => Promise<Response>>
const mounted: Array<{ unmount(): void }> = []

beforeEach(() => {
  setActivePinia(createPinia())
  state = { ...base }
  fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) => {
    if (!init?.method || init.method === 'GET')
      return Response.json({
        configured: true,
        destinations: [{ id: 'account', name: 'Bitvavo EUR' }],
        connection: state,
      })
    const body = JSON.parse(String(init.body ?? '{}')) as { action?: string }
    if (body.action === 'sync' || body.action === 'retrySkipped') {
      if (state.needsAttention) return Response.json({ error: 'Clave rechazada.' }, { status: 422 })
      return Response.json({
        status: 'success',
        counts: { created: 1, updated: 0, unchanged: 7, skipped: 0 },
      })
    }
    return Response.json({})
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function mountPanel() {
  const wrapper = mount(NeonBitvavoPanel, { attachTo: document.body, props: { open: true } })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

describe('Bitvavo panel after the first import', () => {
  it('lists skipped operations with date, identity and reason and offers to retry them', async () => {
    state = {
      ...base,
      lastAttemptStatus: 'warning',
      lastCounts: { created: 0, updated: 0, unchanged: 2, skipped: 1 },
      skipped: [
        {
          id: 'operation-usd',
          connectionId: 'connection-1',
          provider: 'bitvavo',
          externalId: 'tx-usd',
          executedAt: '2020-01-02T10:00:00.000Z',
          timeZone: null,
          side: null,
          instrumentId: null,
          symbol: null,
          quantity: null,
          unitPrice: null,
          fee: null,
          amount: null,
          currency: null,
          compatibility: 'incompatible',
          compatibilityReason: 'Precio y comisión deben estar en EUR.',
          version: 1,
        },
      ],
    }
    const wrapper = await mountPanel()
    expect(wrapper.get('[data-bitvavo-status]').text()).toBe('Sincronizada con omitidas')
    const skipped = wrapper.get('[aria-label="Operaciones omitidas"]').text()
    expect(skipped).toContain('tx-usd')
    expect(skipped).toContain('Precio y comisión deben estar en EUR.')
    expect(skipped).toContain('11:00')
    const retry = wrapper.findAll('button').find((b) => b.text() === 'Reintentar omitidas')!
    await retry.trigger('click')
    await flushPromises()
    const posted = fetchMock.mock.calls.map(([, init]) => (init as RequestInit | undefined)?.body)
    expect(posted).toContain(JSON.stringify({ action: 'retrySkipped' }))
  })

  it('says once why a sync failed, beside the state', async () => {
    const wrapper = await mountPanel()
    const answer = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST') return answer(input, init)
      state = {
        ...base,
        needsAttention: true,
        lastAttemptStatus: 'attention',
        lastError: 'Clave rechazada.',
      }
      return Response.json({ error: 'Clave rechazada.' }, { status: 422 })
    })
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Sincronizar ahora')!
      .trigger('click')
    await flushPromises()

    expect(wrapper.text().match(/Clave rechazada\./g)).toHaveLength(1)
    expect(wrapper.get('[data-connection-state] [role="alert"]').text()).toBe('Clave rechazada.')
  })

  it('still says why when the failure never reached the server', async () => {
    const wrapper = await mountPanel()
    const answer = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') throw new TypeError('Failed to fetch')
      return answer(input, init)
    })
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Sincronizar ahora')!
      .trigger('click')
    await flushPromises()

    expect(wrapper.findAll('[role="alert"]')).toHaveLength(1)
  })

  it('keeps the focus on the connection after replacing the key folds the form', async () => {
    state = { ...base, needsAttention: true, lastAttemptStatus: 'attention' }
    const wrapper = await mountPanel()
    const submit = wrapper.get<HTMLButtonElement>('button[type="submit"]')
    submit.element.focus()
    state = { ...base, lastAttemptStatus: 'attention' }
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('details').attributes('open')).toBeUndefined()
    expect(document.activeElement).toBe(wrapper.get('summary').element)
  })

  it('proposes the zone of the browser to a new connection', async () => {
    const options = Intl.DateTimeFormat().resolvedOptions()
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...options,
      timeZone: 'America/Bogota',
    })
    fetchMock.mockImplementation(async () =>
      Response.json({ configured: false, destinations: [], connection: null }),
    )
    const wrapper = await mountPanel()

    const zone = wrapper.findAll('label').find((label) => label.text().includes('Zona horaria'))!
    expect(zone.get('input').element.value).toBe('America/Bogota')
  })
})
