import { test, expect } from './fixtures'
import { editScenarioState } from './seed-sync'
import type { FinanceTrackerPage } from './pages/FinanceTrackerPage'

/**
 * The cover of Inversión in the mobile frame (#438), and an
 * asset's detail (#440), in the mobile project. The clock sits on
 * 20 March 2026, the newest month of the seed. Figures are the view-model's
 * unit tests'; here, what the user does and what they get.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

// How the return is measured is the link at the end of the gain line.
const method = (tracker: FinanceTrackerPage, name: string) =>
  tracker.investmentSection.getByRole('button', { name })

test.beforeEach(async ({ tracker }) => {
  await tracker.openInvestment()
})

test('abre un activo desde la portada, entra en sus movimientos y vuelve con atrás y con la flecha', async ({
  page,
  tracker,
}) => {
  const bar = page.locator('[data-mobile-app-bar]')
  await expect(
    tracker.investmentSection.getByRole('heading', { name: 'Inversión', level: 1 }),
  ).toBeVisible()

  await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()
  await expect(page).toHaveURL(/\/inversion\?activo=[^&]+$/)
  // The detail header in the top bar: the arrow and the asset, nothing on the right.
  await expect(bar.getByRole('link', { name: 'Volver a Inversión' })).toBeVisible()
  await expect(bar.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(
    tracker.investmentSection.getByRole('heading', { name: 'Inversión', level: 1 }),
  ).toHaveCount(0)
  await expect(
    tracker.investmentSection.getByRole('heading', { name: 'Tu posición' }),
  ).toBeVisible()
  await expect(tracker.investmentSection.getByText('Has puesto', { exact: true })).toBeVisible()
  // The movements with no instrument close the account's positions as one row.
  await expect(tracker.uninstrumentedPosition).toContainText('Sin instrumento')

  await tracker.investmentSection.getByRole('button', { name: /^Ver tus movimientos/ }).click()
  await expect(page).toHaveURL(/vista=movimientos/)
  await expect(
    tracker.investmentSection.getByRole('heading', { name: 'Movimientos' }),
  ).toBeVisible()
  await expect(tracker.investmentSection.getByText('Compra · 2 × 100,00 €').first()).toBeVisible()
  await expect(tracker.investmentSection.getByRole('button', { name: 'Comprar' })).toBeVisible()

  // Back goes from the movements to the summary, the arrow from there to the cover.
  await page.goBack()
  await expect(page).toHaveURL(/\/inversion\?activo=[^&]+$/)
  await expect(
    tracker.investmentSection.getByRole('heading', { name: 'Tu posición' }),
  ).toBeVisible()
  await bar.getByRole('link', { name: 'Volver a Inversión' }).click()
  await expect(page).toHaveURL(/\/inversion$/)
  await expect(
    tracker.investmentSection.getByRole('heading', { name: 'Inversión', level: 1 }),
  ).toBeVisible()

  // From the movements, the arrow goes back to the summary.
  await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()
  await tracker.investmentSection.getByRole('button', { name: /^Ver tus movimientos/ }).click()
  await expect(
    tracker.investmentSection.getByRole('heading', { name: 'Movimientos' }),
  ).toBeVisible()
  await bar.getByRole('link', { name: /^Volver a / }).click()
  await expect(
    tracker.investmentSection.getByRole('heading', { name: 'Tu posición' }),
  ).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/inversion$/)
  await expect(
    tracker.investmentSection.getByRole('heading', { name: 'Inversión', level: 1 }),
  ).toBeVisible()
})

test('el pie de «Nueva inversión» llega al borde de la hoja y no deja ver nada debajo', async ({
  tracker,
}) => {
  await tracker.openEntrySheet()
  const bottom = async (box: ReturnType<typeof tracker.entrySaveButton.boundingBox>) => {
    const { y, height } = (await box)!
    return Math.round(y + height)
  }
  await expect
    .poll(
      async () =>
        (await bottom(tracker.entryFooter.boundingBox())) -
        (await bottom(tracker.entrySheet.boundingBox())),
    )
    .toBe(0)
})

test.describe('cómo medir la rentabilidad en una pantalla estrecha', () => {
  test.use({ fixedTime: '2026-11-27T12:00:00Z', reducedMotion: 'reduce' })

  test('abre sin salirse de la pantalla y permite elegir TWR con el teclado', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize({ width: 320, height: 720 })
    const trigger = method(tracker, 'sobre lo aportado')
    await expect(trigger).toBeInViewport({ ratio: 1 })
    await trigger.click()

    const menu = page.getByRole('menu', { name: 'Cómo medir la rentabilidad' })
    await expect(menu).toBeInViewport({ ratio: 1 })

    await expect(menu.getByRole('menuitemradio', { name: /^Sobre lo aportado/ })).toBeFocused()
    await page.keyboard.press('End')
    await expect(menu.getByRole('menuitemradio', { name: /^Por tiempo \(TWR\)/ })).toBeFocused()
    await page.keyboard.press('Home')
    await expect(menu.getByRole('menuitemradio', { name: /^Sobre lo aportado/ })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')

    await expect(menu).toBeHidden()
    await expect(method(tracker, 'por tiempo (TWR)')).toBeFocused()
  })
})

test('si se ha retirado más de lo aportado, el menú de rentabilidad no da un porcentaje', async ({
  page,
  tracker,
}) => {
  await editScenarioState(page, (state) => {
    const invested = state.accounts.filter(({ kind }) => kind === 'investment')
    for (const account of invested) account.openingBalance = 0
    state.instruments.push({
      id: 'i-retirada',
      type: 'etf',
      symbol: 'RETIRADA',
      market: 'XETRA',
      currency: 'EUR',
      provider: 'yahoo',
      active: true,
    })
    state.transactions = [
      {
        id: 'retirada',
        instrumentId: 'i-retirada',
        date: '2026-03-10',
        month: 3,
        type: 'investment',
        side: 'sell',
        accountId: state.accounts.find(({ kind }) => kind === 'cash')!.id,
        destinationAccountId: invested[0].id,
        categoryId: state.categories.find(({ kind }) => kind === 'investment')!.id,
        description: 'Retirada',
        amount: -5000,
        units: 10,
        unitPrice: 500,
        fee: 0,
        declared: false,
      },
    ]
    state.wealthSnapshots = [
      { id: 'cierre-marzo', year: 2026, month: 3, balances: { [invested[0].id]: 2000 } },
    ]
  })
  await method(tracker, 'sobre lo aportado').click()

  const simple = page.getByRole('menuitemradio', { name: /^Sobre lo aportado/ })
  await expect(simple).toContainText('—')
  await expect(simple).not.toContainText('%')
})

test('sin cambio para una compra en dólares, lo pide y guarda con el que se escribe (#694)', async ({
  page,
  tracker,
}) => {
  await tracker.fillInvestmentMovement({
    date: '2026-03-18',
    time: '15:30',
    side: 'buy',
    symbol: 'ACME',
    unitPrice: 200,
    units: 10,
    fee: 0,
    currency: 'USD',
  })
  const sheet = tracker.entrySheet
  await expect(sheet.getByText('No se ha encontrado el cambio.')).toBeVisible()
  await sheet.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Escribe el cambio de USD a EUR.')).toBeVisible()
  await expect(sheet).toBeVisible()

  await tracker.exchangeRateField(sheet).fill('0,9368')
  await tracker.saveInvestmentMovement()
  await tracker.reload()
  await tracker.openTransactions()
  await expect(tracker.transactionRow('Compra 10 ACME')).toContainText(/1\.873,60\s€/)
})

test('en la demo, la hoja de la portada acaba donde empieza la barra inferior', async ({
  page,
  tracker,
}) => {
  // Tall enough for the cover's own minimum height not to decide.
  await page.setViewportSize({ width: 412, height: 860 })
  await page.goto('/demo')
  await expect(page.getByText('Modo demo · datos ficticios')).toBeVisible()
  await tracker.openInvestment()
  await expect(tracker.investmentAccounts).toBeVisible()

  const bar = page.getByRole('navigation', { name: 'Navegación principal' })
  await expect
    .poll(async () => {
      const sheet = (await tracker.investmentAccounts.boundingBox())!
      const { y } = (await bar.boundingBox())!
      return Math.round(sheet.y + sheet.height - y)
    })
    .toBe(0)
})
