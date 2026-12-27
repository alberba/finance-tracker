import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import NeonReportsSection from '../../src/neon/sections/reports/NeonReportsSection.vue'
import { reportDetail, reportEntry, threadItem } from '../e2e/pages/reports-api'

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState(null, '', '/reportes?reporte=901')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/seen')) return new Response(null, { status: 204 })
      if (init?.method && init.method !== 'GET')
        return Response.json({ ok: false, error: 'No se pudo consultar GitHub.' }, { status: 502 })
      if (url.endsWith('/901')) {
        const own = threadItem({ id: 555, kind: 'reporter', author: 'Tú', editable: true })
        return Response.json({ ok: true, detail: reportDetail({ thread: [own] }) })
      }
      return Response.json({
        ok: true,
        reports: [reportEntry()],
        hasMore: false,
        nextCursor: null,
        unseenCount: 0,
        fetchedAt: '2026-10-24T12:00:00.000Z',
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

it('enseña cada error una sola vez y en el formulario que falló', async () => {
  const wrapper = mount(NeonReportsSection, { attachTo: document.body })
  await flushPromises()
  const alerts = () => wrapper.findAll('[role="alert"]')
  const composer = () => wrapper.get('[aria-labelledby="reports-composer-title"]')
  const item = () => wrapper.get('[data-thread-item="555"]')

  await composer().get('textarea').setValue('Ocurre solo en móvil.')
  await composer().get('form').trigger('submit')
  await flushPromises()
  expect(alerts()).toHaveLength(1)
  expect(composer().get('[role="alert"]').text()).toBe('No se pudo consultar GitHub.')

  await item().get('[data-thread-menu]').trigger('click')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === 'Editar')!
    .trigger('click')
  await item().get('textarea').setValue('Texto corregido')
  await item().get('form').trigger('submit')
  await flushPromises()
  expect(alerts()).toHaveLength(1)
  expect(item().get('[role="alert"]').text()).toBe('No se pudo consultar GitHub.')
})

it('reintentar la misma aclaración repite su identificador; cambiarla lo renueva', async () => {
  const wrapper = mount(NeonReportsSection, { attachTo: document.body })
  await flushPromises()
  const composer = wrapper.get('[aria-labelledby="reports-composer-title"]')
  const send = async (text: string) => {
    await composer.get('textarea').setValue(text)
    await composer.get('form').trigger('submit')
    await flushPromises()
    const [, init] = vi.mocked(fetch).mock.lastCall!
    return JSON.parse(String(init?.body)).requestId as string
  }
  const first = await send('Ocurre en móvil')
  expect(await send('Ocurre en móvil')).toBe(first)
  expect(await send('Ocurre en móvil y en tableta')).not.toBe(first)
})

it('avisa al elegir un fichero que no es una imagen, aunque su extensión lo diga', async () => {
  const wrapper = mount(NeonReportsSection, { attachTo: document.body })
  await flushPromises()
  const composer = wrapper.get('[aria-labelledby="reports-composer-title"]')
  const input = composer.get<HTMLInputElement>('input[type="file"]')
  const files = [new File(['no soy una imagen'], 'captura.png', { type: 'image/png' })]
  Object.defineProperty(input.element, 'files', { value: files })
  await input.trigger('change')
  await vi.waitFor(() =>
    expect(composer.get('[role="alert"]').text()).toBe(
      '«captura.png» no es una imagen PNG, JPEG, WebP o GIF.',
    ),
  )
})
