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
  await expect(invited).toHaveURL(/\/login$/)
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

test('an invitation that cannot be checked asks to try again', async ({ page }) => {
  executeSql('ALTER TABLE auth_invitation RENAME TO broken')
  try {
    await new AuthenticationPage(page).goto('/login?invitation=any')
    await expect(page.getByRole('alert')).toHaveText(
      'No se pudo comprobar la invitación. Inténtalo de nuevo.',
    )
  } finally {
    executeSql('ALTER TABLE broken RENAME TO auth_invitation')
  }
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
  await access.visitDemo()
  await page.getByRole('button', { name: 'Entrar con passkey' }).click()
  await access.expectOwnAccount()
})

test('creating an account after looking at the demo opens the account, not the demo', async ({
  page,
  context,
}) => {
  executeSql('UPDATE auth_policy SET public_registration = 1;')
  const email = `from-demo-${crypto.randomUUID()}@example.test`
  const access = new AuthenticationPage(page)
  await access.visitDemo()
  await access.signUp(email, 'first-password-for-e2e')
  const mailTab = await context.newPage()
  const opened = new AuthenticationPage(mailTab)
  await opened.verifyByLink(email)
  await opened.expectOwnAccount()
  await new FinanceTrackerPage(mailTab).addAccount({ name: 'Mi primera cuenta' })
  await expect
    .poll(async () => (await mailTab.request.get('/api/bootstrap')).text())
    .toContain('Mi primera cuenta')

  // Signed in, the demo opened on purpose still shows the demo, also after a reload.
  await mailTab.goto('/demo')
  await opened.expectDemo()
  await new FinanceTrackerPage(mailTab).reload()
  await opened.expectDemo()
})

test('the demo opened while signed in does not touch the connections of the account', async ({
  page,
}) => {
  const email = `demo-connections-${crypto.randomUUID()}@example.test`
  seedAdministrator(email)
  const access = new AuthenticationPage(page)
  await access.goto()
  await access.signIn(email)

  const asked: string[] = []
  page.on('request', (request) => {
    const { origin, pathname } = new URL(request.url())
    if (origin === new URL(page.url()).origin && pathname.startsWith('/api/'))
      asked.push(`${request.method()} ${pathname}`)
  })
  await page.goto('/demo')
  await access.expectDemo()
  asked.length = 0
  await access.openConnections()
  await expect(page.getByText('En la demo no se pueden cambiar las conexiones.')).toBeVisible()
  for (const name of ['Stock Events', 'Bitvavo'])
    await expect(access.connection(name)).toBeDisabled()
  expect(asked).toEqual([])

  await page.getByRole('button', { name: /^Salir/ }).click()
  await expect(access.demoNotice).toBeHidden()
  // The account may still open its own tour, which covers the page and goes to the Dashboard.
  await access.ready()
  await access.openConnections()
  await expect(access.connection('Stock Events')).toBeEnabled()
  await expect(page.getByText('En la demo no se pueden cambiar las conexiones.')).toBeHidden()
  await new FinanceTrackerPage(page).logout()
  await expect(page).toHaveURL(/\/login$/)
})

test('signing in by code or password after looking at the demo opens the account', async ({
  page,
}) => {
  executeSql('UPDATE auth_policy SET public_registration = 1;')
  const email = `back-from-demo-${crypto.randomUUID()}@example.test`
  const password = 'first-password-for-e2e'
  const access = new AuthenticationPage(page)
  await access.signUp(email, password)
  await access.verifyByCode(email)
  await access.expectOwnAccount()

  await new FinanceTrackerPage(page).logout()
  await access.visitDemo()
  await access.submitSignInCode(email)
  await access.expectOwnAccount()

  await new FinanceTrackerPage(page).logout()
  await access.visitDemo()
  await access.signInWithPassword(email, password)
  await access.expectOwnAccount()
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
  test(`visible ${provider} linking returns to settings, and signing in with it after the demo opens the account`, async ({
    page,
  }) => {
    const { email, access } = await admittedAdministrator(page)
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

    await new FinanceTrackerPage(page).logout()
    await access.visitDemo()
    await page
      .getByRole('button', {
        name: provider === 'google' ? 'Continuar con Google' : 'Continuar con GitHub',
      })
      .click()
    await access.expectOwnAccount()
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

for (const via of ['link', 'code', 'sign-in code'] as const) {
  test(`verifying by ${via} in another browser asks for a new password and opens the account`, async ({
    page,
    browser,
  }, info) => {
    executeSql('UPDATE auth_policy SET public_registration = 1;')
    const email = `other-browser-${crypto.randomUUID()}@example.test`
    const creator = await browser.newContext({ extraHTTPHeaders: authenticationHeaders(info) })
    await new AuthenticationPage(await creator.newPage()).signUp(email, 'first-password-for-e2e')
    const access = new AuthenticationPage(page)
    if (via === 'link') await access.verifyByLink(email)
    else if (via === 'sign-in code') {
      await access.goto()
      await access.submitSignInCode(email)
    } else {
      await access.signUp(email, 'second-password-for-e2e')
      await access.verifyByCode(email)
    }
    await expect(page.getByRole('heading', { name: 'Recupera tu acceso' })).toBeVisible()
    await expect(page.getByRole('status')).toContainText('No hemos podido confirmar')
    await expect(page.getByLabel('Correo electrónico')).toHaveValue(email)
    await access.ready()
    await access.chooseNewPassword(email)
    expect((await page.request.get('/api/session')).status()).toBe(200)
    await creator.close()
  })
}

test('a verification link opened before by someone else explains how to get in', async ({
  page,
  browser,
}, info) => {
  executeSql('UPDATE auth_policy SET public_registration = 1;')
  const email = `opened-before-${crypto.randomUUID()}@example.test`
  const access = new AuthenticationPage(page)
  await access.signUp(email, 'first-password-for-e2e')
  const other = await browser.newContext({ extraHTTPHeaders: authenticationHeaders(info) })
  await new AuthenticationPage(await other.newPage()).verifyByLink(email)
  await access.verifyByLink(email)
  await access.ready()
  await page.getByLabel('Correo electrónico').fill(email)
  await expect(page.getByText('Tu correo ya está verificado')).toBeVisible()
  await page.getByRole('button', { name: 'Recuperar acceso', exact: true }).click()
  await access.chooseNewPassword(email)
  await other.close()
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
