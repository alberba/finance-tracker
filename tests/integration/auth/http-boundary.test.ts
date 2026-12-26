import { inspect } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createTestDb, type TestDatabase } from '../server/setup'
import type { Db } from '../../../src/db/client'
import type { RuntimeEnv } from '../../../src/lib/server/runtime-env'
import { createAuthentication } from '../../../src/lib/server/auth/better-auth'
import {
  grantAdministrator,
  updateRegistrationPolicy,
} from '../../../src/db/repositories/authentication'
import { onRequest } from '../../../src/middleware'
import { GET as sessionRoute } from '../../../src/pages/api/session'
import { POST as accessRoute } from '../../../src/pages/api/auth/[...all]'
import { POST as recoveryRoute } from '../../../src/pages/api/recover-access'
import {
  GET as administrationRoute,
  POST as administrationAction,
} from '../../../src/pages/api/admin/registration'
import { runWithDb } from '../../../src/db/database'

let database: TestDatabase
vi.mock('../../../src/db/client', () => ({ getDb: () => database.db }))
const env: RuntimeEnv = {
  BETTER_AUTH_URL: 'http://localhost:4321',
  BETTER_AUTH_SECRET: 'real-test-secret-with-more-than-thirty-two-characters',
  RESEND_API_KEY: 'fixture',
  RESEND_FROM: 'access@example.com',
}
let auth: ReturnType<typeof createAuthentication>
let code = ''
vi.mock('resend', () => ({
  Resend: class {
    emails = {
      send: async ({ text }: { text: string }) => {
        code = text.match(/\b\d{6}\b/)![0]
        return { error: null }
      },
    }
  },
}))
beforeEach(async () => {
  database = createTestDb()
  await runWithDb(database.db as unknown as Db, updateRegistrationPolicy(true))
  auth = createAuthentication(database.db as unknown as Db, env, async ({ text }) => {
    code = text.match(/\b\d{6}\b/)![0]
  })
})
afterEach(() => {
  database.close()
  vi.useRealTimers()
})
async function login(email: string) {
  const post = (path: string, body: unknown) =>
    auth.handler(
      new Request(`http://localhost:4321/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:4321' },
        body: JSON.stringify(body),
      }),
    )
  await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  const response = await post('/sign-in/email-otp', { email, otp: code })
  const user = (await response.json()).user
  return {
    cookie: response.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; '),
    user,
  }
}
async function api(path: string, cookie: string, headerIdentity?: string) {
  const headers = new Headers({ cookie, accept: 'text/html' })
  if (headerIdentity) headers.set('X-Finance-User-Id', headerIdentity)
  const request = new Request(`http://localhost:4321${path}`, { headers })
  const locals = { runtimeEnv: env } as App.Locals
  const response = await onRequest(
    {
      request,
      locals,
      redirect: (url: string) => Response.redirect(`http://localhost:4321${url}`),
    } as never,
    () =>
      path.startsWith('/api/admin/')
        ? (administrationRoute({ locals } as never) as Promise<Response>)
        : (sessionRoute({ locals } as never) as Promise<Response>),
  )
  if (!(response instanceof Response))
    throw new Error('The middleware must return an HTTP response')
  return response
}
function rejectSessionWrites() {
  for (const operation of ['UPDATE', 'DELETE'])
    database.sqlite.exec(
      `CREATE TRIGGER full_disk_${operation} BEFORE ${operation} ON auth_session BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`,
    )
}
it('resolves financial API identity from the authenticated session', async () => {
  const first = await login('first@example.com')
  const second = await login('second@example.com')
  expect((await (await api('/api/session', first.cookie)).json()).user.id).toBe(first.user.id)
  expect((await (await api('/api/session', second.cookie)).json()).user.id).toBe(second.user.id)
  expect((await api('/api/sync', second.cookie, first.user.id)).status).toBe(401)
})
it('rejects administrator actions for an admitted ordinary user', async () => {
  const { cookie } = await login('ordinary@example.com')
  expect((await api('/api/admin/registration', cookie)).status).toBe(403)
})
it('hands out invitation links on the public origin, not on the one Astro sees behind the proxy', async () => {
  const { user } = await login('admin@example.com')
  await runWithDb(database.db as unknown as Db, grantAdministrator(user.id))
  const response = (await administrationAction({
    request: new Request('http://localhost:4321/api/admin/registration', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'create' }),
    }),
    locals: {
      runtimeEnv: { ...env, BETTER_AUTH_URL: 'https://finance.example.test' },
      principal: { userId: user.id, isAdmin: true },
    },
  } as never)) as Response
  const { url, token } = await response.json()
  expect(url).toBe(`https://finance.example.test/login?invitation=${token}`)
})
it('rejects a revoked session at the financial API boundary', async () => {
  const { cookie } = await login('revoked@example.com')
  await auth.handler(
    new Request('http://localhost:4321/api/auth/sign-out', {
      method: 'POST',
      headers: { cookie, origin: 'http://localhost:4321', 'content-type': 'application/json' },
      body: '{}',
    }),
  )
  expect((await api('/api/session', cookie)).status).toBe(401)
})
it('answers a database failure with a 500, never as an expired session', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { cookie } = await login('outage@example.com')
  database.sqlite.exec('ALTER TABLE auth_session RENAME TO broken')

  const request = await api('/api/session', cookie)
  expect(request.status).toBe(500)
  expect(request.headers.get('Content-Type')).toBe('application/json')

  const page = await api('/', cookie)
  expect(page.status).toBe(500)
  expect(page.headers.get('Content-Type')).toContain('text/html')
})
it('keeps a valid session readable when its renewal cannot be written', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
  const { cookie, user } = await login('full-disk@example.com')
  rejectSessionWrites()

  vi.setSystemTime(new Date('2026-10-07T00:00:00Z'))
  const response = await api('/api/session', cookie)
  expect(response.status).toBe(200)
  expect((await response.json()).user.id).toBe(user.id)
})
it('does not let an expired or missing session in when nothing can be written', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
  const expired = await login('expired@example.com')
  const missing = await login('missing@example.com')
  database.sqlite.prepare('DELETE FROM auth_session WHERE user_id = ?').run(missing.user.id)
  rejectSessionWrites()

  vi.setSystemTime(new Date('2026-10-07T00:00:00Z'))
  expect((await api('/api/session', missing.cookie)).status).toBe(401)
  // Better Auth cannot delete the expired row, so it answers a failure instead of «no session».
  vi.setSystemTime(new Date('2026-11-06T00:00:00Z'))
  expect((await api('/api/session', expired.cookie)).status).toBe(500)
})
it('records a failed session renewal without the data of the query', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
  const { cookie } = await login('renewal@example.com')
  rejectSessionWrites()

  vi.setSystemTime(new Date('2026-10-07T00:00:00Z'))
  await api('/api/session', cookie)
  const recorded = inspect(log.mock.calls, { depth: null })
  expect(recorded).toContain('[auth] ERROR')
  expect(recorded).toContain('SQLITE_CONSTRAINT_TRIGGER')
  expect(recorded).not.toMatch(/Failed query|params:/)
})
it.each(['sign-in', 'sign-up'])(
  'records a failed %s without the data of the query',
  async (action) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    database.sqlite.exec('ALTER TABLE auth_user RENAME TO broken')

    const request = new Request(`http://localhost:4321/api/auth/${action}/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:4321' },
      body: JSON.stringify({
        email: 'someone@example.com',
        password: 'an-invented-password',
        name: 'Someone',
      }),
    })
    const response = await accessRoute({ request, locals: { runtimeEnv: env } } as never)
    expect(response.status).toBe(503)
    const recorded = inspect(log.mock.calls, { depth: null })
    expect(recorded).toContain('SQLITE_ERROR')
    expect(recorded).not.toMatch(/Failed query|params:/)
  },
)
it('answers as a server failure a registration it cannot check', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const email = 'someone@example.com'
  const post = (path: string, body: unknown) =>
    accessRoute({
      request: new Request(`http://localhost:4321/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:4321' },
        body: JSON.stringify(body),
      }),
      locals: { runtimeEnv: env },
    } as never)
  await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  database.sqlite.exec('ALTER TABLE users RENAME TO broken')

  const response = await post('/sign-in/email-otp', { email, otp: code })
  expect(response.status).toBe(503)
  expect((await response.json()).message).toBe('El acceso no está disponible. Inténtalo de nuevo.')
  expect(inspect(log.mock.calls)).toContain('SQLITE_ERROR')
})
it('tells a wrong recovery code from a failure of the server', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const recover = async () =>
    recoveryRoute({
      request: new Request('http://localhost:4321/api/recover-access', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:4321' },
        body: JSON.stringify({
          email: 'someone@example.com',
          otp: '000000',
          password: 'an-invented-password',
        }),
      }),
      locals: { runtimeEnv: env },
    } as never)
  expect((await recover()).status).toBe(400)
  database.sqlite.exec('ALTER TABLE auth_verification RENAME TO broken')
  expect((await recover()).status).toBe(503)
})
it('renews an active session and expires an inactive one', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
  const { cookie } = await login('renew@example.com')
  vi.setSystemTime(new Date('2026-10-07T00:00:00Z'))
  const renewed = await api('/api/session', cookie)
  expect(renewed.status).toBe(200)
  expect(renewed.headers.getSetCookie().length).toBeGreaterThan(0)
  // Whoever opened the demo on purpose stays in it: only signing in leaves it.
  expect(renewed.headers.getSetCookie().join()).not.toContain('finance-demo-mode')
  vi.setSystemTime(new Date('2026-10-07T02:00:00Z'))
  const methods = await auth.handler(
    new Request('http://localhost:4321/api/auth/list-accounts', { headers: { cookie } }),
  )
  expect(methods.headers.getSetCookie()).toEqual([
    expect.stringContaining('better-auth.session_token='),
  ])
  vi.setSystemTime(new Date('2026-11-06T02:00:01Z'))
  expect((await api('/api/session', cookie)).status).toBe(401)
})
