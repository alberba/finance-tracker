import type { Page } from '@playwright/test'
import { ALL_MONTHS, type Month } from '../../src/lib/month'
import type { State } from '../../src/scripts/types'
import { editScenarioState } from './seed-sync'

/** Every category starts last November: with it, February closes with three complete months. */
export async function seedHistory(page: Page): Promise<void> {
  await editScenarioState(page, addHistory)
}

function addHistory(state: State): void {
  for (const { id: categoryId } of state.categories.filter(({ kind }) => kind === 'expense')) {
    state.transactions.push({
      ...state.transactions.find((tx) => tx.type === 'expense')!,
      id: `e2e-november-${categoryId}`,
      date: '2025-11-10',
      month: 11,
      categoryId,
    })
  }
}

/** Leaves Regalo and Salud with nothing to change in the review of February. */
export async function seedReviewInOrder(page: Page): Promise<void> {
  // Both average within their budget of 100; only Salud went over in February.
  const months = ['2025-11', '2025-12', '2026-01', '2026-02']
  const spent = { Regalo: [90, 90, 90, 90], Salud: [80, 80, 80, 120] }
  await editScenarioState(page, (state) => {
    addHistory(state)
    for (const [name, amounts] of Object.entries(spent)) {
      const categoryId = state.categories.find((c) => c.kind === 'expense' && c.name === name)!.id
      state.budgetCells = state.budgetCells.filter((cell) => cell.categoryId !== categoryId)
      state.transactions = state.transactions.filter((tx) => tx.categoryId !== categoryId)
      state.budgetCells.push(
        ...[2025, 2026].flatMap((year) =>
          ALL_MONTHS.map((month) => ({ categoryId, year, month, amount: 100 })),
        ),
      )
      amounts.forEach((amount, index) => {
        const month = Number(months[index].slice(5)) as Month
        state.transactions.push({
          id: `e2e-${name}-${month}`,
          date: `${months[index]}-05`,
          month,
          type: 'expense',
          accountId: state.accounts[0].id,
          categoryId,
          description: `e2e ${name}`,
          amount,
        })
      })
    }
  })
}
