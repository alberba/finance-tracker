import { afterEach, beforeEach, expect, it } from 'vitest'
import { createTestDb, type TestDatabase } from '../server/setup'
import { createAuthentication } from '../../../src/lib/server/auth/better-auth'
import type { Db } from '../../../src/db/client'
import { runWithDb } from '../../../src/db/database'

let database: TestDatabase
let codes: Map<string, string>
let links: Map<string, string>
let auth: ReturnType<typeof createAuthentication>
beforeEach(() => {
  database = createTestDb()
  codes = new Map()
  links = new Map()
  auth = createAuthentication(
    database.db as unknown as Db,
    {
      BETTER_AUTH_URL: 'http://localhost:4321',
      BETTER_AUTH_SECRET: 'test-secret-with-at-least-thirty-two-characters',
    },
    async ({ email, text }) => {
      const code = text.match(/\b\d{6}\b/)?.[0]
      if (code) codes.set(email, code)
      const link = text.match(/https?:\S+/)?.[0]
      if (link) links.set(email, link)
    },
  )
})
afterEach(() => database.close())
async function post(path: string, body: unknown, cookie = '') {
  return auth.handler(
    new Request(`http://localhost:4321/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:4321', cookie },
      body: JSON.stringify(body),
    }),
  )
}
it('rejects a verified new registration without an invitation', async () => {
  await post('/email-otp/send-verification-otp', { email: 'new@example.com', type: 'sign-in' })
  const response = await post('/sign-in/email-otp', {
    email: 'new@example.com',
    otp: codes.get('new@example.com'),
  })
  expect(response.status).toBe(403)
  // The client shows a refusal as it comes only when it is marked as ours.
  expect(await response.json()).toMatchObject({ message: expect.any(String), own: true })
})

it('admits verified users with an invitation and preserves the financial principal', async () => {
  const { createInvitation, authenticatedPrincipal } =
    await import('../../../src/db/repositories/authentication')
  const { token } = await runWithDb(database.db as unknown as Db, createInvitation('administrator'))
  const email = 'invited@example.com'
  await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  const response = await auth.handler(
    new Request('http://localhost:4321/api/auth/sign-in/email-otp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:4321',
        cookie: `finance-invitation=${token}`,
      },
      body: JSON.stringify({ email, otp: codes.get(email) }),
    }),
  )
  expect(response.status).toBe(200)
  const body = await response.json()
  expect(
    await runWithDb(database.db as unknown as Db, authenticatedPrincipal(body.user.id)),
  ).toMatchObject({
    email,
    userId: body.user.id,
  })
})

it('keeps other sessions valid during ordinary email-code login', async () => {
  const { updateRegistrationPolicy } = await import('../../../src/db/repositories/authentication')
  await runWithDb(database.db as unknown as Db, updateRegistrationPolicy(true))
  const email = 'sessions@example.com'
  const signIn = async () => {
    await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
    return post('/sign-in/email-otp', { email, otp: codes.get(email) })
  }
  const first = await signIn()
  const cookie = first.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  await signIn()
  const session = await auth.handler(
    new Request('http://localhost:4321/api/auth/get-session', { headers: { cookie } }),
  )
  expect((await session.json()).user.email).toBe(email)
})

it('allows only the available invitation places across simultaneous completions', async () => {
  const { createInvitation, registrationAdministration } =
    await import('../../../src/db/repositories/authentication')
  const { token } = await runWithDb(
    database.db as unknown as Db,
    createInvitation('administrator', 1),
  )
  const emails = ['one@example.com', 'two@example.com']
  for (const email of emails)
    await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  const responses = await Promise.all(
    emails.map((email) =>
      auth.handler(
        new Request('http://localhost:4321/api/auth/sign-in/email-otp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:4321',
            cookie: `finance-invitation=${token}`,
          },
          body: JSON.stringify({ email, otp: codes.get(email) }),
        }),
      ),
    ),
  )
  expect(responses.map((response) => response.status).sort()).toEqual([200, 403])
  expect(
    (await runWithDb(database.db as unknown as Db, registrationAdministration())).invitations[0]
      .uses,
  ).toBe(1)
})

it('does not admit a password registration before email verification', async () => {
  const { updateRegistrationPolicy, registrationAdministration } =
    await import('../../../src/db/repositories/authentication')
  await runWithDb(database.db as unknown as Db, updateRegistrationPolicy(true))
  const response = await post('/sign-up/email', {
    email: 'password@example.com',
    name: 'Password',
    password: 'long-password-for-test',
  })
  expect(response.status).toBe(200)
  expect(
    (await runWithDb(database.db as unknown as Db, registrationAdministration())).invitations,
  ).toEqual([])
  const login = await post('/sign-in/email', {
    email: 'password@example.com',
    password: 'long-password-for-test',
  })
  expect(login.status).toBe(403)
})

it('revoked sessions cannot read the authenticated session endpoint', async () => {
  const { updateRegistrationPolicy } = await import('../../../src/db/repositories/authentication')
  await runWithDb(database.db as unknown as Db, updateRegistrationPolicy(true))
  const email = 'revoke@example.com'
  const login = async () => {
    await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
    const response = await post('/sign-in/email-otp', { email, otp: codes.get(email) })
    return response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
  }
  const first = await login()
  const second = await login()
  const revoke = await auth.handler(
    new Request('http://localhost:4321/api/auth/revoke-other-sessions', {
      method: 'POST',
      headers: {
        cookie: second,
        origin: 'http://localhost:4321',
        'content-type': 'application/json',
      },
      body: '{}',
    }),
  )
  expect(revoke.status).toBe(200)
  expect(
    await (
      await auth.handler(
        new Request('http://localhost:4321/api/auth/get-session', { headers: { cookie: first } }),
      )
    ).json(),
  ).toBeNull()
  expect(
    await (
      await auth.handler(
        new Request('http://localhost:4321/api/auth/get-session', { headers: { cookie: second } }),
      )
    ).json(),
  ).not.toBeNull()
})

it('email recovery closes previous sessions and allows a new password session', async () => {
  const { updateRegistrationPolicy } = await import('../../../src/db/repositories/authentication')
  await runWithDb(database.db as unknown as Db, updateRegistrationPolicy(true))
  const email = 'recovery@example.com'
  await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  const login = await post('/sign-in/email-otp', { email, otp: codes.get(email) })
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  await post('/email-otp/send-verification-otp', { email, type: 'forget-password' })
  const reset = await post('/email-otp/reset-password', {
    email,
    otp: codes.get(email),
    password: 'new-password-for-recovery',
  })
  expect(reset.status).toBe(200)
  expect(
    await (
      await auth.handler(
        new Request('http://localhost:4321/api/auth/get-session', { headers: { cookie } }),
      )
    ).json(),
  ).toBeNull()
  expect(
    (await post('/sign-in/email', { email, password: 'new-password-for-recovery' })).status,
  ).toBe(200)
})

it('checks the invitation again when verification completes after revocation', async () => {
  const { createInvitation, revokeInvitation, registrationAdministration } =
    await import('../../../src/db/repositories/authentication')
  const { token, id } = await runWithDb(
    database.db as unknown as Db,
    createInvitation('administrator'),
  )
  const email = 'revoked-invite@example.com'
  const response = await auth.handler(
    new Request('http://localhost:4321/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:4321',
        cookie: `finance-invitation=${token}`,
      },
      body: JSON.stringify({ email, name: 'Invited', password: 'valid-password-for-invite' }),
    }),
  )
  expect(response.status).toBe(200)
  await runWithDb(database.db as unknown as Db, revokeInvitation(id))
  await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  expect((await post('/sign-in/email-otp', { email, otp: codes.get(email) })).status).toBe(403)
  expect(
    (await runWithDb(database.db as unknown as Db, registrationAdministration())).invitations[0]
      .uses,
  ).toBe(0)
})

it('bounds verification attempts and refuses reuse of a consumed code', async () => {
  const { updateRegistrationPolicy } = await import('../../../src/db/repositories/authentication')
  await runWithDb(database.db as unknown as Db, updateRegistrationPolicy(true))
  const email = 'attempts@example.com'
  await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  const correct = codes.get(email)
  for (let attempt = 0; attempt < 5; attempt++) {
    expect(
      (await post('/sign-in/email-otp', { email, otp: correct === '000000' ? '111111' : '000000' }))
        .ok,
    ).toBe(false)
  }
  expect((await post('/sign-in/email-otp', { email, otp: correct })).ok).toBe(false)
})

it('does not complete admission or consume a place when email delivery fails', async () => {
  const { createInvitation, registrationAdministration } =
    await import('../../../src/db/repositories/authentication')
  const { token } = await runWithDb(database.db as unknown as Db, createInvitation('administrator'))
  const unavailable = createAuthentication(
    database.db as unknown as Db,
    {
      BETTER_AUTH_URL: 'http://localhost:4321',
      BETTER_AUTH_SECRET: 'test-secret-with-at-least-thirty-two-characters',
    },
    async () => {
      throw new Error('External delivery failure')
    },
  )
  const response = await unavailable.handler(
    new Request('http://localhost:4321/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:4321',
        cookie: `finance-invitation=${token}`,
      },
      body: JSON.stringify({
        email: 'undelivered@example.com',
        name: 'Undelivered',
        password: 'long-password-not-delivered',
      }),
    }),
  )
  expect(response.ok).toBe(false)
  expect(
    (await runWithDb(database.db as unknown as Db, registrationAdministration())).invitations[0]
      .uses,
  ).toBe(0)
})

it('shares rate limits between separate authentication instances backed by the same database', async () => {
  const second = createAuthentication(
    database.db as unknown as Db,
    {
      BETTER_AUTH_URL: 'http://localhost:4321',
      BETTER_AUTH_SECRET: 'test-secret-with-at-least-thirty-two-characters',
    },
    async () => {},
  )
  const requests = Array.from({ length: 8 }, (_, index) =>
    (index % 2 ? auth : second).handler(
      new Request('http://localhost:4321/api/auth/email-otp/send-verification-otp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:4321',
          'cf-connecting-ip': '198.51.100.27',
        },
        body: JSON.stringify({ email: `rate-${index}@example.com`, type: 'sign-in' }),
      }),
    ),
  )
  const responses = await Promise.all(requests)
  expect(responses.filter((response) => response.status === 200).length).toBeLessThanOrEqual(5)
  expect(responses.some((response) => response.status === 429)).toBe(true)
})

it('rate limits by the configured proxy header and ignores a forged cf-connecting-ip', async () => {
  const proxied = createAuthentication(
    database.db as unknown as Db,
    {
      BETTER_AUTH_URL: 'http://localhost:4321',
      BETTER_AUTH_SECRET: 'test-secret-with-at-least-thirty-two-characters',
      CLIENT_IP_HEADER: 'X-Real-IP',
    },
    async () => {},
  )
  const responses = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      proxied.handler(
        new Request('http://localhost:4321/api/auth/email-otp/send-verification-otp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:4321',
            'x-real-ip': '198.51.100.40',
            'cf-connecting-ip': `203.0.113.${index + 1}`,
          },
          body: JSON.stringify({ email: `proxy-${index}@example.com`, type: 'sign-in' }),
        }),
      ),
    ),
  )
  expect(responses.some((response) => response.status === 429)).toBe(true)
})

it('rejects an expired invitation without consuming a place', async () => {
  const { createInvitation, registrationAdministration } =
    await import('../../../src/db/repositories/authentication')
  const { authInvitation } = await import('../../../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { token, id } = await runWithDb(
    database.db as unknown as Db,
    createInvitation('administrator'),
  )
  await database.db
    .update(authInvitation)
    .set({ expiresAt: new Date(0) })
    .where(eq(authInvitation.id, id))
  const email = 'expired-invitation@example.com'
  await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  const response = await auth.handler(
    new Request('http://localhost:4321/api/auth/sign-in/email-otp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:4321',
        cookie: `finance-invitation=${token}`,
      },
      body: JSON.stringify({ email, otp: codes.get(email) }),
    }),
  )
  expect(response.status).toBe(403)
  expect(
    (await runWithDb(database.db as unknown as Db, registrationAdministration())).invitations[0]
      .uses,
  ).toBe(0)
})

const FIRST_PASSWORD = 'password-of-the-first-sign-up'
const SECOND_PASSWORD = 'password-of-the-second-sign-up'
async function openRegistration() {
  const { updateRegistrationPolicy } = await import('../../../src/db/repositories/authentication')
  await runWithDb(database.db as unknown as Db, updateRegistrationPolicy(true))
}
async function invite() {
  const { createInvitation } = await import('../../../src/db/repositories/authentication')
  const { id, token } = await runWithDb(
    database.db as unknown as Db,
    createInvitation('administrator'),
  )
  return { id, cookie: `finance-invitation=${token}` }
}
/** Signs up and returns the cookies that browser keeps. */
async function signUp(email: string, password: string, cookie = '') {
  const response = await post('/sign-up/email', { email, name: 'Name', password }, cookie)
  expect(response.status).toBe(200)
  return browserCookies(response)
}
function browserCookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
}
const verifications = {
  link: (email: string, cookie: string) =>
    auth.handler(new Request(links.get(email)!, { headers: { cookie } })),
  code: async (email: string, cookie: string) => {
    await post('/email-otp/send-verification-otp', { email, type: 'email-verification' })
    return post('/email-otp/verify-email', { email, otp: codes.get(email) }, cookie)
  },
  'sign-in code': async (email: string, cookie: string) => {
    await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
    return post('/sign-in/email-otp', { email, otp: codes.get(email) }, cookie)
  },
}
async function sessionEmail(response: Response) {
  const session = await auth.api.getSession({
    headers: new Headers({ cookie: browserCookies(response) }),
  })
  return session?.user.email
}
async function announcesRevokedPassword(response: Response) {
  if (response.status === 302)
    return response.headers.get('location') === '/login?choose-password=1'
  return (await response.json()).passwordRevoked === true
}

for (const [via, verify] of Object.entries(verifications)) {
  it(`verifying by ${via} from another browser drops the password set at sign-up`, async () => {
    await openRegistration()
    const email = 'owner@example.com'
    await signUp(email, FIRST_PASSWORD)
    const repeated = await signUp(email, SECOND_PASSWORD)

    const verified = await verify(email, repeated)

    expect(await sessionEmail(verified)).toBe(email)
    expect(await announcesRevokedPassword(verified)).toBe(true)
    expect((await post('/sign-in/email', { email, password: FIRST_PASSWORD })).status).toBe(401)
  })

  it(`verifying by ${via} in the browser that signed up keeps its password`, async () => {
    await openRegistration()
    const email = 'owner@example.com'
    const creator = await signUp(email, FIRST_PASSWORD)

    const verified = await verify(email, creator)

    expect(await sessionEmail(verified)).toBe(email)
    expect(await announcesRevokedPassword(verified)).toBe(false)
    expect((await post('/sign-in/email', { email, password: FIRST_PASSWORD })).status).toBe(200)
  })
}

for (const [via, verify] of Object.entries(verifications))
  for (const browser of ['the browser that signed up', 'another browser'] as const) {
    it(`verifying by ${via} from ${browser} with a revoked invitation changes nothing until there is a new one`, async () => {
      const { revokeInvitation } = await import('../../../src/db/repositories/authentication')
      const email = 'owner@example.com'
      const invitation = await invite()
      const creator = await signUp(email, FIRST_PASSWORD, invitation.cookie)
      const cookie = browser === 'another browser' ? '' : creator
      await runWithDb(database.db as unknown as Db, revokeInvitation(invitation.id))

      expect((await verify(email, cookie)).status).toBe(403)

      // 403: the password is right and the email is still unverified.
      expect((await post('/sign-in/email', { email, password: FIRST_PASSWORD })).status).toBe(403)
      const retried = await verify(email, `${cookie}; ${(await invite()).cookie}`)
      expect(await sessionEmail(retried)).toBe(email)
    })
  }

for (const access of ['public registration', 'an invitation'] as const) {
  it(`answers a repeated sign-up exactly like a new one with ${access}`, async () => {
    if (access === 'public registration') await openRegistration()
    const cookie = access === 'an invitation' ? (await invite()).cookie : ''
    const shape = async () => {
      const response = await post(
        '/sign-up/email',
        {
          email: 'owner@example.com',
          name: 'Name',
          password: FIRST_PASSWORD,
        },
        cookie,
      )
      const body = await response.json()
      return {
        status: response.status,
        headers: [...response.headers.keys()],
        body: { ...body, user: { ...body.user, id: '', createdAt: '', updatedAt: '' } },
        idLength: body.user.id.length,
        cookies: response.headers.getSetCookie().map((cookie) => {
          const [pair, ...attributes] = cookie.split('; ')
          const [name, value] = pair.split('=')
          return { name, parts: value.split('.').map((part) => part.length), attributes }
        }),
      }
    }

    const created = await shape()

    expect(created.cookies).toHaveLength(1)
    expect(await shape()).toEqual(created)
  })
}

it('protects the sign-up cookie and marks it Secure under HTTPS', async () => {
  await openRegistration()
  const secure = createAuthentication(
    database.db as unknown as Db,
    {
      BETTER_AUTH_URL: 'https://finance.example.com',
      BETTER_AUTH_SECRET: 'test-secret-with-at-least-thirty-two-characters',
    },
    async () => {},
  )
  const response = await secure.handler(
    new Request('https://finance.example.com/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://finance.example.com' },
      body: JSON.stringify({ email: 'o@example.com', name: 'Name', password: FIRST_PASSWORD }),
    }),
  )
  expect(response.headers.getSetCookie()).toEqual([
    expect.stringMatching(/; Max-Age=3600; Path=\/; HttpOnly; Secure; SameSite=Lax$/),
  ])
})

it('explains an already used link to whoever opens it without a session', async () => {
  await openRegistration()
  const email = 'owner@example.com'
  await signUp(email, FIRST_PASSWORD)
  const link = links.get(email)!
  const open = async (url: string, cookie = '') =>
    (await auth.handler(new Request(url, { headers: { cookie } }))).headers.get('location')
  const first = await verifications.link(email, '')

  expect(await open(link)).toBe('/login?verified=1')
  expect(await open(link, browserCookies(first))).toBe('/')
  expect(await open(link.replace('token=', 'token=x'))).toBe('/?error=INVALID_TOKEN')
})

it('confirming an already verified email from another browser keeps the password', async () => {
  await openRegistration()
  const email = 'owner@example.com'
  await verifications.link(email, await signUp(email, FIRST_PASSWORD))

  const confirmed = await verifications.code(email, '')

  expect(confirmed.status).toBe(200)
  expect(await announcesRevokedPassword(confirmed)).toBe(false)
  expect((await post('/sign-in/email', { email, password: FIRST_PASSWORD })).status).toBe(200)
})
