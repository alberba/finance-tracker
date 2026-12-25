import { test, expect, type TestInfo } from '@playwright/test'
import Database from 'better-sqlite3'
import { resolve } from 'node:path'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { AuthenticationPage } from './pages/AuthenticationPage'

function authenticationHeaders(info: TestInfo) {
  let hash = 0
  for (const character of info.testId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  return { 'X-Test-Client-IP': `198.18.${hash % 254}.${(Math.floor(hash / 254) % 254) + 1}` }
}
test.beforeEach(async ({ context }, info) => {
  executeSql('DELETE FROM auth_invitation; UPDATE auth_policy SET public_registration = 0;')
  await context.setExtraHTTPHeaders(authenticationHeaders(info))
})

function seedAdministrator(email: string) {
  const id = crypto.randomUUID()
  const sql = `INSERT INTO users(id,email,created_at,updated_at) VALUES('${id}','${email}','2026-10-06T00:00:00Z','2026-10-06T00:00:00Z');
INSERT INTO auth_user(id,name,email,email_verified,created_at,updated_at) VALUES('${id}','Admin','${email}',1,1791244800000,1791244800000);
INSERT INTO auth_admission(user_id,created_at) VALUES('${id}',1791244800000);
INSERT INTO auth_role(user_id,role) VALUES('${id}','admin');
UPDATE auth_policy SET public_registration = 0;`
  executeSql(sql)
}
/** Writes to the server's SQLite directly, as another process sharing the WAL file. */
function executeSql(sql: string) {
  const sqlite = new Database(resolve(process.env.AUTH_TEST_STATE_PATH!, 'finance.sqlite'))
  try {
    sqlite.pragma('busy_timeout = 5000')
    sqlite.exec(sql)
  } finally {
    sqlite.close()
  }
}

test('private pages and financial APIs require a Better Auth session @smoke', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)
  // The form must have hydrated before the page counts as loaded.
  await new AuthenticationPage(page).ready()
  await expect(page.getByLabel('Contraseña', { exact: true })).toBeVisible()
  expect((await page.request.get('/api/bootstrap')).status()).toBe(401)
})

test('shows a copyable technical reference for a failed provider callback', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const reference = 'a1234567890abcdef1234567890abcde'
  await new AuthenticationPage(page).goto(`/login?error=oauth_error&ref=${reference}`)
  await expect(page.getByRole('alert')).toContainText('No se pudo completar el acceso')
  await page.getByRole('button', { name: 'Copiar referencia técnica' }).click()
  await expect(page.getByRole('status')).toHaveText('Copiado.')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(reference)
})

test('retries the access code after a network failure without reloading', async ({ page }) => {
  let offline = true
  await page.route(/\/authentication\.[^/]*(js|ts)/, (route) =>
    offline ? route.abort('internetdisconnected') : route.continue(),
  )
  await page.route('**/api/auth/sign-in/email', (route) =>
    route.fulfill({ status: 401, json: { message: 'Correo o contraseña incorrectos.' } }),
  )
  const access = new AuthenticationPage(page)
  await access.goto()
  await access.submitPassword('retry@example.test', 'test-password')
  await expect(page.getByRole('alert')).toContainText('conexión')

  offline = false
  const reachedServer = page.waitForRequest('**/api/auth/sign-in/email')
  await page.getByRole('button', { name: 'Entrar en Finanzas', exact: true }).click()
  await reachedServer
})

test('shows a technical reference when the sign-in server is unavailable', async ({ page }) => {
  const reference = 'abcdef0123456789abcdef0123456789'
  await page.route('**/api/auth/sign-in/email', (route) =>
    route.fulfill({
      status: 503,
      json: { message: 'El acceso no está disponible. Inténtalo de nuevo.', own: true, reference },
    }),
  )
  const access = new AuthenticationPage(page)
  await access.goto()
  await access.submitPassword('access-failure@example.test', 'test-password')
  await expect(page.getByRole('alert')).toHaveText(
    'El acceso no está disponible. Inténtalo de nuevo.',
  )
  await expect(page.getByText(reference, { exact: true })).toBeVisible()
})

