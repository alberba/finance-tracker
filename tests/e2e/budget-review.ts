import type { Page } from '@playwright/test'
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
