import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'

import { createTestPinia } from '../helpers/pinia'

let unmount = () => {}

afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
})

const REGISTER_OPTIONS = {
  challenge: 'AAAA',
  rp: { id: 'localhost', name: 'Finanzas' },
  user: { id: 'AAAA', name: 'ana@example.test', displayName: 'ana@example.test' },
  pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  authenticatorSelection: { userVerification: 'required' },
}

/**
 * «Acceso y seguridad» with one passkey, over the real auth client: `create` is what the browser
 * does when asked for a new one (absent, it has no passkeys) and `refusal`, Better Auth's answer to
 * verifying it.
 */
async function openWithPasskeys(create?: () => Promise<unknown>, refusal?: object) {
  // The auth client keeps the `fetch` it finds when it loads, so it loads after the stub.
  vi.resetModules()
  vi.stubGlobal('PublicKeyCredential', create && class {})
  vi.stubGlobal('navigator', { onLine: true, userAgent: '', credentials: { create } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.endsWith('/api/session'))
        return Response.json({ user: { isAdmin: false }, authentication: 'better-auth' })
      if (url.includes('/list-user-passkeys'))
        return Response.json([{ id: 'llave', name: 'Portátil' }])
      if (url.includes('/get-session')) return Response.json(null)
      if (url.includes('/generate-register-options')) return Response.json(REGISTER_OPTIONS)
      if (url.includes('/verify-registration')) return Response.json(refusal, { status: 400 })
      return Response.json([])
    }),
  )
  const { default: NeonSecurityBlock } =
    await import('../../src/neon/sections/settings/NeonSecurityBlock.vue')
  const pinia = createTestPinia()
  setActivePinia(pinia)
  const wrapper = mount(NeonSecurityBlock, { global: { plugins: [pinia] } })
  unmount = () => wrapper.unmount()

  async function press(name: string): Promise<void> {
    const button = () =>
      wrapper
        .findAll('button')
        .find((item) => name === (item.attributes('aria-label') ?? item.text()))
    await vi.waitFor(async () => {
      await flushPromises()
      expect(button()).toBeDefined()
      expect(button()?.attributes('disabled')).toBeUndefined()
    })
    await button()!.trigger('click')
  }
  async function says(role: 'alert' | 'status'): Promise<string> {
    await vi.waitFor(async () => {
      await flushPromises()
      expect(wrapper.find(`[role="${role}"]`).exists()).toBe(true)
    })
    return wrapper.get(`[role="${role}"]`).text()
  }
  return { wrapper, press, says }
}

const failing = (name: string) => () => Promise.reject(new DOMException('In English', name))
const credential = async () => ({
  id: 'nueva',
  rawId: new ArrayBuffer(1),
  type: 'public-key',
  response: { attestationObject: new ArrayBuffer(1), clientDataJSON: new ArrayBuffer(1) },
  getClientExtensionResults: () => ({}),
})

it('cancelar la passkey nueva se dice sin alarma', async () => {
  const { wrapper, press, says } = await openWithPasskeys(failing('NotAllowedError'))
  await press('Añadir passkey')

  expect(await says('status')).toBe('No se ha añadido ninguna passkey.')
  expect(wrapper.findAll('[role="alert"]').map((item) => item.text())).toEqual([])
})

const RETRY = 'No se pudo comprobar la passkey. Inténtalo de nuevo.'
it.each([
  ['repetida', failing('InvalidStateError'), '', 'Este dispositivo ya tiene una passkey tuya.'],
  ['sin soporte del navegador', undefined, '', 'Este navegador no admite passkeys.'],
  ['con otro fallo del navegador', failing('DataError'), '', RETRY],
  [
    'con una sesión antigua',
    credential,
    'Session is not fresh',
    'Por seguridad, cierra sesión y vuelve a entrar.',
  ],
  [
    'con un fallo del servidor sin traducción',
    credential,
    'Resolved user is invalid',
    'No se pudo completar la operación. Inténtalo de nuevo.',
  ],
])('una passkey %s se explica en español', async (_case, create, message, text) => {
  const { press, says } = await openWithPasskeys(create, { message })
  await press('Añadir passkey')

  expect(await says('alert')).toBe(text)
})

it('lo que rechaza nuestro servidor se lee tal cual', async () => {
  const message = 'Verifica tu identidad y completa el registro antes de añadir una passkey.'
  const { press, says } = await openWithPasskeys(credential, { message, own: true })
  await press('Añadir passkey')

  expect(await says('alert')).toBe(message)
})

it('sin conexión lo dice, y la consola guarda el error', async () => {
  const { press, says } = await openWithPasskeys(credential)
  const failure = new TypeError('Failed to fetch')
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.anything(), expect.anything()))
  vi.mocked(fetch).mockRejectedValue(failure)
  await press('Añadir passkey')

  expect(await says('alert')).toBe('Sin conexión. Inténtalo de nuevo.')
  expect(logged).toHaveBeenCalledWith(expect.any(String), failure)
})
