import { test, expect } from './fixtures'
import { expectNotCut, useLargeText } from './pages/controls'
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

test('con la letra ampliada, el nombre de cada posición se lee entero y su peso no pisa la ganancia', async ({
  page,
  tracker,
}) => {
  const rows = tracker.investmentAccounts.locator('[data-investment-account]')
  for (const [percent, width] of [
    [200, 320],
    [150, 390],
  ]) {
    await useLargeText(page, percent, width)
    await expectNotCut(rows.locator('[data-position-name], [data-position-weight]'))
    // The lead figure keeps its currency on the same line.
    const lines = await page.locator('[data-investment-value]').evaluate((value) => {
      return value.clientHeight / parseFloat(getComputedStyle(value).lineHeight)
    })
    expect(Math.round(lines)).toBe(1)
  }
})

test('a 320 px, una ganancia de siete dígitos no pisa el peso de su posición', async ({
  page,
  tracker,
}) => {
  await editScenarioState(page, (state) => {
    const invested = state.accounts.filter(({ kind }) => kind === 'investment')
    for (const { balances } of state.wealthSnapshots)
      for (const { id } of invested) if (balances[id]) balances[id] += 1234567.89
  })
  await page.setViewportSize({ width: 320, height: 690 })
  const rows = tracker.investmentAccounts.locator('[data-investment-account]')
  await expect(rows.first()).toContainText('+1.23')
  await expectNotCut(rows.locator('[data-position-weight]'))
})

test('a 360 px, una ganancia de cientos sigue en la línea del peso', async ({ page, tracker }) => {
  await page.setViewportSize({ width: 360, height: 690 })
  const row = tracker.investmentAccounts.locator('[data-investment-account]').first()
  await expect(row).toContainText('1 posición')
  const weight = (await row.locator('[data-position-weight]').boundingBox())!
  const gain = (await row.locator('[data-position-gain]').boundingBox())!
  expect(gain.y).toBeLessThan(weight.y + weight.height)
})
