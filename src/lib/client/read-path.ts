/**
 * The client read path: how remote changes and the pending Cola de comandos
 * become the model the UI renders, with the cursor rules in one place.
 *
 * This module composes the two pure operations that already existed
 * (`applyRemoteChanges`/`applyPendingCommands` in `sync-read-model.ts` and
 * `projectSyncState` in `state-projection.ts`, both kept as-is) and owns
 * what used to be chained by hand in the sync store:
 *
 * - the pull decision: some pages (`requiresBootstrap`, or any
 *   `userInstrument`/`reset` change) cannot be applied incrementally and
 *   demand a full bootstrap; a regressed revision is invalid; an empty
 *   page at the current revision changes nothing;
 * - absorbing a flush's confirmed rows WITHOUT moving the Cursor de
 *   sincronización (see `absorbConfirmedChanges` — the cursor only ever
 *   advances in `applyPullPage`, when changes are actually applied);
 * - the render chain: pending overlay → Proyección → carrying live quotes
 *   over while their source still identifies the same quote.
 *
 * The sync store keeps transport, persistence (`saveReadModel`) and cycle
 * orchestration; it calls these functions and installs the result. The
 * functions here are pure over the model they are given, which is what
 * lets tests drive the whole path without mounting the store.
 */

import { quoteSourceKey } from '../../domain/investment/symbol-matching'
import type { SyncCommandInput } from '../server/sync/command-schemas'
import type { Instrument, Quote, State } from '../../scripts/types'
import {
  applyPendingCommands,
  applyRemoteChanges,
  type RemoteChange,
} from './sync-read-model'
import { projectSyncState, type SyncBootstrap } from './state-projection'

/** What one pull page means for the read model. */
export type PullPageDecision =
  | { kind: 'bootstrap-required' }
  | { kind: 'invalid-revision' }
  | { kind: 'applied'; model: SyncBootstrap; changed: boolean }

/**
 * Decides one `GET /api/changes` page against the current cursor. Pages
 * that cannot be represented incrementally (the server asks for a
 * bootstrap, or a quote configuration/reset arrived — those rebuild the
 * instrument collection wholesale) require a full bootstrap; a revision
 * behind the cursor is invalid; otherwise the changes fold in and the
 * cursor advances to the page revision. An empty page at the current
 * revision is applied but unchanged, so the caller can skip the save and
 * the render.
 */
export function applyPullPage(
  model: SyncBootstrap,
  body: { revision: number; changes: RemoteChange[]; requiresBootstrap?: boolean },
  currentRevision: number,
): PullPageDecision {
  if (
    body.requiresBootstrap ||
    body.changes.some(
      (change) => change.entityType === 'userInstrument' || change.entityType === 'reset',
    )
  ) {
    return { kind: 'bootstrap-required' }
  }
  if (!Number.isSafeInteger(body.revision) || body.revision < currentRevision) {
    return { kind: 'invalid-revision' }
  }
  if (body.changes.length === 0 && body.revision === currentRevision) {
    return { kind: 'applied', model, changed: false }
  }
  return {
    kind: 'applied',
    model: applyRemoteChanges(model, body.changes, body.revision),
    changed: true,
  }
}

/**
 * Folds a flush's confirmed rows into the model WITHOUT advancing the
 * cursor: the batch revision in the POST response is the user's global
 * revision, which includes other devices' changes this device has never
 * applied — adopting it would leave those changes below the cursor,
 * never to be pulled again. Only `applyPullPage` may advance it.
 */
export function absorbConfirmedChanges(
  model: SyncBootstrap,
  changes: RemoteChange[],
): SyncBootstrap {
  return applyRemoteChanges(model, changes, model.revision)
}

export interface PreviousLiveQuotes {
  instruments: readonly Instrument[]
  quotes: Record<string, Quote>
}

/**
 * The State to render for a model: pending commands overlay the model in
 * queue order, the result projects, and live quotes from the previous
 * State carry over while their source still identifies the same quote
 * (a settings acknowledgement must not erase live prices; a quote the
 * projection itself produced wins). The projection already normalized
 * the state once, so installing it must not normalize it again (#605) —
 * the caller only installs the returned State.
 */
export function renderProjectedState(
  model: SyncBootstrap,
  pendingCommands: readonly SyncCommandInput[],
  year: number,
  previous: PreviousLiveQuotes,
): State {
  const projected =
    pendingCommands.length > 0 ? applyPendingCommands(model, [...pendingCommands]) : model
  const nextState = projectSyncState(projected, year)
  for (const instrument of nextState.instruments) {
    const previousInstrument = previous.instruments.find((row) => row.id === instrument.id)
    if (previousInstrument && quoteSourceKey(previousInstrument) === quoteSourceKey(instrument)) {
      const quote = previous.quotes[instrument.id]
      if (quote && !nextState.quotes[instrument.id]) nextState.quotes[instrument.id] = quote
    }
  }
  return nextState
}
