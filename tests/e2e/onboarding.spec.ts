import { randomUUID } from 'node:crypto'
import { test as base, expect, type APIRequestContext, type Page } from '@playwright/test'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'

type Entity = { id: string; version: number; name: string }
type Bootstrap = {
  settings: Record<string, number | string | null>
  twrLiquidityAccounts: Array<{ accountId: string }>
  accounts: Array<Entity & { isManualClose: number | boolean }>
  transactions: Entity[]
  categories: Array<Entity & { kind: string }>
}

const test = base.extend<{ email: string }>({
  email: async ({ browserName }, use) => {
    await use(`onboarding-${browserName}-${randomUUID()}@e2e.test`)
  },
  context: async ({ context, email }, use) => {
    await context.setExtraHTTPHeaders({ 'X-Test-User-Email': email })
    await use(context)
  },
})

const setup = (page: Page) => page.locator('dialog[data-setup]')
const resume = (page: Page) => page.getByRole('button', { name: 'Retomar puesta en marcha' })
const title = (page: Page) => setup(page).getByRole('heading', { level: 1 })

async function initialize(request: APIRequestContext) {
  const response = await request.post('/api/state/initialize', { data: {} })
  expect(response.ok()).toBe(true)
  return response.json()
}

async function bootstrap(request: APIRequestContext): Promise<Bootstrap> {
  const response = await request.get('/api/bootstrap')
  expect(response.ok()).toBe(true)
  return response.json()
}

// `/api/sync` requires the queue owner in `X-Finance-User-Id`, not just the
// test auth header; resolve it once per request context.
const identities = new WeakMap<APIRequestContext, Promise<string>>()

function identity(request: APIRequestContext): Promise<string> {
  let userId = identities.get(request)
  if (!userId) {
    userId = request.get('/api/session').then(async (response) => {
      expect(response.ok(), await response.text()).toBe(true)
      const body = (await response.json()) as { user: { id: string } }
      return body.user.id
    })
    identities.set(request, userId)
  }
  return userId
}

async function sync(request: APIRequestContext, commands: object[]) {
  const response = await request.post('/api/sync', {
    data: { commands },
    headers: { 'X-Finance-User-Id': await identity(request) },
  })
  expect(response.ok(), await response.text()).toBe(true)
  const body = await response.json()
  expect(body.results.map((result: { status: string }) => result.status)).toEqual(
    commands.map(() => 'applied'),
  )
}

async function expectSettings(
  request: APIRequestContext,
  settings: Record<string, number | string>,
) {
  await expect.poll(async () => (await bootstrap(request)).settings).toMatchObject(settings)
}

async function openSetup(page: Page) {
  const tracker = new FinanceTrackerPage(page, { preserveSetup: true })
  await tracker.goto()
  await expect(setup(page)).toBeVisible()
  return tracker
}

async function next(page: Page, label: 'Siguiente' | 'Saltar' | 'Entendido' = 'Siguiente') {
  await setup(page).getByRole('button', { name: label, exact: true }).click()
}

async function seedExistingData(request: APIRequestContext) {
  await sync(request, [
    {
      commandId: randomUUID(),
      action: 'create',
      entityType: 'account',
      data: { name: 'Cuenta existente', kind: 'cash', currency: 'EUR', openingBalance: 100 },
    },
    {
      commandId: randomUUID(),
      action: 'create',
      entityType: 'category',
      data: { name: 'Mi categoría', kind: 'expense' },
    },
  ])
  const data = await bootstrap(request)
  await sync(request, [
    {
      commandId: randomUUID(),
      action: 'create',
      entityType: 'transaction',
      data: {
        accountId: data.accounts[0].id,
        categoryId: data.categories[0].id,
        type: 'expense',
        date: '2026-10-01',
        description: 'Movimiento existente',
        amount: 10,
        currency: 'EUR',
      },
    },
  ])
}

