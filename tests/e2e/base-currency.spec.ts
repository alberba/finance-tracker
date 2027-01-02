import type { Locator } from '@playwright/test'
import { test, expect } from './fixtures'
import { editScenarioState } from './seed-sync'

/** The clock sits on 20 March 2026, the last month the seed has data for. */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

/** What a screen writes, and what it tells a screen reader. */
const written = (screen: Locator) =>
  screen.evaluate((root) =>
    [root, ...root.querySelectorAll('*')]
      .flatMap((element) =>
        ['aria-label', 'aria-valuetext', 'title', 'placeholder'].map((name) =>
          element.getAttribute(name),
        ),
      )
      .concat(root.textContent)
      .join('\n'),
  )

/** Waits for amounts in dollars and checks that none is left in euros. */
async function expectInDollars(screen: Locator, euros = /.*(?:€|euros).*/g): Promise<void> {
  await expect(screen).toContainText('US$')
  expect((await written(screen)).match(euros) ?? []).toEqual([])
}

test('con la moneda base en dólares ninguna sección escribe euros', async ({ page, tracker }) => {
  await editScenarioState(page, (state) => {
    state.currency = 'USD'
    state.instruments = state.instruments.map((instrument) => ({ ...instrument, currency: 'USD' }))
    state.categories.push({
      id: 'e2e-saving',
      name: 'Colchón',
      kind: 'saving',
      sortOrder: 99,
      emoji: null,
    })
    const rule = {
      type: 'expense',
      accountId: state.accounts[0].id,
      categoryId: state.categories.find((category) => category.kind === 'expense')!.id,
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-03-28',
      endDate: null,
      active: true,
      lastExecutionDate: null,
      nextOccurrenceDate: '2026-03-28',
    } as const
    state.recurringRules.push(
      { ...rule, id: 'e2e-rent', description: 'Alquiler', amount: 900 },
      { ...rule, id: 'e2e-gym', description: 'Gimnasio', amount: 39.9 },
    )
    const purchase = state.transactions.find((transaction) => transaction.side === 'buy')!
    purchase.fee = 1.5
    purchase.amount += 1.5
    state.goals = [
      {
        id: 'e2e-goal',
        key: 'viaje',
        categoryId: 'e2e-saving',
        name: 'Viaje',
        targetYear: 2027,
        targetMonth: 6,
        monthlyAmount: 50,
        targetAmount: 1000,
      },
    ]
  })

  for (const id of ['dashboard', 'transactions', 'investment', 'goals'] as const) {
    await tracker.open(id)
    await expectInDollars(tracker.section(id))
  }
  await tracker.openInvestment()
  await expect(tracker.investmentSection.getByText('Pagadas · último año')).toBeVisible()

  await tracker.openSettings()
  await expect(page.locator('[data-settings-rules-net]')).toContainText('US$')
  // Bitvavo only trades in euros, and its card says so.
  await expectInDollars(tracker.section('settings'), /.*€.*/g)

  const wealth = tracker.wealthSection
  await tracker.openWealth()
  await expectInDollars(wealth)
  await wealth.getByRole('button', { name: 'Cerrar marzo', exact: true }).click()
  await expect(wealth.getByRole('table', { name: /^Saldo de cada cuenta por mes/ })).toBeVisible()
  await expectInDollars(wealth)

  const budget = tracker.budgetSection
  await tracker.openBudget()
  await expectInDollars(budget)
  await budget.getByRole('button', { name: /Preparar abril$/ }).click()
  await expect(budget.getByRole('heading', { name: /abril/, level: 1 })).toBeVisible()
  await expectInDollars(budget)
  await budget.getByRole('button', { name: 'Este mes', exact: true }).click()
  await budget.getByRole('button', { name: 'Ver el año' }).click()
  await expect(budget.getByText('Presupuestado en 2026')).toBeVisible()
  await expectInDollars(budget)
})
