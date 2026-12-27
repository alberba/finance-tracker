import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import NeonReportsSection from '../../src/neon/sections/reports/NeonReportsSection.vue'
import { reportDetail, reportEntry, threadItem } from '../e2e/pages/reports-api'

enableAutoUnmount(afterEach)

let detail: Record<string, unknown>

beforeEach(() => {
  detail = reportDetail({
    thread: [threadItem({ id: 555, kind: 'reporter', author: 'Tú', editable: true })],
  })
  setActivePinia(createPinia())
  window.history.replaceState(null, '', '/reportes?reporte=901')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/seen')) return new Response(null, { status: 204 })
      if (init?.method && init.method !== 'GET')
        return Response.json({ ok: false, error: 'No se pudo consultar GitHub.' }, { status: 502 })
      if (url.endsWith('/901')) return Response.json({ ok: true, detail })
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

it('conserva la edición a medias al salir de «Mis reportes» y volver', async () => {
  const first = mount(NeonReportsSection, { attachTo: document.body })
  await flushPromises()
  await first.get('[data-thread-menu]').trigger('click')
  await first
    .findAll('button')
    .find((button) => button.text() === 'Editar')!
    .trigger('click')
  await first.get('[data-thread-item="555"] textarea').setValue('Texto a medio corregir')
  first.unmount()

  const again = mount(NeonReportsSection, { attachTo: document.body })
  await flushPromises()
  const editor = again.get<HTMLTextAreaElement>('[data-thread-item="555"] textarea')
  expect(editor.element.value).toBe('Texto a medio corregir')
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

it('enseña el título y las aclaraciones de un reporte borrado en GitHub', async () => {
  detail = {
    ...detail,
    report: {
      number: 901,
      unavailable: true,
      title: 'El gráfico no respeta el filtro',
      submittedAt: '2026-10-18T08:32:00.000Z',
      lastSeenAt: '2026-10-24T11:00:00.000Z',
      hasUpdates: false,
    },
    threadIssue: null,
    canComment: false,
  }
  const wrapper = mount(NeonReportsSection, { attachTo: document.body })
  await flushPromises()
  const shown = wrapper.get('[data-report-detail]')
  expect(shown.get('h2').text()).toBe('El gráfico no respeta el filtro')
  expect(shown.get('[data-thread-item="555"]').text()).toContain('Lo reproducimos')
  expect(shown.text()).toContain('ya no está disponible en GitHub')
  expect(shown.text()).not.toContain('Este reporte está cerrado')
})
