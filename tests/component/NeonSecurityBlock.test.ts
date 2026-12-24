import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'

import { createTestPinia } from '../helpers/pinia'

let unmount = () => {}

afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
})

it('con la sesión caducada dice en español qué hacer', async () => {
  // The auth client keeps the `fetch` it finds when it loads, so it loads after the stub.
  vi.resetModules()
  // Better Auth's own answer to a request without a session.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) =>
      String(input instanceof Request ? input.url : input).endsWith('/api/session')
        ? Response.json({ user: { isAdmin: false }, authentication: 'better-auth' })
        : Response.json({ message: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401 }),
    ),
  )
  const { default: NeonSecurityBlock } =
    await import('../../src/neon/sections/settings/NeonSecurityBlock.vue')
  const pinia = createTestPinia()
  setActivePinia(pinia)
  const wrapper = mount(NeonSecurityBlock, { global: { plugins: [pinia] } })
  unmount = () => wrapper.unmount()

  await vi.waitFor(async () => {
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  })

  expect(wrapper.get('[role="alert"]').text()).toBe(
    'Tu sesión venció. Vuelve a entrar o recarga la página.',
  )
})