test('the login shows the error for wrong credentials and stays on /login @smoke', async ({
  page,
}) => {
  const email = `admin-${crypto.randomUUID()}@example.test`
  seedAdministrator(email)
  const access = new AuthenticationPage(page)
  await access.goto()
  await page.getByLabel('Correo electrónico').fill(email)
  await page.getByLabel('Contraseña', { exact: true }).fill('not-the-password')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toHaveText('El correo o la contraseña no son correctos.')
  await expect(page.getByLabel('Contraseña', { exact: true })).toBeFocused()
  await expect(page).toHaveURL(/\/login$/)
  expect((await page.request.get('/api/session')).status()).toBe(401)
})

test('signing out with another tab open deletes the local data and reaches the login', async ({
  page,
  context,
}) => {
  const email = `admin-${crypto.randomUUID()}@example.test`
  seedAdministrator(email)
  const access = new AuthenticationPage(page)
  await access.goto()
  await access.signIn(email)
  const otherTab = await context.newPage()
  await otherTab.goto('/')
  await new AuthenticationPage(otherTab).ready()
  expect(await access.localDatabases()).not.toEqual([])

  await new FinanceTrackerPage(page).logout()

  await expect(page).toHaveURL(/\/login$/)
  await expect(otherTab).toHaveURL(/\/login$/)
  expect(await access.localDatabases()).toEqual([])
})

test('what is edited after the session expires reaches the server on signing in again', async ({
  page,
  context,
}) => {
  const email = `admin-${crypto.randomUUID()}@example.test`
  seedAdministrator(email)
  const access = new AuthenticationPage(page)
  await access.goto()
  await access.signIn(email)
  await expect(access.sessionNotice).toBeHidden()
  const otherTab = await context.newPage()
  await otherTab.goto('/')
  const other = new AuthenticationPage(otherTab)
  await other.ready()

  executeSql(
    `DELETE FROM auth_session WHERE user_id = (SELECT id FROM auth_user WHERE email = '${email}')`,
  )
  await expect(access.sessionNotice).toContainText('Sesión caducada', { timeout: 15_000 })
  await expect(other.sessionNotice).toBeVisible({ timeout: 15_000 })
  await new FinanceTrackerPage(page).addAccount({ name: 'Hucha sin sesión' })

  await access.sessionNotice.getByRole('link', { name: 'Volver a entrar' }).click()
  await access.signIn(email)

  await expect
    .poll(async () => (await page.request.get('/api/bootstrap')).text())
    .toContain('Hucha sin sesión')
  await expect(access.sessionNotice).toBeHidden()
  // The tab left behind notices when the user comes back to it. Playwright keeps
  // every page focused, so the browser's event is dispatched by hand.
  await otherTab.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(other.sessionNotice).toBeHidden()
})

test('security settings explain in Spanish that the session expired', async ({ page }) => {
  const email = `admin-${crypto.randomUUID()}@example.test`
  seedAdministrator(email)
  const access = new AuthenticationPage(page)
  await access.goto()
  await access.signIn(email)
  await access.ready()
  await access.openSecurity()
  await expect(page.getByText('Esta sesión', { exact: true })).toBeVisible()

  executeSql(
    `DELETE FROM auth_session WHERE user_id = (SELECT id FROM auth_user WHERE email = '${email}')`,
  )
  await page.getByRole('button', { name: 'Añadir passkey' }).click()

  await expect(page.getByRole('alert').filter({ hasText: 'Vuelve a entrar' })).toBeVisible()
  await expect(page.getByText('Unauthorized')).toHaveCount(0)
})

test('the dashboard opens with the code the login already downloaded', async ({ page }) => {
  const email = `admin-${crypto.randomUUID()}@example.test`
  seedAdministrator(email)
  const access = new AuthenticationPage(page)
  await access.goto()
  await expect.poll(() => access.dashboardCodeDownloaded()).toBeGreaterThan(0)
  await access.signIn(email)
  expect(await access.dashboardCodeDownloaded()).toBe(0)
})

