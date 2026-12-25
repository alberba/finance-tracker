import { Context, Effect } from 'effect'

/**
 * Rows of a write whose earlier writes, still on their way when it was asked for, were not saved
 * (`queueShown` in `src/stores/sync.ts`). An edit is compared with what the State shows, and that
 * already includes those writes: saying the same again would find nothing to send.
 */
export const UnsavedRows = Context.Reference<ReadonlySet<string>>('finance/UnsavedRows', {
  defaultValue: () => new Set<string>(),
})

/** The result of an edit that changes nothing on screen: saved, unless what is shown was not. */
export function nothingToSend(rowId: string): Effect.Effect<boolean> {
  return Effect.map(UnsavedRows, (unsaved) => !unsaved.has(rowId))
}
