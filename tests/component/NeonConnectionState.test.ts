import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { IntegrationConnectionState } from '../../src/lib/integration-types'
import NeonConnectionState from '../../src/neon/sections/settings/NeonConnectionState.vue'

const base: IntegrationConnectionState = {
  id: 'connection-1',
  provider: 'broker-x',
  accountId: 'account',
  settings: { timeZone: 'Europe/Madrid' },
  cursor: null,
  imported: true,
  syncsAutomatically: true,
  needsAttention: false,
  lastAttemptAt: '2026-09-26T08:42:00.000Z',
  lastAttemptStatus: 'warning',
  lastError: null,
  lastSuccessAt: '2026-09-26T08:42:00.000Z',
  lastCounts: { created: 3, updated: 1, unchanged: 7, skipped: 1 },
  skipped: [
    {
      id: 'op-skipped',
      connectionId: 'connection-1',
      provider: 'broker-x',
      externalId: 'ext-skip',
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
      compatibilityReason: 'Divisa no soportada.',
      version: 1,
    },
  ],
}

describe('estado genérico de conexión (#664)', () => {
  it('shows status, stamps, counters and skipped records and emits sync actions', async () => {
    const wrapper = mount(NeonConnectionState, { props: { connection: base } })
    expect(wrapper.get('[data-connection-status]').text()).toBe('Sincronizada con omitidas')
    const text = wrapper.text()
    expect(text).toContain('Último intento')
    expect(text).toContain('Última sincronización correcta')
    expect(text).toMatch(/Creadas\s*3/)
    expect(text).toMatch(/Omitidas\s*1/)
    expect(wrapper.get('[aria-label="Operaciones omitidas"]').text()).toContain('ext-skip')
    expect(wrapper.get('[aria-label="Operaciones omitidas"]').text()).toContain(
      'Divisa no soportada.',
    )
    const sync = wrapper.findAll('button').find((button) => button.text() === 'Sincronizar ahora')
    const retry = wrapper
      .findAll('button')
      .find((button) => button.text() === 'Reintentar omitidas')
    expect(retry!.element.closest('details')?.textContent).toContain('ext-skip')
    await sync!.trigger('click')
    await retry!.trigger('click')
    expect(wrapper.emitted('sync')).toHaveLength(1)
    expect(wrapper.emitted('retrySkipped')).toHaveLength(1)
  })

  it('says it syncs by itself only when the server does it', () => {
    const text = (syncsAutomatically: boolean) =>
      mount(NeonConnectionState, { props: { connection: { ...base, syncsAutomatically } } }).text()
    expect(text(true)).toContain('Se sincroniza sola cada 15 minutos.')
    expect(text(false)).not.toContain('Se sincroniza sola')
  })

  it('disables syncing while attention is required and passes attributes to the status', () => {
    const wrapper = mount(NeonConnectionState, {
      props: {
        connection: {
          ...base,
          needsAttention: true,
          lastAttemptStatus: 'attention',
          lastError: 'Clave rechazada.',
          skipped: [],
        },
      },
      attrs: { 'data-provider-status': '' },
    })
    expect(wrapper.get('[data-provider-status]').text()).toBe('Requiere atención')
    const sync = wrapper.findAll('button').find((button) => button.text() === 'Sincronizar ahora')
    expect(sync!.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Clave rechazada.')
    const lastAttempt = wrapper.findAll('dt').find((term) => term.text() === 'Último intento')
    expect(lastAttempt!.element.closest('details')).toBeNull()
  })
})