async function admittedAdministrator(page: import('@playwright/test').Page) {
  const email = `admin-${crypto.randomUUID()}@example.test`
  seedAdministrator(email)
  const access = new AuthenticationPage(page)
  await access.goto()
  await access.signIn(email)
  await new AuthenticationPage(page).openSecurity()
  return { email, access }
}

test('invitation registration grants private access without administrator controls @smoke', async ({
  page,
  browser,
}, info) => {
  const { access: admin } = await admittedAdministrator(page)
  const url = await admin.createInvitation()
  const context = await browser.newContext({ extraHTTPHeaders: authenticationHeaders(info) })
  const invited = await context.newPage()
  const access = new AuthenticationPage(invited)
  await access.goto(url)
  await access.signIn(`invited-${crypto.randomUUID()}@example.test`)
  await new AuthenticationPage(invited).openSecurity()
  await expect(invited.getByRole('heading', { name: 'Dispositivos y sesiones' })).toBeVisible()
  await expect(invited.getByRole('heading', { name: 'Invitaciones y registro' })).toHaveCount(0)
  await context.close()
})

test('revoked invitation refuses new admission', async ({ page, browser }, info) => {
  const { access: admin } = await admittedAdministrator(page)
  const url = await admin.createInvitation()
  await page.getByRole('button', { name: 'Revocar invitación' }).first().click()
  await page.getByText(/^Ver anteriores/).click()
  await expect(page.getByText('Revocada', { exact: true }).first()).toBeVisible()
  const context = await browser.newContext({ extraHTTPHeaders: authenticationHeaders(info) })
  const invited = await context.newPage()
  await invited.goto(url)
  await expect(invited.getByRole('alert')).toContainText(/invitación/i)
  expect((await context.request.get('/api/session')).status()).toBe(401)
  await context.close()
})

test('passkey registration and login use a verified virtual authenticator', async ({
  page,
  context,
}) => {
  const { access } = await admittedAdministrator(page)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  await page.getByRole('button', { name: 'Añadir passkey' }).click()
  await expect(page.getByRole('button', { name: /^Eliminar la passkey/ })).toBeVisible()
  await page.getByRole('button', { name: 'Añadir passkey' }).click()
  await expect(page.getByText('Este dispositivo ya tiene una passkey tuya.')).toBeVisible()

  // The browser answers a cancelled dialog and a user it could not verify the same way.
  await access.goto()
  await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false })
  await page.getByRole('button', { name: 'Entrar con passkey' }).click()
  await expect(page.getByRole('status')).toHaveText('No se ha usado ninguna passkey.')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: true })
  await page.getByRole('button', { name: 'Entrar con passkey' }).click()
  await expect(page).toHaveURL(/\/$/)
  await access.ready()
})

test('cancelled passkey registration leaves no credential', async ({ page, context }) => {
  await admittedAdministrator(page)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: false,
    },
  })
  await page.getByRole('button', { name: 'Añadir passkey' }).click()
  // Cancel the platform ceremony at the browser boundary; the server remains real.
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'))
  })
  await new FinanceTrackerPage(page).reload()
  await new AuthenticationPage(page).ready()
  await new AuthenticationPage(page).openSecurity()
  await expect(page.getByRole('button', { name: 'Añadir passkey' })).toBeEnabled()
  await expect(page.getByRole('button', { name: /^Eliminar la passkey/ })).toHaveCount(0)
})

