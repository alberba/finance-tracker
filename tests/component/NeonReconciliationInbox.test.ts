import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

import type { ReconciliationReview } from '../../src/lib/integration-types'
import NeonReconciliationInbox from '../../src/neon/sections/data/NeonReconciliationInbox.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'

const review: ReconciliationReview = {
  operation: {
    id: 'op-review',
    connectionId: 'connection-1',
    provider: 'bitvavo',
    externalId: 'ext-review',
    executedAt: '2026-03-12T10:00:00.000Z',
    timeZone: 'Europe/Madrid',
    side: 'buy',
    instrumentId: 'inst-btc',
    symbol: 'BTC',
    quantity: '2',
    unitPrice: '50',
    fee: '1',
    amount: '101',
    currency: 'EUR',
    compatibility: 'pending_review',
    compatibilityReason: 'Coincide con varios candidatos.',
  },
  reason: 'Coincide con varios candidatos.',
  proposals: [
    {
      kind: 'recurringOccurrence',
      id: 'occ-1',
      occurrenceId: 'occ-1',
      ruleId: 'rule-1',
      dueDate: '2026-03-10',
      distanceDays: 2,
      transactionId: null,
      accountId: 'inv',
      instrumentId: 'inst-btc',
      symbol: 'BTC',
      side: 'buy',
      plannedAmount: 100,
      description: 'Compra BTC recurrente',
    },
    {
      kind: 'manualMovement',
      id: 'tx-manual',
      transactionId: 'tx-manual',
      date: '2026-03-12',
      accountId: 'inv',
      instrumentId: 'inst-btc',
      symbol: 'BTC',
      side: 'buy',
      amount: 101,
      currency: 'EUR',
      description: 'Compra manual',
    },
  ],
  linkedMovement: null,
}