test.describe('Puesta en marcha (sync)', () => {
  test('un usuario nuevo llega a «Listo» con su moneda, su tema y una cuenta de liquidez', async ({
    page,
    context,
    browser,
    email,
  }) => {
    await initialize(context.request)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const tracker = await openSetup(page)
    await setup(page).getByRole('button', { name: 'Empezar de cero' }).click()
    await expect(title(page)).toHaveText('Moneda y tema')
    await setup(page).getByRole('button', { name: 'USD' }).click()
    await setup(page)
      .getByRole('button', { name: /^Oscuro fuerte/ })
      .click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'oscuro-fuerte')
    await next(page)

    await expect(title(page)).toHaveText('Tus cuentas')
    const advance = setup(page).getByRole('button', { name: 'Siguiente', exact: true })
    await expect(advance).toBeDisabled()
    await setup(page).getByLabel('Nombre').fill('Cuenta nómina')
    await setup(page).getByLabel('Saldo actual').fill('1500')
    await setup(page).getByRole('button', { name: 'Añadir cuenta' }).click()
    await expect(setup(page).getByRole('list', { name: 'Cuentas creadas' })).toContainText(
      'Cuenta nómina',
    )
    await next(page)
    await expect(title(page)).toHaveText('Ingresos y gastos fijos')
    await next(page, 'Saltar')
    await expect(title(page)).toHaveText('¿Inviertes?')
    await setup(page).getByRole('button', { name: 'Sí, lo llevo a mano' }).click()
    for (const [name, symbol] of [
      ['Plan de pensiones', ''],
      ['Fondo indexado', 'VWCE.DE'],
    ]) {
      await setup(page).getByLabel('Nombre').fill(name)
      await setup(page).getByLabel('Valor actual').fill('500')
      await setup(page).getByLabel('Símbolo (opcional)').fill(symbol)
      await setup(page).getByRole('button', { name: 'Añadir activo' }).click()
      await expect(setup(page).getByRole('list', { name: 'Inversiones creadas' })).toContainText(
        name,
      )
    }
    await next(page)
    await expect(title(page)).toHaveText('Categorías')
    await next(page)
    await expect(title(page)).toHaveText('Listo')
    await next(page, 'Entendido')
    await expect(setup(page)).toBeHidden()

    await expectSettings(context.request, {
      currency: 'USD',
      theme: 'oscuro-fuerte',
      onboardingCompleted: 1,
    })
    const data = await bootstrap(context.request)
    // Only the investment with no symbol is closed by hand.
    expect(
      Object.fromEntries(data.accounts.map((item) => [item.name, Boolean(item.isManualClose)])),
    ).toEqual({ 'Cuenta nómina': false, 'Plan de pensiones': true, 'Fondo indexado': false })
    expect(data.twrLiquidityAccounts.map(({ accountId }) => accountId)).toEqual([
      data.accounts.find(({ name }) => name === 'Cuenta nómina')?.id,
    ])
    await expect(page.locator('#sidebar-sync-status')).toHaveText(/^Sincronizado ·/)
    await tracker.reload()
    await expect(setup(page)).toBeHidden()
    await expect(resume(page)).toHaveCount(0)

    // The theme is the user's: another device paints it too.
    const device = await browser.newContext({ extraHTTPHeaders: { 'X-Test-User-Email': email } })
    try {
      const devicePage = await device.newPage()
      await new FinanceTrackerPage(devicePage).goto()
      await expect(devicePage.locator('html')).toHaveAttribute('data-theme', 'oscuro-fuerte')
    } finally {
      await device.close()
    }
  })

  test('recargar a medias lo reabre en su paso, y el recorrido espera a que se cierre', async ({
    page,
    context,
  }) => {
    await initialize(context.request)
    const tracker = new FinanceTrackerPage(page, { preserveSetup: true, preserveTour: true })
    await tracker.goto()
    await setup(page).getByRole('button', { name: 'Empezar de cero' }).click()
    await next(page)
    await expect(title(page)).toHaveText('Tus cuentas')
    await expectSettings(context.request, { onboardingPresented: 1, onboardingStep: 2 })

    await tracker.reload()
    await expect(title(page)).toHaveText('Tus cuentas')
    const tour = page.locator('[data-tour-state]')
    await expect(tour).toHaveAttribute('data-tour-state', 'waiting')
    await setup(page).getByRole('button', { name: 'Ahora no' }).first().click()
    await expect(tour).toHaveAttribute('data-tour-state', 'open')
    await page.getByRole('button', { name: 'Saltar el recorrido' }).click()
    await expectSettings(context.request, { onboardingDismissed: 1, tourDesktopSeen: 1 })

    await tracker.reload()
    await expect(tour).toHaveAttribute('data-tour-state', 'idle')
    await expect(setup(page)).toBeHidden()
  })
  test('restaurar una copia lleva a «Listo» con los datos importados', async ({
    page,
    context,
    browser,
  }) => {
    const source = await browser.newContext({
      extraHTTPHeaders: { 'X-Test-User-Email': `onboarding-source-${randomUUID()}@e2e.test` },
    })
    try {
      await seedExistingData(source.request)
      const exported = await source.request.get('/api/data/export')
      expect(exported.ok()).toBe(true)
      const backup = await exported.body()
      await initialize(context.request)
      await openSetup(page)
      // Opening the wizard is itself a change; a restore is refused while any is still unsent.
      await expectSettings(context.request, { onboardingPresented: 1 })
      await expect(page.locator('#sidebar-sync-status')).toHaveText(/^Sincronizado ·/)
      const imported = page.waitForResponse((response) =>
        response.url().includes('/api/data/import?mode=replace'),
      )
      const reloaded = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
      await setup(page)
        .getByLabel('Copia de seguridad')
        .setInputFiles({ name: 'copia.json', mimeType: 'application/json', buffer: backup })
      expect((await imported).ok()).toBe(true)
      await reloaded
      await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()
      await expect(title(page)).toHaveText('Listo')
      await expect(setup(page).getByText('1 cuenta')).toBeVisible()
      await next(page, 'Entendido')
      await expectSettings(context.request, { onboardingCompleted: 1 })
      const restored = await bootstrap(context.request)
      expect(restored.accounts).toHaveLength(1)
      expect(restored.transactions).toHaveLength(1)
    } finally {
      await source.close()
    }
  })

  test('una cuenta o inversión escrita sin añadir no se descarta al seguir ni al ir atrás', async ({
    page,
    context,
  }) => {
    await initialize(context.request)
    await openSetup(page)
    await setup(page).getByRole('button', { name: 'Empezar de cero' }).click()
    await next(page)
    const name = setup(page).getByLabel('Nombre')
    await name.fill('Cuenta nómina')
    await setup(page).getByRole('button', { name: 'Añadir cuenta' }).click()
    await expect(name).toHaveValue('')
    await name.fill('Ahorro')
    await setup(page).getByLabel('Saldo actual').fill('4000')

    await next(page)
    await expect(title(page)).toHaveText('Tus cuentas')
    await expect(name).toBeFocused()
    await expect(name).toHaveAccessibleDescription('Añádela o bórrala antes de seguir.')

    await setup(page).getByRole('button', { name: 'Atrás' }).last().click()
    await expect(title(page)).toHaveText('Moneda y tema')
    await next(page)
    await expect(name).toHaveValue('Ahorro')
    await setup(page).getByRole('button', { name: 'Añadir cuenta' }).click()
    await expect(setup(page).getByRole('list', { name: 'Cuentas creadas' })).toContainText('Ahorro')
    await next(page)
    await expect(title(page)).toHaveText('Ingresos y gastos fijos')

    await next(page, 'Saltar')
    await setup(page).getByRole('button', { name: 'Sí, lo llevo a mano' }).click()
    await name.fill('Fondo indexado')
    await setup(page).getByRole('button', { name: 'Atrás' }).last().click()
    await expect(title(page)).toHaveText('Ingresos y gastos fijos')
    await next(page, 'Saltar')
    await expect(name).toHaveValue('Fondo indexado')
  })

  test('el símbolo dado en la puesta en marcha ya está en la apertura que falta', async ({
    page,
    context,
  }) => {
    await page.clock.setFixedTime(new Date('2026-12-26T12:00:00Z'))
    await initialize(context.request)
    const tracker = await openSetup(page)
    await setup(page).getByRole('button', { name: 'Empezar de cero' }).click()
    await next(page)
    await setup(page).getByLabel('Nombre').fill('Cuenta nómina')
    await setup(page).getByRole('button', { name: 'Añadir cuenta' }).click()
    await next(page)
    await next(page, 'Saltar')
    await setup(page).getByRole('button', { name: 'Sí, lo llevo a mano' }).click()
    await expect(
      setup(page).getByText('Para seguir la cotización, añade después tus títulos.'),
    ).toBeVisible()
    await setup(page).getByLabel('Nombre').fill('Fondo indexado')
    await setup(page).getByLabel('Valor actual').fill('3000')
    await setup(page).getByLabel('Símbolo (opcional)').fill('VWCE')
    await setup(page).getByRole('button', { name: 'Añadir activo' }).click()
    await next(page)
    await next(page)
    await next(page, 'Entendido')
    await page.getByRole('button', { name: 'Saltar el recorrido' }).click()

    await tracker.openWealth()
    const wealth = page.locator('#wealth')
    await wealth.getByRole('button', { name: 'Cerrar diciembre' }).first().click()
    await wealth.getByRole('button', { name: 'Faltan títulos anteriores a 2026' }).click()
    await expect(page.getByRole('dialog', { name: 'Apertura de VWCE' })).toBeVisible()
  })

  test.describe('en el móvil', () => {
    test.use({ viewport: { width: 390, height: 844 } })

    test('el foco sigue en el formulario de cuentas al plegarlo y al abrirlo', async ({
      page,
      context,
    }) => {
      await initialize(context.request)
      await openSetup(page)
      await setup(page).getByRole('button', { name: 'Empezar de cero' }).click()
      await next(page)
      const name = setup(page).getByLabel('Nombre')
      await name.fill('Cuenta nómina')
      await setup(page).getByLabel('Saldo actual').press('Enter')
      await expect(name).toBeHidden()
      const add = setup(page).getByRole('button', { name: 'Añadir cuenta' })
      await expect(add).toBeFocused()
      await add.press('Enter')
      await expect(name).toBeFocused()
    })
  })
})
