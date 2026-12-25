/**
 * Typed, sanitized integration errors (#660).
 *
 * Adapter errors carry messages safe to persist in `last_error` and audit
 * details: they never include credentials, request headers or provider
 * payloads. Engine errors separate invalid input, missing state, lease
 * contention and resumable failures.
 */

import { Data } from 'effect'

/** Provider-defined settings or credentials did not pass the adapter's contract. */
export class IntegrationInputError extends Data.TaggedError('IntegrationInputError')<{
  message: string
}> {}

/** A user action cannot proceed in the current state (conflict or validation). */
export class IntegrationValidationError extends Data.TaggedError('IntegrationValidationError')<{
  message: string
}> {}

/** The provider rejected the stored credentials; they must be replaced. */
export class IntegrationCredentialError extends Data.TaggedError('IntegrationCredentialError')<{
  message: string
}> {}

/** The provider rate-limited the request; `retryAfterMs` is already sanitized. */
export class IntegrationRateLimitError extends Data.TaggedError('IntegrationRateLimitError')<{
  message: string
  retryAfterMs: number
}> {}

/** Any other provider failure; `retryable` says whether the same attempt may succeed. */
export class IntegrationProviderError extends Data.TaggedError('IntegrationProviderError')<{
  message: string
  retryable: boolean
}> {}

/** The connection names a provider that was not explicitly registered. */
export class IntegrationProviderNotFoundError extends Data.TaggedError(
  'IntegrationProviderNotFoundError',
)<{ provider: string; message: string }> {}

/** Another run owns the connection lease, or the lease expired mid-run. */
export class IntegrationLeaseError extends Data.TaggedError('IntegrationLeaseError')<{
  message: string
}> {}

/** The requested connection or preview does not exist for this user. */
export class IntegrationStateError extends Data.TaggedError('IntegrationStateError')<{
  message: string
}> {}

/**
 * A failure that leaves the range resumable with the same call. `cause` is only
 * for the internal report: it is never persisted, audited or sent to a client.
 */
export class IntegrationRetryableError extends Data.TaggedError('IntegrationRetryableError')<{
  message: string
  cause?: unknown
}> {}

/** Errors an adapter may return while validating or reading a provider. */
export type IntegrationAdapterError =
  | IntegrationInputError
  | IntegrationValidationError
  | IntegrationCredentialError
  | IntegrationRateLimitError
  | IntegrationProviderError

/** Every error the common engine can produce before storage/encryption layers. */
export type IntegrationError =
  | IntegrationAdapterError
  | IntegrationProviderNotFoundError
  | IntegrationLeaseError
  | IntegrationStateError
  | IntegrationRetryableError