describe('bandeja de conciliación (#664)', () => {
  let fetchMock: Mock<(input: unknown, init?: RequestInit) => Promise<Response>>
  let reviewPending: boolean
  let listed: ReconciliationReview
  const mounted: Array<{ unmount(): void }> = []

  beforeEach(() => {
    setActivePinia(createPinia())
    reviewPending = true
    listed = review
    useFinancialStateStore().commitState((draft) => {
      draft.instruments = [
        {
          id: 'inst-btc',
          type: 'crypto',
          symbol: 'BTC',
          market: 'cripto',
          currency: 'EUR',
          active: true,
        },
      ]
      draft.recurringRules = [
        {
          id: 'rule-1',
          type: 'investment',
          accountId: 'inv',
          destinationAccountId: 'inv',
          categoryId: 'cat',
          description: 'Compra BTC recurrente',
          amount: 100,
          frequency: 'monthly',
          interval: 1,
          startDate: '2026-01-01',
          endDate: null,
          active: true,
          lastExecutionDate: null,
          nextOccurrenceDate: '2026-03-10',
        },
      ]
      draft.pendingMovements = [
        {
          id: 'occ-1',
          occurrenceKey: 'rule-1:2026-03-10',
          ruleId: 'rule-1',
          occurrenceDate: '2026-03-10',
          type: 'investment',
          accountId: 'inv',
          destinationAccountId: 'inv',
          categoryId: 'cat',
          description: 'Compra BTC recurrente',
          amount: 100,
          status: 'pending',
          createdAt: '2026-03-10T00:00:00.000Z',
          updatedAt: '2026-03-10T00:00:00.000Z',
          transactionId: null,
        },
      ]
    })
    fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/integrations/reconciliation')) {
        if (init?.method === 'POST') {
          reviewPending = false
          return Response.json({
            outcome: 'created',
            operationId: 'op-review',
            transactionId: 'tx-new',
            occurrenceId: 'occ-1',
            reason: null,
          })
        }
        return Response.json({ reviews: reviewPending ? [listed] : [] })
      }
      return Response.json({})
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
    vi.unstubAllGlobals()
  })

  function mountInbox() {
    const pinia = createPinia()
    const wrapper = mount(NeonReconciliationInbox, { global: { plugins: [pinia] } })
    mounted.push(wrapper)
    return { wrapper, sync: useSyncStore(pinia) }
  }

  it('lists provider, operation and candidates and resolves one through the service without leaving the row', async () => {
    const wrapper = mount(NeonReconciliationInbox, {
      attachTo: document.body,
      global: { plugins: [createPinia()] },
    })
    mounted.push(wrapper)
    await flushPromises()
    await vi.waitFor(() =>
      expect(wrapper.find('[data-reconciliation-item="op-review"]').exists()).toBe(true),
    )

    const item = wrapper.get('[data-reconciliation-item="op-review"]')
    expect(item.text()).toContain('Bitvavo')
    expect(item.text()).toContain('Compra BTC')
    expect(item.text()).toContain('Coincide con varios candidatos.')
    expect(item.text()).toContain('Ocurrencia recurrente · Compra BTC recurrente')
    expect(item.text()).toContain('vence 10 mar')
    expect(item.text()).toContain('planificado 100,00')
    expect(item.text()).toContain('Movimiento manual · Compra manual')
    expect(item.text()).toContain('12 mar')
    expect(item.text()).toContain('101,00')
    expect(item.find('[data-reconcile-create="op-review"]').exists()).toBe(true)

    const link = item
      .findAll('button')
      .find((button) =>
        button
          .attributes('aria-label')
          ?.startsWith('Vincular a la ocurrencia de Compra BTC recurrente'),
      )
    expect(link).toBeDefined()
    await link!.trigger('click')
    await flushPromises()
    await vi.waitFor(() =>
      expect(wrapper.find('[data-reconciliation-item="op-review"]').exists()).toBe(false),
    )

    const post = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(post).toBeDefined()
    expect(JSON.parse(String((post![1] as RequestInit).body))).toEqual({
      action: 'resolve',
      operationId: 'op-review',
      decision: { kind: 'linkOccurrence', occurrenceId: 'occ-1' },
    })
    expect(wrapper.get('[data-reconciliation-notice]').text()).toBe('Operación conciliada.')
  })

  it('says once what the candidates share with the operation and folds its identifier', async () => {
    const { wrapper } = mountInbox()
    await flushPromises()

    const recurring = wrapper.get('[data-reconciliation-candidate="occ-1"]').text()
    expect(recurring.match(/Compra BTC recurrente/g)).toHaveLength(1)
    expect(recurring).toContain('100,00')
    const manual = wrapper.get('[data-reconciliation-candidate="tx-manual"]').text()
    expect(manual).toContain('12 mar')
    expect(manual).not.toContain('101,00')
    const identifier = wrapper.findAll('details').find((d) => d.text().includes('ext-review'))
    expect(identifier?.attributes('open')).toBeUndefined()
    expect(wrapper.text().match(/ext-review/g)).toHaveLength(1)
    expect(identifier).toBeDefined()
  })

  it('takes no room when there is nothing to reconcile', async () => {
    reviewPending = false
    const wrapper = mount(NeonReconciliationInbox, { global: { plugins: [createPinia()] } })
    mounted.push(wrapper)
    await flushPromises()

    expect(wrapper.find('[data-reconciliation]').exists()).toBe(false)
  })

  it('says it could not load the operations even with none to show', async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ error: 'Servicio no disponible.' }, { status: 503 }),
    )
    const wrapper = mount(NeonReconciliationInbox, { global: { plugins: [createPinia()] } })
    mounted.push(wrapper)
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('Servicio no disponible.')
  })

  it('shows an operation that arrives with a sync while it is open', async () => {
    reviewPending = false
    const { wrapper, sync } = mountInbox()
    await flushPromises()
    expect(wrapper.find('[data-reconciliation]').exists()).toBe(false)

    reviewPending = true
    sync.revision = 1
    await flushPromises()

    expect(wrapper.find('[data-reconciliation-item="op-review"]').exists()).toBe(true)
  })

  it('asks again after a failed read, and not when there is nothing new', async () => {
    const online = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async () =>
      Response.json({ error: 'Servicio no disponible.' }, { status: 503 }),
    )
    const { wrapper, sync } = mountInbox()
    await flushPromises()

    fetchMock.mockImplementation(online)
    sync.lastCheckedAt = 1
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('[data-reconciliation-item="op-review"]').exists()).toBe(true)

    fetchMock.mockClear()
    sync.lastCheckedAt = 2
    await flushPromises()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stays silent without connection and loads when it comes back', async () => {
    const online = fetchMock.getMockImplementation()!
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const { wrapper, sync } = mountInbox()
    sync.connection = 'offline'
    await flushPromises()
    expect(wrapper.find('[data-reconciliation]').exists()).toBe(false)

    fetchMock.mockImplementation(online)
    sync.connection = 'online'
    await flushPromises()

    expect(wrapper.find('[data-reconciliation-item="op-review"]').exists()).toBe(true)
  })

  it('keeps the reason a decision failed when the next sync reloads the list', async () => {
    const { wrapper, sync } = mountInbox()
    await flushPromises()
    const serve = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) =>
      init?.method === 'POST'
        ? Response.json({ error: 'La operación ha cambiado.' }, { status: 409 })
        : serve(input, init),
    )
    await wrapper.get('[data-reconcile-create="op-review"]').trigger('click')
    await flushPromises()
    sync.revision = 2
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toBe('La operación ha cambiado.')
  })

  it('does not bring back a resolved operation when an older list arrives late', async () => {
    const { wrapper, sync } = mountInbox()
    await flushPromises()
    const serve = fetchMock.getMockImplementation()!
    let answerLate!: (response: Response) => void
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => (answerLate = resolve)),
    )
    sync.revision = 3
    await flushPromises()
    fetchMock.mockImplementation(serve)
    await wrapper.get('[data-reconcile-create="op-review"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-reconciliation-item="op-review"]').exists()).toBe(false)

    answerLate(Response.json({ reviews: [review] }))
    await flushPromises()

    expect(wrapper.find('[data-reconciliation-item="op-review"]').exists()).toBe(false)
  })

  it('offers only to keep the Movement of an operation that is already linked', async () => {
    listed = {
      ...review,
      proposals: [],
      linkedMovement: {
        transactionId: 'tx-linked',
        description: 'Compra de marzo',
        date: '2026-03-12',
        amount: 101,
        currency: 'EUR',
      },
    }
    const wrapper = mount(NeonReconciliationInbox, {
      attachTo: document.body,
      global: { plugins: [createPinia()] },
    })
    mounted.push(wrapper)
    await flushPromises()

    const item = wrapper.get('[data-reconciliation-item="op-review"]')
    expect(item.text()).toContain('Compra de marzo')
    const buttons = item.findAll('button')
    expect(buttons.map((button) => button.attributes('aria-label'))).toEqual([
      expect.stringMatching(/^Mantener el movimiento Compra de marzo del 12 mar/),
    ])
    await buttons[0].trigger('click')
    await flushPromises()

    const post = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(JSON.parse(String((post![1] as RequestInit).body))).toMatchObject({
      operationId: 'op-review',
      decision: { kind: 'linkMovement', transactionId: 'tx-linked' },
    })
  })
})