for (const kind of ['selected', 'others'] as const) {
  test(`revoking ${kind} sessions invalidates the other device`, async ({
    page,
    browser,
  }, info) => {
    const { email } = await admittedAdministrator(page)
    const other = await browser.newContext({ extraHTTPHeaders: authenticationHeaders(info) })
    const otherPage = await other.newPage()
    const access = new AuthenticationPage(otherPage)
    await access.goto()
    await access.signIn(email)
    await new FinanceTrackerPage(page).reload()
    await new AuthenticationPage(page).ready()
    await new AuthenticationPage(page).openSecurity()
    await page
      .getByRole('button', {
        name: kind === 'selected' ? 'Cerrar esta sesión' : 'Cerrar las demás sesiones',
        exact: true,
      })
      .click()
    await expect(page.getByText('Otra sesión', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Cerrar las demás sesiones' })).toHaveCount(0)
    expect((await other.request.get('/api/session')).status()).toBe(401)
    expect((await page.request.get('/api/session')).status()).toBe(200)
    await other.close()
  })
}

test('recovery invalidates previous sessions and opens a new one', async ({
  page,
  browser,
}, info) => {
  const { email, access } = await admittedAdministrator(page)
  const previousDevice = await browser.newContext({ extraHTTPHeaders: authenticationHeaders(info) })
  await previousDevice.addCookies(await page.context().cookies())
  await access.recover(email)
  expect((await previousDevice.request.get('/api/session')).status()).toBe(401)
  expect((await page.request.get('/api/session')).status()).toBe(200)
  await previousDevice.close()
})

for (const provider of ['google', 'github']) {
  test(`visible ${provider} linking navigates to the provider and returns to settings`, async ({
    page,
  }) => {
    const { email } = await admittedAdministrator(page)
    const authorization =
      provider === 'google'
        ? 'https://accounts.google.com/o/oauth2/v2/auth**'
        : 'https://github.com/login/oauth/authorize**'
    await page.route(authorization, (route) => {
      const url = new URL(route.request().url())
      const callback = new URL(url.searchParams.get('redirect_uri')!)
      callback.searchParams.set('state', url.searchParams.get('state')!)
      callback.searchParams.set('code', email)
      return route.fulfill({ status: 302, headers: { location: callback.href }, body: '' })
    })
    await page
      .getByRole('button', { name: provider === 'google' ? 'Vincular Google' : 'Vincular GitHub' })
      .click()
    await expect(page).toHaveURL(/\/$/)
    await new AuthenticationPage(page).ready()
    await new AuthenticationPage(page).openSecurity()
    await expect(
      page
        .locator('[data-settings-methods] > div')
        .filter({ hasText: new RegExp(provider, 'i') })
        .filter({ hasText: /Vinculado/ }),
    ).toBeVisible()
  })
}

test('public registration verifies a password account before granting financial access', async ({
  page,
  browser,
}, testInfo) => {
  const namespace = `public-${testInfo.workerIndex}-${crypto.randomUUID()}`
  const administratorEmail = `${namespace}@example.test`
  seedAdministrator(administratorEmail)
  const access = new AuthenticationPage(page)
  await access.goto()
  await access.signIn(administratorEmail)
  await new AuthenticationPage(page).openSecurity()
  await page.getByRole('button', { name: 'Abrir registro público' }).click()
  await expect(page.getByRole('button', { name: 'Cerrar registro público' })).toBeVisible()
  const context = await browser.newContext({ extraHTTPHeaders: authenticationHeaders(testInfo) })
  const invited = await context.newPage()
  const invitedAccess = new AuthenticationPage(invited)
  await invitedAccess.goto()
  await invited.getByRole('button', { name: 'Crear cuenta', exact: true }).click()
  const email = `password-${namespace}@example.test`
  await invited.getByLabel('Correo electrónico').fill(email)
  await invited.getByLabel('Contraseña', { exact: true }).fill('verified-password-for-e2e')
  await invited
    .getByRole('form', { name: 'Acceso a Finanzas' })
    .getByRole('button', { name: 'Crear cuenta' })
    .click()
  await expect(invited.getByRole('heading', { name: 'Revisa tu correo' })).toBeVisible()
  const verification = invited.getByRole('note', { name: 'Verificación del correo' })
  await expect(verification).toContainText(email)
  await expect(verification).toContainText('mira en spam')
  await expect(invited.getByLabel('Contraseña', { exact: true })).toHaveCount(0)
  await expect(invited.getByRole('status')).toContainText('Verifica tu correo')
  await expect(invited.getByRole('button', { name: 'Recuperar acceso', exact: true })).toHaveCount(
    0,
  )
  await invited.getByText('Prefiero usar un código', { exact: true }).click()
  await expect(invited.getByRole('button', { name: 'Verificar correo', exact: true })).toBeVisible()
  await expect(invited.getByLabel('Código de seis cifras')).toBeDisabled()
  expect((await context.request.get('/api/bootstrap')).status()).toBe(401)
  const pendingContext = await browser.newContext({
    extraHTTPHeaders: authenticationHeaders(testInfo),
  })
  const pendingPage = await pendingContext.newPage()
  await new AuthenticationPage(pendingPage).goto()
  await pendingPage.getByLabel('Correo electrónico').fill(email)
  await pendingPage.getByLabel('Contraseña', { exact: true }).fill('verified-password-for-e2e')
  await pendingPage.getByRole('button', { name: 'Entrar en Finanzas', exact: true }).click()
  await expect(pendingPage.getByRole('heading', { name: 'Revisa tu correo' })).toBeVisible()
  await expect(pendingPage.getByRole('note', { name: 'Verificación del correo' })).toContainText(
    email,
  )
  await pendingContext.close()
  const port = Number(process.env.AUTH_TEST_PORT ?? 4466) + 1
  const mail = await page.request.get(
    `http://127.0.0.1:${port}/mail?email=${encodeURIComponent(email)}`,
  )
  const url = (await mail.json()).text.replace('Verifica tu correo: ', '')
  await invited.goto(url)
  await invitedAccess.ready()
  expect((await context.request.get('/api/session')).status()).toBe(200)
  await page.getByRole('button', { name: 'Cerrar registro público' }).click()
  await expect(page.getByRole('button', { name: 'Abrir registro público' })).toBeVisible()
  expect((await context.request.get('/api/session')).status()).toBe(200)
  await context.close()
})

test('two verified registrations cannot consume the same last invitation place', async ({
  page,
  browser,
}, info) => {
  await admittedAdministrator(page)
  const result = await page.request.post('/api/admin/registration', {
    data: { action: 'create', maxUses: 1, days: 7 },
  })
  expect(result.status()).toBe(201)
  const invitation = await result.json()
  const contexts = await Promise.all([
    browser.newContext({ extraHTTPHeaders: authenticationHeaders(info) }),
    browser.newContext({ extraHTTPHeaders: authenticationHeaders(info) }),
  ])
  const emails = contexts.map(() => `race-${crypto.randomUUID()}@example.test`)
  for (const [index, context] of contexts.entries()) {
    await context.addCookies([
      {
        name: 'finance-invitation',
        value: new URL(invitation.url).searchParams.get('invitation')!,
        url: 'http://localhost:' + (process.env.AUTH_TEST_PORT ?? 4466),
      },
    ])
    const response = await context.request.post('/api/auth/email-otp/send-verification-otp', {
      headers: { origin: 'http://localhost:' + (process.env.AUTH_TEST_PORT ?? 4466) },
      data: { email: emails[index], type: 'sign-in' },
    })
    expect(response.status(), await response.text()).toBe(200)
  }
  const codes = await Promise.all(
    emails.map((email) => new AuthenticationPage(page).deliveredCode(email)),
  )
  const responses = await Promise.all(
    contexts.map((context, index) =>
      context.request.post('/api/auth/sign-in/email-otp', {
        headers: { origin: 'http://localhost:' + (process.env.AUTH_TEST_PORT ?? 4466) },
        data: { email: emails[index], otp: codes[index] },
      }),
    ),
  )
  expect(responses.map((response) => response.status()).sort()).toEqual([200, 403])
  const administration = await (await page.request.get('/api/admin/registration')).json()
  expect(
    administration.invitations.find((item: { id: string }) => item.id === invitation.id).uses,
  ).toBe(1)
  // Full, it admits nobody else: there is nothing left to revoke.
  await new FinanceTrackerPage(page).reload()
  await new AuthenticationPage(page).openSecurity()
  const invitations = page.locator('[data-settings-invitations]')
  await invitations.getByText(/^Ver anteriores/).click()
  await expect(invitations.getByText('1 de 1 plazas usadas')).toBeVisible()
  await expect(invitations.getByRole('button', { name: 'Revocar invitación' })).toHaveCount(0)
  await Promise.all(contexts.map((context) => context.close()))
})
